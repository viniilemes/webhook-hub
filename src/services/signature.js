'use strict';

const crypto = require('crypto');

/**
 * Assina o corpo do webhook com HMAC-SHA256, no mesmo estilo usado por
 * provedores como GitHub/Stripe. O cliente recebe o header:
 *
 *   X-Webhook-Signature: sha256=<hex>
 *
 * e valida recomputando o HMAC com o `secret` compartilhado.
 *
 * @param {string} payload  corpo bruto (string JSON) que será enviado
 * @param {string} secret   segredo da subscription
 * @returns {string} assinatura no formato "sha256=<hex>"
 */
function sign(payload, secret) {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload, 'utf8');
  return `sha256=${hmac.digest('hex')}`;
}

/**
 * Verifica uma assinatura recebida, com comparação em tempo constante.
 * Útil para o exemplo de receiver e para testes.
 */
function verify(payload, secret, signature) {
  const expected = sign(payload, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature || '');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = { sign, verify };
