'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Carregador mínimo de .env (sem dependência externa).
 * Não sobrescreve variáveis já presentes em process.env.
 */
function loadEnvFile() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();

    // Remove aspas envolventes, se houver
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function float(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isNaN(parsed) ? fallback : parsed;
}

const config = {
  port: int('PORT', 3000),

  databaseUrl:
    process.env.DATABASE_URL ||
    'postgres://webhook:webhook@localhost:5432/webhook_hub',

  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',

  retry: {
    maxAttempts: int('MAX_DELIVERY_ATTEMPTS', 6),
    baseDelayMs: int('RETRY_BASE_DELAY_MS', 1000),
    maxDelayMs: int('RETRY_MAX_DELAY_MS', 3600000),
    jitterRatio: float('RETRY_JITTER_RATIO', 0.2),
  },

  http: {
    timeoutMs: int('HTTP_TIMEOUT_MS', 10000),
  },

  worker: {
    concurrency: int('WORKER_CONCURRENCY', 5),
    pollIntervalMs: int('WORKER_POLL_INTERVAL_MS', 1000),
  },
};

module.exports = config;
