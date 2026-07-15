'use strict';

const { Pool } = require('pg');
const config = require('../config');
const logger = require('../utils/logger');

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  logger.error('Erro inesperado no pool do PostgreSQL', { error: err.message });
});

/**
 * Executa uma query no pool.
 * @param {string} text  SQL parametrizado ($1, $2, ...)
 * @param {Array}  [params]
 */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Executa uma função dentro de uma transação, com COMMIT/ROLLBACK automático.
 * @param {(client: import('pg').PoolClient) => Promise<any>} fn
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
