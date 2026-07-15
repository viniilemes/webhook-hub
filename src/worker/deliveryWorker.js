'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');
const deliveryModel = require('../models/delivery');
const deliveryQueue = require('../redis/deliveryQueue');
const { sign } = require('../services/signature');
const { computeBackoffDelay } = require('../utils/backoff');

/**
 * Decide se uma resposta HTTP conta como sucesso.
 * 2xx = sucesso. Qualquer outro código conta como falha (e portanto retry).
 */
function isSuccessStatus(status) {
  return status >= 200 && status < 300;
}

/**
 * Executa UMA tentativa de entrega HTTP para o endpoint do cliente.
 * @returns {Promise<{ok: boolean, statusCode: number|null, error: string|null, durationMs: number}>}
 */
async function attemptHttpDelivery(dispatch) {
  const body = JSON.stringify({
    id: dispatch.id, // id da delivery — permite dedupe/idempotência no cliente
    event: {
      id: dispatch.event_id,
      type: dispatch.event_type,
      payload: dispatch.payload,
    },
    // attempts já foi incrementado antes desta tentativa
    attempt: dispatch.attempts,
    timestamp: new Date().toISOString(),
  });

  const signature = sign(body, dispatch.subscription_secret);
  const startedAt = Date.now();

  try {
    const response = await axios.post(dispatch.subscription_url, body, {
      timeout: config.http.timeoutMs,
      // Nós mesmos decidimos o que é sucesso/erro pelo status.
      validateStatus: () => true,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'WebhookHub/1.0',
        'X-Webhook-Id': dispatch.id,
        'X-Webhook-Event': dispatch.event_type,
        'X-Webhook-Attempt': String(dispatch.attempts),
        'X-Webhook-Signature': signature,
      },
    });

    const durationMs = Date.now() - startedAt;
    const ok = isSuccessStatus(response.status);
    return {
      ok,
      statusCode: response.status,
      error: ok ? null : `HTTP ${response.status}`,
      durationMs,
    };
  } catch (err) {
    // Timeout, DNS, conexão recusada, etc. — falha temporária -> retry.
    const durationMs = Date.now() - startedAt;
    return {
      ok: false,
      statusCode: null,
      error: err.code ? `${err.code}: ${err.message}` : err.message,
      durationMs,
    };
  }
}

/**
 * Processa uma delivery: carrega o estado, tenta entregar e aplica a
 * política de retry (exponential backoff) ou finaliza (delivered/failed).
 */
async function processDelivery(deliveryId) {
  const dispatch = await deliveryModel.findForDispatch(deliveryId);

  if (!dispatch) {
    logger.warn('Delivery inexistente ao processar', { deliveryId });
    return;
  }

  // Já finalizada por outro worker/execução — nada a fazer (idempotência).
  if (dispatch.status === 'delivered' || dispatch.status === 'failed') {
    return;
  }

  // Subscription desativada após o agendamento: encerra como failed.
  if (!dispatch.subscription_active) {
    await deliveryModel.markFailed(deliveryId, {
      statusCode: null,
      error: 'Subscription inativa',
    });
    await deliveryQueue.remove(deliveryId);
    return;
  }

  // Marca como "delivering" e incrementa o contador de tentativas.
  const delivering = await deliveryModel.markDelivering(deliveryId);
  const currentAttempt = delivering.attempts;
  dispatch.attempts = currentAttempt;

  const result = await attemptHttpDelivery(dispatch);

  await deliveryModel.recordAttempt({
    deliveryId,
    attempt: currentAttempt,
    outcome: result.ok ? 'success' : 'failure',
    statusCode: result.statusCode,
    error: result.error,
    durationMs: result.durationMs,
  });

  if (result.ok) {
    await deliveryModel.markDelivered(deliveryId, result.statusCode);
    await deliveryQueue.remove(deliveryId);
    logger.info('Entrega concluída', {
      deliveryId,
      attempt: currentAttempt,
      statusCode: result.statusCode,
      durationMs: result.durationMs,
    });
    return;
  }

  // ---- Falha: aplica retry com exponential backoff ou dead-letter ----
  if (currentAttempt >= dispatch.max_attempts) {
    await deliveryModel.markFailed(deliveryId, {
      statusCode: result.statusCode,
      error: result.error,
    });
    await deliveryQueue.remove(deliveryId);
    logger.error('Entrega esgotou as tentativas (dead-letter)', {
      deliveryId,
      attempts: currentAttempt,
      maxAttempts: dispatch.max_attempts,
      error: result.error,
    });
    return;
  }

  const delayMs = computeBackoffDelay(currentAttempt);
  const nextAttemptAt = new Date(Date.now() + delayMs);

  await deliveryModel.scheduleRetry(deliveryId, {
    nextAttemptAt,
    statusCode: result.statusCode,
    error: result.error,
  });
  await deliveryQueue.enqueue(deliveryId, nextAttemptAt.getTime());

  logger.warn('Entrega falhou — retry agendado', {
    deliveryId,
    attempt: currentAttempt,
    maxAttempts: dispatch.max_attempts,
    delayMs,
    nextAttemptAt: nextAttemptAt.toISOString(),
    error: result.error,
  });
}

/**
 * Worker: faz polling da fila de agendamento do Redis, processa entregas
 * "due" com concorrência limitada e reconcilia entregas presas a partir do
 * PostgreSQL (rede de segurança para jobs eventualmente perdidos no Redis).
 */
class DeliveryWorker {
  constructor() {
    this.running = false;
    this.reconcileTimer = null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    logger.info('Delivery worker iniciado', {
      concurrency: config.worker.concurrency,
      pollIntervalMs: config.worker.pollIntervalMs,
    });
    this.loop();
    // Reconciliação periódica (a cada 30s).
    this.reconcileTimer = setInterval(() => {
      this.reconcile().catch((err) =>
        logger.error('Erro na reconciliação', { error: err.message })
      );
    }, 30000);
  }

  async stop() {
    this.running = false;
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    logger.info('Delivery worker parando...');
  }

  async loop() {
    while (this.running) {
      try {
        const jobs = await deliveryQueue.popDue(config.worker.concurrency);

        if (jobs.length === 0) {
          await sleep(config.worker.pollIntervalMs);
          continue;
        }

        await Promise.all(
          jobs.map((id) =>
            processDelivery(id).catch((err) =>
              logger.error('Erro ao processar delivery', {
                deliveryId: id,
                error: err.message,
              })
            )
          )
        );
      } catch (err) {
        logger.error('Erro no loop do worker', { error: err.message });
        await sleep(config.worker.pollIntervalMs);
      }
    }
  }

  /**
   * Reenfileira entregas que ficaram presas (ex.: worker morreu em
   * 'delivering', ou o enqueue original no Redis falhou). Garante entrega
   * mesmo diante de falhas de infraestrutura.
   */
  async reconcile() {
    const ids = await deliveryModel.findStalledDeliverable({
      olderThan: new Date(),
      limit: 200,
    });
    if (ids.length === 0) return;

    await Promise.all(ids.map((id) => deliveryQueue.enqueue(id)));
    logger.info('Reconciliação reenfileirou entregas presas', { count: ids.length });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Execução standalone: `npm run start:worker`
if (require.main === module) {
  const worker = new DeliveryWorker();
  worker.start();

  const shutdown = async () => {
    await worker.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { DeliveryWorker, processDelivery, attemptHttpDelivery };
