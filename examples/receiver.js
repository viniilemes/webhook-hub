'use strict';

/**
 * Receiver de exemplo: um "cliente" que recebe webhooks do hub, valida a
 * assinatura HMAC e — para demonstrar a resiliência — pode simular falhas
 * temporárias.
 *
 * Uso:
 *   SECRET=<secret-da-subscription> node examples/receiver.js
 *
 * Variáveis:
 *   PORT        porta HTTP (default 4000)
 *   SECRET      segredo compartilhado para validar a assinatura
 *   FAIL_TIMES  falha nas N primeiras entregas de cada webhook (default 0)
 */

const http = require('http');
const crypto = require('crypto');

const PORT = Number.parseInt(process.env.PORT || '4000', 10);
const SECRET = process.env.SECRET || '';
const FAIL_TIMES = Number.parseInt(process.env.FAIL_TIMES || '0', 10);

// Conta tentativas por webhook id para simular falhas temporárias.
const attemptsSeen = new Map();

function verifySignature(rawBody, signature) {
  if (!SECRET) return true; // sem secret configurado, não valida
  const hmac = crypto.createHmac('sha256', SECRET);
  hmac.update(rawBody, 'utf8');
  const expected = `sha256=${hmac.digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature || '');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405);
    return res.end();
  }

  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    const signature = req.headers['x-webhook-signature'];
    const webhookId = req.headers['x-webhook-id'] || 'unknown';

    if (!verifySignature(raw, signature)) {
      console.log(`[receiver] assinatura INVÁLIDA para webhook ${webhookId}`);
      res.writeHead(401);
      return res.end('invalid signature');
    }

    const seen = (attemptsSeen.get(webhookId) || 0) + 1;
    attemptsSeen.set(webhookId, seen);

    if (seen <= FAIL_TIMES) {
      console.log(`[receiver] simulando falha (${seen}/${FAIL_TIMES}) para webhook ${webhookId}`);
      res.writeHead(500);
      return res.end('simulated failure');
    }

    const body = JSON.parse(raw);
    console.log(
      `[receiver] webhook ${webhookId} recebido na tentativa ${seen} ` +
        `(evento: ${body.event?.type})`
    );
    res.writeHead(200);
    res.end('ok');
  });
});

server.listen(PORT, () => {
  console.log(`[receiver] ouvindo em http://localhost:${PORT} (FAIL_TIMES=${FAIL_TIMES})`);
});
