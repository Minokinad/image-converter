require('dotenv').config({ quiet: true });

const { Pool } = require('pg');

function databaseUrl() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Укажите DATABASE_URL для API ПЗ № 2.');
  }
  return process.env.DATABASE_URL;
}

function createRestPool() {
  const pool = new Pool({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000 });
  pool.on('error', error => console.error('Ошибка соединения с PostgreSQL:', error.code || error.message));
  return pool;
}

module.exports = { createRestPool, databaseUrl };
