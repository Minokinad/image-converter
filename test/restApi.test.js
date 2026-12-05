const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { mkdir, mkdtemp, readFile, rm, rmdir } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createApp } = require('../server');

const apiToken = 'test-token';
const imageData = {
  filename: 'cover.png', originalFormat: 'png', targetFormat: 'webp',
  width: 1200, height: 800, filter: 'none', status: 'pending'
};

async function startApi(t, { blockedLog = false } = {}) {
  const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  assert(connectionString, 'Укажите TEST_DATABASE_URL или DATABASE_URL для тестов PostgreSQL.');
  const schema = `pz22_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pz22-test-'));
  const logFile = path.join(directory, 'app.log');
  let pool;
  let app;
  let server;

  async function stop() {
    try {
      if (server) {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server = undefined;
        await app.locals.flushLogs();
      }
    } finally {
      if (pool) {
        await pool.end();
        pool = undefined;
      }
    }
  }

  async function start() {
    pool ??= new Pool({ connectionString, options: `-c search_path=${schema}` });
    app = createApp({ apiToken, logFile, logConsole: false, restPool: pool });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }

  t.after(async () => {
    try {
      await stop();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  });

  if (blockedLog) await mkdir(logFile);
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const migration = await readFile(path.join(__dirname,
    '../migrations/rest/20261205160000-create-rest-resources.sql'), 'utf8');
  await pool.query(migration);
  await start();

  return {
    logFile,
    async restart() {
      await stop();
      await start();
    },
    async request(method, route, body) {
      const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
      const headers = { Authorization: `Bearer ${apiToken}` };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(origin + route, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body)
      });
      return {
        status: response.status,
        data: response.status === 204 ? await response.text() : await response.json()
      };
    }
  };
}

test('an edit opened before deletion cannot recreate an image', async t => {
  const { request } = await startApi(t);
  const created = await request('POST', '/images', imageData);
  const route = `/images/${created.data.id}`;
  assert.equal(created.status, 201);
  assert.equal((await request('GET', route)).status, 200);
  assert.deepEqual(await request('DELETE', route), { status: 204, data: '' });

  const [patch, put, repeat] = await Promise.all([
    request('PATCH', route, { width: 850 }),
    request('PUT', route, imageData),
    request('DELETE', route)
  ]);
  for (const result of [patch, put, repeat]) {
    assert.equal(result.status, 404);
    assert.equal(result.data.code, 'NOT_FOUND');
  }
  assert.deepEqual((await request('GET', '/images')).data.items, []);
});

test('simultaneous changes to different image fields are both retained', async t => {
  const { request } = await startApi(t);
  const created = await request('POST', '/images', imageData);
  const route = `/images/${created.data.id}`;
  const results = await Promise.all([
    request('PATCH', route, { width: 640 }),
    request('PATCH', route, { status: 'completed' })
  ]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  const updated = await request('GET', route);
  assert.equal(updated.data.width, 640);
  assert.equal(updated.data.status, 'completed');
});

test('concurrent batch deletion and image creation preserve the relationship', async t => {
  const { request } = await startApi(t);
  const batch = await request('POST', '/batches', { name: 'Каталог', description: '' });
  const route = `/batches/${batch.data.id}`;
  const [creation, deletion] = await Promise.all([
    request('POST', '/images', { ...imageData, batchId: batch.data.id }),
    request('DELETE', route)
  ]);

  if (creation.status === 201) {
    assert.equal(deletion.status, 409);
    assert.equal(deletion.data.code, 'RESOURCE_IN_USE');
    const related = await request('GET', route + '/images');
    assert.deepEqual(related.data.items.map(row => row.id), [creation.data.id]);
  } else {
    assert.equal(deletion.status, 204);
    assert.equal(creation.status, 400);
    assert.equal(creation.data.code, 'INVALID_REFERENCE');
    assert.deepEqual((await request('GET', '/images')).data.items, []);
  }
});

test('a failed log write aborts creation and a retry succeeds after recovery', async t => {
  const { request, logFile } = await startApi(t, { blockedLog: true });
  const rejected = await request('POST', '/images', imageData);
  assert.equal(rejected.status, 500);
  assert.equal(rejected.data.code, 'LOG_UNAVAILABLE');

  await rmdir(logFile);
  assert.deepEqual((await request('GET', '/images')).data.items, []);
  assert.equal((await request('POST', '/images', imageData)).status, 201);
});

test('all resources and relationships survive a server and pool restart', async t => {
  const { request, restart } = await startApi(t);
  const batch = await request('POST', '/batches', { name: 'Каталог', description: '' });
  const preset = await request('POST', '/presets', {
    name: 'Обложка', targetFormat: 'webp', width: 1200, height: 800, filter: 'none'
  });
  assert.equal(batch.status, 201);
  assert.equal(preset.status, 201);

  const image = await request('POST', '/images', {
    ...imageData, batchId: batch.data.id, presetId: preset.data.id
  });
  assert.equal(image.status, 201);

  await restart();
  assert.deepEqual((await request('GET', `/presets/${preset.data.id}`)).data, preset.data);
  assert.deepEqual((await request('GET', `/batches/${batch.data.id}`)).data, batch.data);
  assert.deepEqual((await request('GET', `/images/${image.data.id}`)).data, image.data);
  assert.deepEqual((await request('GET', `/batches/${batch.data.id}/images`)).data.items, [image.data]);
  assert.deepEqual((await request('GET', `/presets/${preset.data.id}/images`)).data.items, [image.data]);
  assert.equal((await request('DELETE', `/presets/${preset.data.id}`)).status, 409);
  assert.equal((await request('DELETE', `/batches/${batch.data.id}`)).status, 409);

  const next = await request('POST', '/images', imageData);
  assert.equal(next.status, 201);
  assert(next.data.id > image.data.id);
});

test('SQL search treats percent and underscore as literal characters', async t => {
  const { request } = await startApi(t);
  const created = await request('POST', '/images', { ...imageData, filename: 'Обложка%_01.png' });
  assert.equal(created.status, 201);
  assert.equal((await request('POST', '/images', { ...imageData, filename: 'Обложка-other.png' })).status, 201);

  const query = new URLSearchParams({ q: 'ОБЛОЖКА%_', targetFormat: 'webp', limit: 1 });
  assert.deepEqual((await request('GET', `/images?${query}`)).data, {
    items: [created.data], page: 1, limit: 1, total: 1
  });
  query.set('page', '2');
  assert.deepEqual((await request('GET', `/images?${query}`)).data, {
    items: [], page: 2, limit: 1, total: 1
  });
});
