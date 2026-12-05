const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdir, mkdtemp, rm, rmdir } = require('node:fs/promises');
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
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pz22-test-'));
  const logFile = path.join(directory, 'app.log');
  if (blockedLog) await mkdir(logFile);
  const app = createApp({ apiToken, logFile, logConsole: false });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await app.locals.flushLogs();
    await rm(directory, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${server.address().port}/api/v1`;
  return {
    logFile,
    async request(method, route, body) {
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
