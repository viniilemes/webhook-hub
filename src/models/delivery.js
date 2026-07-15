'use strict';

const { query } = require('../db/pool');

const STATUS = Object.freeze({
  PENDING: 'pending',
  DELIVERING: 'delivering',
  DELIVERED: 'delivered',
  FAILED: 'failed', // dead-letter: esgotou as tentativas
});

/**
 * Cria uma delivery (tentativa de entrega evento -> subscription).
 * @param {import('pg').PoolClient} [client]  para uso dentro de transação
 */
async function create({ eventId, subscriptionId, maxAttempts }, client) {
  const runner = client || { query };
  const { rows } = await runner.query(
    `INSERT INTO deliveries (event_id, subscription_id, status, max_attempts, next_attempt_at)
     VALUES ($1, $2, 'pending', $3, now())
     RETURNING *`,
    [eventId, subscriptionId, maxAttempts]
  );
  return rows[0];
}

async function findById(id) {
  const { rows } = await query('SELECT * FROM deliveries WHERE id = $1', [id]);
  return rows[0] || null;
}

/**
 * Retorna a delivery com dados do evento e da subscription — tudo que o
 * worker precisa para efetuar a entrega, em uma única query.
 */
async function findForDispatch(id) {
  const { rows } = await query(
    `SELECT
        d.*,
        e.event_type,
        e.payload,
        s.url            AS subscription_url,
        s.secret         AS subscription_secret,
        s.active         AS subscription_active
     FROM deliveries d
     JOIN events e        ON e.id = d.event_id
     JOIN subscriptions s ON s.id = d.subscription_id
     WHERE d.id = $1`,
    [id]
  );
  return rows[0] || null;
}

/** Marca a delivery como "delivering" e incrementa o contador de tentativas. */
async function markDelivering(id) {
  const { rows } = await query(
    `UPDATE deliveries
        SET status = 'delivering',
            attempts = attempts + 1,
            updated_at = now()
      WHERE id = $1
      RETURNING *`,
    [id]
  );
  return rows[0] || null;
}

async function markDelivered(id, statusCode) {
  const { rows } = await query(
    `UPDATE deliveries
        SET status = 'delivered',
            last_status_code = $2,
            last_error = NULL,
            next_attempt_at = NULL,
            delivered_at = now(),
            updated_at = now()
      WHERE id = $1
      RETURNING *`,
    [id, statusCode]
  );
  return rows[0] || null;
}

/** Reagenda a delivery (falha temporária) para uma nova tentativa. */
async function scheduleRetry(id, { nextAttemptAt, statusCode, error }) {
  const { rows } = await query(
    `UPDATE deliveries
        SET status = 'pending',
            next_attempt_at = $2,
            last_status_code = $3,
            last_error = $4,
            updated_at = now()
      WHERE id = $1
      RETURNING *`,
    [id, nextAttemptAt, statusCode, error]
  );
  return rows[0] || null;
}

/** Marca a delivery como definitivamente falha (dead-letter). */
async function markFailed(id, { statusCode, error }) {
  const { rows } = await query(
    `UPDATE deliveries
        SET status = 'failed',
            last_status_code = $2,
            last_error = $3,
            next_attempt_at = NULL,
            updated_at = now()
      WHERE id = $1
      RETURNING *`,
    [id, statusCode, error]
  );
  return rows[0] || null;
}

/** Registra uma tentativa individual no histórico auditável. */
async function recordAttempt({ deliveryId, attempt, outcome, statusCode, error, durationMs }) {
  await query(
    `INSERT INTO delivery_attempts
        (delivery_id, attempt, outcome, status_code, error, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [deliveryId, attempt, outcome, statusCode ?? null, error ?? null, durationMs ?? null]
  );
}

async function listAttempts(deliveryId) {
  const { rows } = await query(
    `SELECT * FROM delivery_attempts
      WHERE delivery_id = $1
      ORDER BY attempt ASC`,
    [deliveryId]
  );
  return rows;
}

/**
 * Reconciliação: entregas ainda "entregáveis" (pending/delivering) cuja
 * próxima tentativa já venceu. Usado para reprocessar jobs eventualmente
 * perdidos do Redis, garantindo a entrega mesmo após falhas de infra.
 */
async function findStalledDeliverable({ olderThan, limit = 100 }) {
  const { rows } = await query(
    `SELECT id FROM deliveries
      WHERE status IN ('pending', 'delivering')
        AND attempts < max_attempts
        AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
      ORDER BY next_attempt_at ASC NULLS FIRST
      LIMIT $2`,
    [olderThan, limit]
  );
  return rows.map((r) => r.id);
}

module.exports = {
  STATUS,
  create,
  findById,
  findForDispatch,
  markDelivering,
  markDelivered,
  scheduleRetry,
  markFailed,
  recordAttempt,
  listAttempts,
  findStalledDeliverable,
};
