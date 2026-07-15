'use strict';

const config = require('../config');

/**
 * Calcula o atraso (em ms) da próxima tentativa usando Exponential Backoff
 * com jitter, respeitando um teto máximo.
 *
 *   delay = base * 2^(attempt - 1)
 *   delay = min(delay, maxDelay)
 *   delay = delay ± (delay * jitterRatio)   // jitter "full" simétrico
 *
 * @param {number} attempt  Número da tentativa que acabou de FALHAR (1-based).
 * @param {object} [opts]   Sobrescreve parâmetros do config (útil em testes).
 * @returns {number} atraso em milissegundos (inteiro, >= 0)
 */
function computeBackoffDelay(attempt, opts = {}) {
  const base = opts.baseDelayMs ?? config.retry.baseDelayMs;
  const max = opts.maxDelayMs ?? config.retry.maxDelayMs;
  const jitterRatio = opts.jitterRatio ?? config.retry.jitterRatio;
  const rng = opts.rng ?? Math.random;

  const safeAttempt = Math.max(1, attempt);

  // Exponencial com proteção contra overflow (Math.pow pode estourar).
  const exponential = base * Math.pow(2, safeAttempt - 1);
  const capped = Math.min(exponential, max);

  // Jitter simétrico: ± (capped * jitterRatio)
  const jitterSpan = capped * jitterRatio;
  const jitter = (rng() * 2 - 1) * jitterSpan;

  return Math.max(0, Math.round(capped + jitter));
}

module.exports = { computeBackoffDelay };
