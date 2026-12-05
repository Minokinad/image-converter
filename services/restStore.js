const AppError = require('./errors');

const tables = { images: 'rest_images', presets: 'rest_presets', batches: 'rest_batches' };
const referenceFields = { rest_images_preset_fk: 'presetId', rest_images_batch_fk: 'batchId' };
const identifier = name => `"${name.replaceAll('"', '""')}"`;

function asRecord(row) {
  const record = { ...row, id: Number(row.id) };
  for (const key of ['presetId', 'batchId']) {
    if (record[key] != null) record[key] = Number(record[key]);
  }
  return record;
}

function notFound() {
  return new AppError(404, 'NOT_FOUND', 'Ресурс не найден.');
}

async function find(db, table, id, lock = '') {
  const { rows: [row] } = await db.query(`SELECT * FROM ${table} WHERE id = $1${lock}`, [id]);
  if (!row) throw notFound();
  return asRecord(row);
}

async function transaction(pool, mode, run) {
  const client = await pool.connect();
  let rollbackError;
  try {
    await client.query(mode);
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (failure) {
      rollbackError = failure;
    }
    throw error;
  } finally {
    client.release(rollbackError);
  }
}

function invalidReference(error) {
  const field = referenceFields[error.constraint];
  if (error.code === '23503' && field) {
    return new AppError(400, 'INVALID_REFERENCE', `Связанный ресурс в поле «${field}» не найден.`);
  }
  return error;
}

function createRestStore(pool, name, searchField) {
  const table = tables[name];

  return {
    async list({ page, limit, q, filters }, relation) {
      const conditions = [];
      const values = [];
      for (const [column, value] of Object.entries(filters)) {
        conditions.push(`${identifier(column)} = $${values.push(value)}`);
      }
      if (q) {
        conditions.push(`strpos(lower(${identifier(searchField)}), $${values.push(q)}) > 0`);
      }
      if (relation) {
        conditions.push(`${identifier(relation.field)} = $${values.push(relation.id)}`);
      }
      const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';

      return transaction(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async client => {
        if (relation) await find(client, tables[relation.parent], relation.id);
        const { rows: [count] } = await client.query(`SELECT count(*) AS total FROM ${table}${where}`, values);
        const total = Number(count.total);
        const offset = (page - 1) * limit;
        if (offset >= total) return { items: [], page, limit, total };

        const { rows } = await client.query(
          `SELECT * FROM ${table}${where} ORDER BY id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
          [...values, limit, offset]
        );
        return { items: rows.map(asRecord), page, limit, total };
      });
    },
    get: id => find(pool, table, id),
    async create(data) {
      const columns = Object.keys(data).map(identifier).join(', ');
      const values = Object.values(data);
      const parameters = values.map((_, index) => `$${index + 1}`).join(', ');
      try {
        const { rows: [row] } = await pool.query(
          `INSERT INTO ${table} (${columns}) VALUES (${parameters}) RETURNING *`, values
        );
        return asRecord(row);
      } catch (error) {
        throw invalidReference(error);
      }
    },
    async update(id, readChanges) {
      return transaction(pool, 'BEGIN', async client => {
        const row = await find(client, table, id, ' FOR UPDATE');
        const changes = Object.entries(readChanges()).filter(([key, value]) => row[key] !== value);
        if (changes.length === 0) return row;

        const assignments = changes.map(([key], index) => `${identifier(key)} = $${index + 2}`);
        try {
          const { rows: [updated] } = await client.query(
            `UPDATE ${table} SET ${assignments.join(', ')}, "updatedAt" = clock_timestamp() WHERE id = $1 RETURNING *`,
            [id, ...changes.map(([, value]) => value)]
          );
          return asRecord(updated);
        } catch (error) {
          throw invalidReference(error);
        }
      });
    },
    async remove(id) {
      try {
        const { rowCount } = await pool.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
        if (!rowCount) throw notFound();
      } catch (error) {
        if (error.code === '23503' && referenceFields[error.constraint]) {
          throw new AppError(409, 'RESOURCE_IN_USE', 'Сначала удалите или разорвите связи с заданиями.');
        }
        throw error;
      }
    }
  };
}

module.exports = createRestStore;
