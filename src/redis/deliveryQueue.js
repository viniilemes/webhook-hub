'use strict';

const { redis } = require('./client');

/**
 * Fila de entregas baseada em um ZSET do Redis usado como "delay queue":
 *
 *   - member = deliveryId
 *   - score  = timestamp (ms) em que a entrega fica "due" (pronta)
 *
 * Enfileirar com score = agora  -> entrega imediata.
 * Enfileirar com score futuro   -> agenda o retry (exponential backoff).
 *
 * Como o member é o deliveryId (único), reenfileirar a mesma entrega apenas
 * atualiza o score em vez de duplicar — o que dá dedupe natural e torna a
 * reconciliação (a partir do PostgreSQL) segura e idempotente.
 */
const QUEUE_KEY = 'webhook:deliveries:schedule';

/**
 * Script Lua que remove e retorna atomicamente até `count` entregas cujo
 * horário agendado já venceu. Garante que cada job seja entregue a apenas
 * um worker (claim atômico).
 */
const POP_DUE_SCRIPT = `
local jobs = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, tonumber(ARGV[2]))
if #jobs > 0 then
  redis.call('ZREM', KEYS[1], unpack(jobs))
end
return jobs
`;

/**
 * Enfileira (ou reagenda) uma entrega.
 * @param {string} deliveryId
 * @param {number} [readyAtMs]  epoch ms em que a entrega fica pronta (default: agora)
 */
async function enqueue(deliveryId, readyAtMs = Date.now()) {
  await redis.zadd(QUEUE_KEY, readyAtMs, deliveryId);
}

/**
 * Remove e retorna até `count` entregas cujo agendamento já venceu.
 * @param {number} count
 * @param {number} [nowMs]
 * @returns {Promise<string[]>} lista de deliveryIds prontos para processar
 */
async function popDue(count, nowMs = Date.now()) {
  const jobs = await redis.eval(POP_DUE_SCRIPT, 1, QUEUE_KEY, nowMs, count);
  return jobs || [];
}

/** Remove uma entrega da fila (ex.: ao concluir/dead-letter). */
async function remove(deliveryId) {
  await redis.zrem(QUEUE_KEY, deliveryId);
}

/** Métricas úteis para /health e observabilidade. */
async function stats(nowMs = Date.now()) {
  const [total, due] = await Promise.all([
    redis.zcard(QUEUE_KEY),
    redis.zcount(QUEUE_KEY, '-inf', nowMs),
  ]);
  return { scheduled: total, due };
}

module.exports = {
  QUEUE_KEY,
  enqueue,
  popDue,
  remove,
  stats,
};
