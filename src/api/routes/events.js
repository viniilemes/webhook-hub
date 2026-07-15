'use strict';

const express = require('express');
const dispatcher = require('../../services/dispatcher');

const router = express.Router();

/**
 * POST /events
 * Publica um evento; o hub cria as entregas para os assinantes e as
 * enfileira para envio resiliente.
 * Body: { eventType: string, payload?: object }
 */
router.post('/', async (req, res, next) => {
  try {
    const { eventType, payload } = req.body || {};

    if (!eventType || typeof eventType !== 'string') {
      return res.status(400).json({ error: 'eventType (string) é obrigatório' });
    }
    if (payload !== undefined && (typeof payload !== 'object' || payload === null || Array.isArray(payload))) {
      return res.status(400).json({ error: 'payload deve ser um objeto' });
    }

    const { event, deliveries } = await dispatcher.publishEvent({
      eventType,
      payload: payload || {},
    });

    return res.status(202).json({
      event,
      deliveriesCreated: deliveries.length,
      deliveryIds: deliveries.map((d) => d.id),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
