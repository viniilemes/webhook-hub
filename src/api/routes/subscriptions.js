'use strict';

const express = require('express');
const subscriptionModel = require('../../models/subscription');

const router = express.Router();

function isValidHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * POST /subscriptions
 * Cadastra a URL de um cliente para recebimento de eventos.
 * Body: { url, eventTypes?: string[], secret?: string }
 */
router.post('/', async (req, res, next) => {
  try {
    const { url, eventTypes, secret } = req.body || {};

    if (!url || !isValidHttpUrl(url)) {
      return res.status(400).json({ error: 'url é obrigatória e deve ser http(s) válida' });
    }
    if (eventTypes !== undefined && !Array.isArray(eventTypes)) {
      return res.status(400).json({ error: 'eventTypes deve ser um array de strings' });
    }

    const subscription = await subscriptionModel.create({
      url,
      eventTypes: eventTypes || [],
      secret,
    });

    // Retorna o secret apenas na criação — o cliente deve guardá-lo.
    return res.status(201).json(subscription);
  } catch (err) {
    return next(err);
  }
});

/** GET /subscriptions */
router.get('/', async (req, res, next) => {
  try {
    const activeOnly = req.query.active === 'true';
    const subscriptions = await subscriptionModel.list({ activeOnly });
    return res.json(subscriptions);
  } catch (err) {
    return next(err);
  }
});

/** GET /subscriptions/:id */
router.get('/:id', async (req, res, next) => {
  try {
    const subscription = await subscriptionModel.findById(req.params.id);
    if (!subscription) return res.status(404).json({ error: 'subscription não encontrada' });
    return res.json(subscription);
  } catch (err) {
    return next(err);
  }
});

/** PATCH /subscriptions/:id  { active: boolean } */
router.patch('/:id', async (req, res, next) => {
  try {
    const { active } = req.body || {};
    if (typeof active !== 'boolean') {
      return res.status(400).json({ error: 'active (boolean) é obrigatório' });
    }
    const updated = await subscriptionModel.setActive(req.params.id, active);
    if (!updated) return res.status(404).json({ error: 'subscription não encontrada' });
    return res.json(updated);
  } catch (err) {
    return next(err);
  }
});

/** DELETE /subscriptions/:id */
router.delete('/:id', async (req, res, next) => {
  try {
    const removed = await subscriptionModel.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: 'subscription não encontrada' });
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
