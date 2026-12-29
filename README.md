# Webhook Hub — Comunicação Resiliente entre Sistemas

Projeto de portfólio voltado ao backend e à comunicação assíncrona entre sistemas. A API recebe eventos e registra as entregas no PostgreSQL; o Redis agenda as tentativas, e um worker envia webhooks assinados, com novas tentativas após falhas temporárias.

> **Stack:** Node.js · Express · Axios · Redis · PostgreSQL
> **Contexto:** projeto demonstrativo de integração e resiliência; uso local para estudo.

---

## ✨ Funcionalidades

- **Cadastro de URLs de clientes** para recebimento de eventos (com filtro por tipo de evento).
- **Política de Retry com Exponential Backoff** (com _jitter_ e teto máximo).
- **Agendamento das tentativas com Redis** — fila de agendamento (delay queue) baseada em `ZSET`.
- **Mecanismos de recuperação e novas tentativas** diante de falhas temporárias, com:
  - fonte de verdade durável no **PostgreSQL**;
  - **reconciliação** periódica que reenfileira entregas presas (rede de segurança contra jobs perdidos);
  - _dead-letter_ após esgotar as tentativas.
- **Assinatura HMAC-SHA256** de cada webhook (header `X-Webhook-Signature`).
- **Identificador estável** (`X-Webhook-Id`) por entrega, para permitir deduplicação no consumidor.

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
**reconciliação** busca entregas `pending`/`delivering` no PostgreSQL, com tentativas restantes, e pode reenfileirá-las. Como o `member` do ZSET é o próprio `deliveryId`, reenfileirar é
idempotente na fila (só atualiza o score, não duplica a entrada). Isso não garante uma única entrega HTTP: o consumidor deve tratar possíveis duplicatas.

---

## 🚀 Como rodar

Pré-requisitos: **Node.js 18+**, npm e Docker Compose. Execute na raiz do repositório. Não publique a API de demonstração na internet; use somente dados e credenciais de teste.

### 1. Suba a infraestrutura (Redis + PostgreSQL)

```bash
docker compose up -d
```

### 2. Instale as dependências e configure o ambiente

```bash
npm ci
cp .env.example .env   # ajuste a configuração local se necessário
```

No PowerShell, a cópia equivalente é `Copy-Item .env.example .env`. Mantenha o `.env` fora do Git.

### 3. Aplique o schema do banco

```bash
npm run migrate
```

### 4. Suba a aplicação (API + worker no mesmo processo)

```bash
npm start
```

> Também existem comandos para executar a API e o worker separadamente (`npm run start:api` e `npm run start:worker`). O cenário com vários workers exige validação adicional.

---

## 🧪 Demonstração local ponta a ponta

Com a infraestrutura e o schema preparados, siga este roteiro em três terminais (Bash, por exemplo Git Bash ou WSL no Windows).

**1. Inicie o hub no terminal 1.**

```bash
npm start
```

**2. No terminal 3, cadastre a URL do receiver.**

```bash
curl -s -X POST http://localhost:3000/subscriptions \
  -H 'Content-Type: application/json' \
  -d '{"url":"http://localhost:4000","eventTypes":["order.created"]}'
```

Guarde de forma privada o segredo gerado para esta demonstração. Não o inclua no README, logs compartilhados ou commits.

**3. No terminal 2, inicie o receiver com esse segredo.**

```bash
read -rs SECRET
FAIL_TIMES=2 PORT=4000 SECRET="$SECRET" npm run receiver
```

O comando `read -rs SECRET` solicita o segredo sem exibi-lo.

**4. Publique o evento no terminal 3.**

```bash
curl -s -X POST http://localhost:3000/events \
  -H 'Content-Type: application/json' \
  -d '{"eventType":"order.created","payload":{"orderId":123,"total":99.9}}'
```

O retorno `202 Accepted` contém `deliveryIds`. Consulte uma entrega substituindo o texto abaixo pelo identificador retornado.

```bash
curl -s 'http://localhost:3000/deliveries/ID_DA_DELIVERY'
```

Resultado esperado: o receiver responde `500` nas duas primeiras tentativas e `200` na terceira. O estado final passa a ser `delivered`, com o histórico disponível em `delivery_attempts`. Esse roteiro está documentado, mas não foi executado na revisão de 29/12/2026 com Redis e PostgreSQL reais.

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
**1s → 2s → 4s → 8s → 16s** (± jitter).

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

Na revisão de 29/12/2026, os **10 testes unitários** de `test/backoff.test.js` e `test/signature.test.js` passaram no Node.js 24, sobre o commit `67ba574`. Isso não valida a integração com bancos reais, uma implantação ou a concorrência de vários workers.

---

## Status e próximos passos

O projeto é adequado para estudo e demonstração local. Antes de considerar uso produtivo, é necessário revisar e implementar controles de acesso à API, proteção dos segredos, validação dos destinos dos webhooks, testes de integração com PostgreSQL e Redis, tratamento de concorrência e observabilidade. A recuperação e as novas tentativas reduzem o risco de perdas, mas não oferecem garantia de entrega exatamente uma vez.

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

## Créditos

Repositório de Vinícius Lemes. O [commit inicial](https://github.com/viniilemes/webhook-hub/commit/67ba57417cdd62e8e13a842c4f214aa45cfa41d9) registra coautoria de Claude; o histórico original está preservado.

## 📝 Licença

MIT (conforme README original e `package.json`).
