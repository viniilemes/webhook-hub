'use strict';

const crypto = require('crypto');
const { query } = require('../db/pool');

/**
 * Cria uma subscription (cadastro de URL do cliente).
 * @param {object} input
 * @param {string} input.url
 * @param {string[]} [input.eventTypes]  vazio = assina todos os eventos
 * @param {string} [input.secret]        gerado automaticamente se ausente
 */
async function create({ url, eventTypes = [], secret }) {
  const finalSecret = secret || crypto.randomBytes(24).toString('hex');
  const { rows } = await query(
    `INSERT INTO subscriptions (url, event_types, secret)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [url, eventTypes, finalSecret]
  );
  return rows[0];
}

async function findById(id) {
  const { rows } = await query('SELECT * FROM subscriptions WHERE id = $1', [id]);
  return rows[0] || null;
}

async function list({ activeOnly = false } = {}) {
  const sql = activeOnly
    ? 'SELECT * FROM subscriptions WHERE active = TRUE ORDER BY created_at DESC'
    : 'SELECT * FROM subscriptions ORDER BY created_at DESC';
  const { rows } = await query(sql);
  return rows;
}

/**
 * Retorna subscriptions ativas que assinam um determinado tipo de evento.
 * event_types vazio ('{}') significa "assina todos".
 */
async function findActiveForEventType(eventType) {
  const { rows } = await query(
    `SELECT * FROM subscriptions
     WHERE active = TRUE
       AND (cardinality(event_types) = 0 OR $1 = ANY (event_types))`,
    [eventType]
  );
  return rows;
}

async function setActive(id, active) {
  const { rows } = await query(
    `UPDATE subscriptions
       SET active = $2, updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [id, active]
  );
  return rows[0] || null;
}

async function remove(id) {
  const { rowCount } = await query('DELETE FROM subscriptions WHERE id = $1', [id]);
  return rowCount > 0;
}

module.exports = {
  create,
  findById,
  list,
  findActiveForEventType,
  setActive,
  remove,
};
