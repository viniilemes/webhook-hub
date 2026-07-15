# Webhook Hub — Comunicação Resiliente entre Sistemas

Serviço de mensageria para **notificação automática entre sistemas via Webhooks**.
Sistemas se cadastram para receber eventos; o hub garante a entrega mesmo diante
de falhas temporárias do cliente, aplicando **retry com Exponential Backoff** e
persistindo o estado das tentativas.

> **Função:** Desenvolvedor Back-End
> **Stack:** Node.js · Express · Axios · Redis · PostgreSQL

---

## ✨ Funcionalidades

- **Cadastro de URLs de clientes** para recebimento de eventos (com filtro por tipo de evento).
- **Política de Retry com Exponential Backoff** (com _jitter_ e teto máximo).
- **Persistência do estado das tentativas com Redis** — fila de agendamento (delay queue) baseada em `ZSET`.
- **Garantia de entrega** mesmo com falhas temporárias do cliente, via:
  - fonte de verdade durável no **PostgreSQL**;
  - **reconciliação** periódica que reenfileira entregas presas (rede de segurança contra jobs perdidos);
  - _dead-letter_ após esgotar as tentativas.
- **Assinatura HMAC-SHA256** de cada webhook (header `X-Webhook-Signature`).
- **Idempotência**: cada entrega tem um `X-Webhook-Id` estável para o cliente deduplicar.

---

## 🏗️ Arquitetura

```
                 POST /events
Sistema A  ───────────────────────►  ┌─────────────────────────────┐
(produtor)                           │          API (Express)      │
                                     │  • persiste evento          │
                                     │  • cria 1 delivery por       │
                                     │    subscription assinante    │
                                     │  • enfileira no Redis        │
                                     └──────────────┬──────────────┘
                                                    │
                             PostgreSQL             │  Redis (ZSET: delay queue)
                       (fonte de verdade)           ▼  score = quando entregar
              ┌──────────────────────┐   ┌────────────────────────────────┐
              │ subscriptions        │   │ webhook:deliveries:schedule    │
              │ events               │   │  member=deliveryId, score=ts    │
              │ deliveries           │◄──┤                                │
              │ delivery_attempts    │   └───────────────┬────────────────┘
              └──────────────────────┘                   │ popDue() (Lua atômico)
                        ▲                                 ▼
                        │                     ┌────────────────────────────┐
                        │  atualiza estado    │      Delivery Worker        │
                        └─────────────────────┤ • POST via Axios            │
                                              │ • 2xx  → delivered          │
                        HTTP POST + HMAC      │ • erro → backoff + retry    │──►  Sistema B
                    ◄─────────────────────────┤ • esgotou → failed (DLQ)    │     (consumidor)
                                              │ • reconcilia presas         │
                                              └────────────────────────────┘
```

**Por que é resiliente?** O evento só é confirmado (`202 Accepted`) depois de
gravado no PostgreSQL. O Redis é usado como fila rápida de agendamento, mas se
um job se perder (falha de infra, worker morto no meio da entrega), o loop de
**reconciliação** encontra a entrega ainda `pending`/`delivering` no Postgres e
a reenfileira. Como o `member` do ZSET é o próprio `deliveryId`, reenfileirar é
idempotente (só atualiza o score, não duplica).

---

## 🚀 Como rodar

### 1. Suba a infraestrutura (Redis + PostgreSQL)

```bash
docker compose up -d
```

### 2. Instale as dependências e configure o ambiente

```bash
npm install
cp .env.example .env   # ajuste se necessário
```

### 3. Aplique o schema do banco

```bash
npm run migrate
```

### 4. Suba a aplicação (API + worker no mesmo processo)

```bash
npm start
```

> Em produção, escale separadamente: `npm run start:api` e `npm run start:worker`.

---

## 🧪 Demonstração ponta a ponta

Em três terminais:

```bash
# Terminal 1 — o hub
npm start

# Terminal 2 — um receiver que FALHA nas 2 primeiras tentativas
FAIL_TIMES=2 PORT=4000 SECRET=<preencher-depois> npm run receiver
```

```bash
# Terminal 3 — cadastra a URL do cliente e publica um evento
# 1) Cadastra a subscription (copie o "secret" e o "id" retornados)
curl -s -X POST http://localhost:3000/subscriptions \
  -H 'Content-Type: application/json' \
  -d '{"url":"http://localhost:4000","eventTypes":["order.created"]}'

# 2) Reinicie o receiver do Terminal 2 usando o SECRET retornado acima.

# 3) Publica um evento (o hub cria a delivery e tenta entregar)
curl -s -X POST http://localhost:3000/events \
  -H 'Content-Type: application/json' \
  -d '{"eventType":"order.created","payload":{"orderId":123,"total":99.9}}'

# 4) Acompanhe a entrega e as tentativas (retry com backoff em ação)
curl -s http://localhost:3000/deliveries/<deliveryId>
```

O receiver retorna `500` nas duas primeiras tentativas; o hub aplica o backoff
exponencial e, na terceira, o receiver responde `200` — a entrega fica
`delivered`. Todo o histórico aparece em `delivery_attempts`.

---

## 📡 API

| Método   | Rota                  | Descrição                                            |
| -------- | --------------------- | ---------------------------------------------------- |
| `POST`   | `/subscriptions`      | Cadastra URL de cliente. Body: `{url, eventTypes?, secret?}` |
| `GET`    | `/subscriptions`      | Lista subscriptions (`?active=true` filtra ativas)   |
| `GET`    | `/subscriptions/:id`  | Detalha uma subscription                             |
| `PATCH`  | `/subscriptions/:id`  | Ativa/desativa. Body: `{active: boolean}`            |
| `DELETE` | `/subscriptions/:id`  | Remove a subscription                                |
| `POST`   | `/events`             | Publica evento. Body: `{eventType, payload?}` → `202`|
| `GET`    | `/deliveries/:id`     | Estado da entrega + histórico de tentativas          |
| `GET`    | `/health`             | Health check (Postgres, Redis e métricas da fila)    |

> `eventTypes` vazio na subscription = **assina todos** os eventos.

### Assinatura (HMAC)

Cada requisição enviada ao cliente inclui:

```
X-Webhook-Id:        <id da delivery — use para idempotência>
X-Webhook-Event:     <tipo do evento>
X-Webhook-Attempt:   <número da tentativa>
X-Webhook-Signature: sha256=<hmac-sha256 do corpo com o secret>
```

O cliente valida recomputando o HMAC do corpo bruto com o `secret` da
subscription (veja `examples/receiver.js`).

---

## ⚙️ Política de Retry (Exponential Backoff)

```
delay = base * 2^(tentativa - 1)
delay = min(delay, maxDelay)          # teto
delay = delay ± (delay * jitterRatio) # jitter simétrico contra thundering herd
```

Configurável via `.env`:

| Variável                | Default   | Descrição                                   |
| ----------------------- | --------- | ------------------------------------------- |
| `MAX_DELIVERY_ATTEMPTS` | `6`       | Tentativas antes do _dead-letter_           |
| `RETRY_BASE_DELAY_MS`   | `1000`    | Atraso base                                 |
| `RETRY_MAX_DELAY_MS`    | `3600000` | Teto do atraso (1h)                         |
| `RETRY_JITTER_RATIO`    | `0.2`     | Amplitude do jitter (0..1)                  |
| `HTTP_TIMEOUT_MS`       | `10000`   | Timeout de cada POST ao cliente             |
| `WORKER_CONCURRENCY`    | `5`       | Entregas processadas em paralelo            |

Com os defaults, os atrasos entre tentativas são aproximadamente
**1s → 2s → 4s → 8s → 16s → 32s** (± jitter).

---

## 🗃️ Modelo de dados

- **subscriptions** — URLs cadastradas, tipos de evento assinados, `secret`, `active`.
- **events** — eventos publicados (`event_type`, `payload` JSONB).
- **deliveries** — estado de cada entrega (`status`, `attempts`, `next_attempt_at`, …). Fonte de verdade.
- **delivery_attempts** — histórico auditável de cada tentativa individual (status, erro, duração).

Estados de uma delivery: `pending` → `delivering` → `delivered` | `failed` (dead-letter).

---

## ✅ Testes

Testes de unidade da lógica pura (backoff e assinatura HMAC), sem depender de infra:

```bash
npm test
```

---

## 📁 Estrutura

```
src/
├── config.js               # configuração + loader de .env (sem deps)
├── index.js                # entrypoint API + worker
├── api/
│   ├── server.js           # app Express, /health, error handler
│   └── routes/             # subscriptions, events, deliveries
├── services/
│   ├── dispatcher.js       # publica evento → cria e enfileira deliveries
│   └── signature.js        # HMAC-SHA256
├── worker/
│   └── deliveryWorker.js   # entrega via Axios, retry/backoff, reconciliação
├── redis/
│   ├── client.js           # conexão ioredis
│   └── deliveryQueue.js    # delay queue (ZSET + Lua popDue atômico)
├── db/
│   ├── pool.js             # pool pg + transações
│   ├── schema.sql          # DDL
│   └── migrate.js          # aplica o schema
├── models/                 # subscription, event, delivery
└── utils/                  # logger, backoff
examples/receiver.js        # cliente de exemplo (valida HMAC, simula falhas)
test/                       # testes de unidade
```

---

## 📝 Licença

MIT
