'use strict';

/**
 * Entrypoint "tudo-em-um": sobe a API HTTP e o worker de entregas no mesmo
 * processo. Conveniente para desenvolvimento e demonstração.
 *
 * Em produção, prefira escalar separadamente:
 *   - `npm run start:api`     (N réplicas atrás de um load balancer)
 *   - `npm run start:worker`  (M réplicas consumindo a fila do Redis)
 */

const config = require('./config');
const logger = require('./utils/logger');
const { createApp } = require('./api/server');
const { DeliveryWorker } = require('./worker/deliveryWorker');
const { pool } = require('./db/pool');

async function main() {
  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info('API do Webhook Hub ouvindo', { port: config.port });
  });

  const worker = new DeliveryWorker();
  worker.start();

  const shutdown = async (signal) => {
    logger.info('Encerrando...', { signal });
    await worker.stop();
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('Falha ao iniciar o Webhook Hub', { error: err.message, stack: err.stack });
  process.exit(1);
});
