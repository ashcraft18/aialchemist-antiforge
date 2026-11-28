-- AntiForge initial schema. Applied by apps/api/src/db.js (tracked in schema_migrations).

CREATE SCHEMA IF NOT EXISTS n8n;   -- n8n keeps its own tables here (DB_POSTGRESDB_SCHEMA=n8n)

CREATE TABLE domain_templates (
  id          text PRIMARY KEY,
  label       text NOT NULL,
  spec        jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  template_id        text NOT NULL REFERENCES domain_templates(id),
  wa_phone_number_id text UNIQUE,          -- routes inbound WhatsApp to this tenant
  owner_phone        text,                 -- receives handoff alerts
  calendar_id        text,
  timezone           text NOT NULL DEFAULT 'Asia/Kolkata',
  config             jsonb NOT NULL DEFAULT '{}',   -- assistant_name, knowledge, overrides
  crm_webhook_token  text NOT NULL,        -- secret path segment for CRM webhooks
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid REFERENCES tenants(id) ON DELETE CASCADE,   -- NULL = platform-wide key
  role         text NOT NULL CHECK (role IN ('platform_admin','tenant_admin','agent','service')),
  name         text NOT NULL,
  key_hash     text NOT NULL UNIQUE,      -- sha256 of the key; the key itself is never stored
  key_prefix   text NOT NULL,             -- first characters, to recognise a key in the UI
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  CHECK ((role IN ('tenant_admin','agent')) = (tenant_id IS NOT NULL))
);

CREATE TABLE crm_connections (
  tenant_id        uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  credentials_enc  text,                  -- AES-256-GCM, see security/secretBox.js
  settings         jsonb NOT NULL DEFAULT '{}',   -- permissions, field_map, stage_map
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel         text NOT NULL CHECK (channel IN ('whatsapp','web')),
  customer_id     text NOT NULL,           -- E.164 digits (WhatsApp) or web session id
  customer_name   text,
  status          text NOT NULL DEFAULT 'bot' CHECK (status IN ('bot','human','opted_out')),
  stage           text NOT NULL DEFAULT 'inquiry'
                  CHECK (stage IN ('inquiry','qualified','booked','won','lost')),
  crm_contact_id  text,
  crm_deal_id     text,
  last_intent     text,
  lead_score      int CHECK (lead_score BETWEEN 0 AND 100),
  sentiment       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, channel, customer_id)
);
CREATE INDEX conversations_tenant_recent ON conversations (tenant_id, last_message_at DESC);
CREATE INDEX conversations_deal ON conversations (tenant_id, crm_deal_id);

CREATE TABLE messages (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction       text NOT NULL CHECK (direction IN ('in','out')),
  sender          text NOT NULL CHECK (sender IN ('customer','bot','agent','system')),
  body            text NOT NULL,
  external_id     text UNIQUE,            -- WhatsApp message id: blocks duplicate webhook deliveries
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation ON messages (conversation_id, id);

-- Built-in CRM used by the "native" adapter (businesses with no external CRM)
CREATE TABLE crm_native_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text,
  phone       text,
  email       text,
  fields      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, phone)
);

CREATE TABLE crm_native_deals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id  uuid REFERENCES crm_native_contacts(id) ON DELETE SET NULL,
  title       text NOT NULL,
  stage       text NOT NULL,
  amount      numeric,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_native_deals_contact ON crm_native_deals (tenant_id, contact_id);

CREATE TABLE crm_native_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id  uuid REFERENCES crm_native_contacts(id) ON DELETE CASCADE,
  title       text NOT NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Who changed what in a CRM, without customer content
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  actor       text NOT NULL,              -- api key id or 'agent' / 'webhook'
  action      text NOT NULL,              -- e.g. crm.contact.create
  detail      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_tenant ON audit_log (tenant_id, created_at DESC);
