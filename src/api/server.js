'use strict';

const express = require('express');
const config = require('../config');
const logger = require('../utils/logger');
const deliveryQueue = require('../redis/deliveryQueue');
const { pool } = require('../db/pool');

const subscriptionsRouter = require('./routes/subscriptions');
const eventsRouter = require('./routes/events');
const deliveriesRouter = require('./routes/deliveries');

function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // --- Health check (verifica Postgres e Redis) ---
  app.get('/health', async (req, res) => {
    const health = { status: 'ok', postgres: 'ok', redis: 'ok', queue: null };
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      health.status = 'degraded';
      health.postgres = `error: ${err.message}`;
    }
    try {
      health.queue = await deliveryQueue.stats();
    } catch (err) {
      health.status = 'degraded';
      health.redis = `error: ${err.message}`;
    }
    res.status(health.status === 'ok' ? 200 : 503).json(health);
  });

  // --- Rotas de negócio ---
  app.use('/subscriptions', subscriptionsRouter);
  app.use('/events', eventsRouter);
  app.use('/deliveries', deliveriesRouter);

  // --- 404 ---
  app.use((req, res) => {
    res.status(404).json({ error: 'rota não encontrada' });
  });

  // --- Handler de erros centralizado ---
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    logger.error('Erro não tratado na API', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'erro interno' });
  });

  return app;
}

// Execução standalone: `npm run start:api`
if (require.main === module) {
  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info('API do Webhook Hub ouvindo', { port: config.port });
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
