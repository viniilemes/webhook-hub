'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { computeBackoffDelay } = require('../src/utils/backoff');

// rng fixo em 0.5 => jitter simétrico neutro ((0.5*2-1)=0), delay = base puro.
const noJitter = { rng: () => 0.5 };
const opts = { baseDelayMs: 1000, maxDelayMs: 3600000, jitterRatio: 0.2, ...noJitter };

test('cresce exponencialmente: base * 2^(attempt-1)', () => {
  assert.strictEqual(computeBackoffDelay(1, opts), 1000); // 1000 * 2^0
  assert.strictEqual(computeBackoffDelay(2, opts), 2000); // 1000 * 2^1
  assert.strictEqual(computeBackoffDelay(3, opts), 4000); // 1000 * 2^2
  assert.strictEqual(computeBackoffDelay(4, opts), 8000); // 1000 * 2^3
});

test('respeita o teto máximo (maxDelayMs)', () => {
  const capped = computeBackoffDelay(50, { ...opts, maxDelayMs: 60000 });
  assert.strictEqual(capped, 60000);
});

test('attempt < 1 é tratado como 1', () => {
  assert.strictEqual(computeBackoffDelay(0, opts), 1000);
  assert.strictEqual(computeBackoffDelay(-5, opts), 1000);
});

test('jitter mantém o delay dentro de ±jitterRatio', () => {
  const base = 4000; // attempt=3
  const ratio = 0.2;
  for (let i = 0; i < 1000; i++) {
    const d = computeBackoffDelay(3, { baseDelayMs: 1000, maxDelayMs: 3600000, jitterRatio: ratio });
    assert.ok(d >= base * (1 - ratio) - 1, `delay ${d} abaixo do mínimo`);
    assert.ok(d <= base * (1 + ratio) + 1, `delay ${d} acima do máximo`);
  }
});

test('nunca retorna valor negativo', () => {
  const d = computeBackoffDelay(1, { baseDelayMs: 100, maxDelayMs: 3600000, jitterRatio: 5, rng: () => 0 });
  assert.ok(d >= 0);
});
