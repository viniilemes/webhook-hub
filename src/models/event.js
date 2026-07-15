'use strict';

const { query } = require('../db/pool');

/**
 * Persiste um evento publicado no hub.
 * @param {object} input
 * @param {string} input.eventType
 * @param {object} input.payload
 * @param {import('pg').PoolClient} [client]  para uso dentro de transação
 */
async function create({ eventType, payload }, client) {
  const runner = client || { query };
  const { rows } = await runner.query(
    `INSERT INTO events (event_type, payload)
     VALUES ($1, $2)
     RETURNING *`,
    [eventType, payload]
  );
  return rows[0];
}

async function findById(id) {
  const { rows } = await query('SELECT * FROM events WHERE id = $1', [id]);
  return rows[0] || null;
}

module.exports = { create, findById };
