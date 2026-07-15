'use strict';

const Redis = require('ioredis');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Cria uma conexão Redis. Usamos uma factory porque o worker precisa de
 * conexões separadas para comandos bloqueantes (BZPOPMIN) e para comandos
 * normais — compartilhar a mesma conexão bloquearia ambos.
 */
function createClient(name = 'default') {
  const client = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy: (times) => Math.min(times * 200, 5000),
  });

  client.on('error', (err) => {
    logger.error('Erro na conexão com o Redis', { client: name, error: err.message });
  });
  client.on('connect', () => {
    logger.debug('Conectado ao Redis', { client: name });
  });

  return client;
}

// Conexão compartilhada para uso geral (API, enfileiramento).
const redis = createClient('shared');

module.exports = { redis, createClient };
