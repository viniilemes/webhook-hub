'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { sign, verify } = require('../src/services/signature');

test('sign produz o formato sha256=<hex>', () => {
  const sig = sign('{"a":1}', 'segredo');
  assert.match(sig, /^sha256=[a-f0-9]{64}$/);
});

test('a mesma entrada produz a mesma assinatura (determinístico)', () => {
  assert.strictEqual(sign('payload', 'k'), sign('payload', 'k'));
});

test('segredos diferentes produzem assinaturas diferentes', () => {
  assert.notStrictEqual(sign('payload', 'k1'), sign('payload', 'k2'));
});

test('verify aceita uma assinatura válida', () => {
  const body = JSON.stringify({ hello: 'world' });
  const sig = sign(body, 'top-secret');
  assert.strictEqual(verify(body, 'top-secret', sig), true);
});

test('verify rejeita assinatura adulterada ou segredo errado', () => {
  const body = JSON.stringify({ hello: 'world' });
  const sig = sign(body, 'top-secret');
  assert.strictEqual(verify(body, 'wrong-secret', sig), false);
  assert.strictEqual(verify(body + 'x', 'top-secret', sig), false);
  assert.strictEqual(verify(body, 'top-secret', 'sha256=deadbeef'), false);
});
