'use strict';

const { withTransaction } = require('../db/pool');
const eventModel = require('../models/event');
const subscriptionModel = require('../models/subscription');
const deliveryModel = require('../models/delivery');
const deliveryQueue = require('../redis/deliveryQueue');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Publica um evento no hub:
 *   1. Persiste o evento e as deliveries (uma por subscription assinante)
 *      em uma única transação no PostgreSQL — fonte de verdade durável.
 *   2. Enfileira cada delivery no Redis para entrega imediata.
 *
 * A ordem importa para a garantia de entrega: primeiro tornamos o trabalho
 * durável no Postgres; se o enqueue no Redis falhar, a delivery continua
 * 'pending' com next_attempt_at vencido e o loop de reconciliação do worker
 * a reenfileira mais tarde. Nada se perde.
 *
 * @param {object} input
 * @param {string} input.eventType
 * @param {object} input.payload
 * @returns {Promise<{event: object, deliveries: object[]}>}
 */
async function publishEvent({ eventType, payload }) {
  // Descobre os assinantes ANTES da transação (leitura simples).
  const subscriptions = await subscriptionModel.findActiveForEventType(eventType);

  const { event, deliveries } = await withTransaction(async (client) => {
    const createdEvent = await eventModel.create({ eventType, payload }, client);

    const createdDeliveries = [];
    for (const sub of subscriptions) {
      const delivery = await deliveryModel.create(
        {
          eventId: createdEvent.id,
          subscriptionId: sub.id,
          maxAttempts: config.retry.maxAttempts,
        },
        client
      );
      createdDeliveries.push(delivery);
    }

    return { event: createdEvent, deliveries: createdDeliveries };
  });

  // Enfileira para entrega imediata (best-effort; reconciliação cobre falhas).
  await Promise.all(
    deliveries.map((d) =>
      deliveryQueue.enqueue(d.id).catch((err) => {
        logger.warn('Falha ao enfileirar delivery no Redis (será reconciliada)', {
          deliveryId: d.id,
          error: err.message,
        });
      })
    )
  );

  logger.info('Evento publicado', {
    eventId: event.id,
    eventType,
    subscriptions: subscriptions.length,
    deliveries: deliveries.length,
  });

  return { event, deliveries };
}

module.exports = { publishEvent };
