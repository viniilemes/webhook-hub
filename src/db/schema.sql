-- =====================================================================
-- Webhook Hub — Esquema PostgreSQL
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ---------------------------------------------------------------------
-- subscriptions: URLs dos clientes cadastradas para receber eventos
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subscriptions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    url          TEXT        NOT NULL,
    -- Tipos de evento assinados. Array vazio = assina TODOS os eventos.
    event_types  TEXT[]      NOT NULL DEFAULT '{}',
    -- Segredo usado para assinar o payload (HMAC-SHA256).
    secret       TEXT        NOT NULL,
    active       BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_active
    ON subscriptions (active);

-- ---------------------------------------------------------------------
-- events: eventos publicados no hub
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS events (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type  TEXT        NOT NULL,
    payload     JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_events_event_type
    ON events (event_type);

-- ---------------------------------------------------------------------
-- deliveries: uma tentativa de entrega de um evento para uma subscription.
-- É a fonte de verdade (durável) do estado de cada entrega.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS deliveries (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id         UUID        NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    subscription_id  UUID        NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
    -- pending | delivering | delivered | failed (dead-letter)
    status           TEXT        NOT NULL DEFAULT 'pending',
    attempts         INTEGER     NOT NULL DEFAULT 0,
    max_attempts     INTEGER     NOT NULL,
    -- Momento agendado da próxima tentativa (usado para reconciliação).
    next_attempt_at  TIMESTAMPTZ,
    last_status_code INTEGER,
    last_error       TEXT,
    delivered_at     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deliveries_status
    ON deliveries (status);
CREATE INDEX IF NOT EXISTS idx_deliveries_event
    ON deliveries (event_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_subscription
    ON deliveries (subscription_id);
-- Suporta a reconciliação de entregas "presas" (pending/delivering vencidas).
CREATE INDEX IF NOT EXISTS idx_deliveries_reconcile
    ON deliveries (status, next_attempt_at);

-- ---------------------------------------------------------------------
-- delivery_attempts: histórico auditável de cada tentativa individual
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS delivery_attempts (
    id           BIGSERIAL PRIMARY KEY,
    delivery_id  UUID        NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
    attempt      INTEGER     NOT NULL,
    -- success | failure
    outcome      TEXT        NOT NULL,
    status_code  INTEGER,
    error        TEXT,
    duration_ms  INTEGER,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_delivery_attempts_delivery
    ON delivery_attempts (delivery_id);
