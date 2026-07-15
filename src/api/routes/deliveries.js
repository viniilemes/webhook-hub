'use strict';

const express = require('express');
const deliveryModel = require('../../models/delivery');

const router = express.Router();

/**
 * GET /deliveries/:id
 * Consulta o estado de uma entrega e todo o histórico de tentativas —
 * dá visibilidade sobre a política de retry em ação.
 */
router.get('/:id', async (req, res, next) => {
  try {
    const delivery = await deliveryModel.findById(req.params.id);
    if (!delivery) return res.status(404).json({ error: 'delivery não encontrada' });

    const attempts = await deliveryModel.listAttempts(delivery.id);
    return res.json({ ...delivery, attempts });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
