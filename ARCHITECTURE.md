# AntiForge Architecture

AntiForge (working name in the proposal: "OmniDesk") is a multi-tenant, domain-agnostic AI front desk. A business picks a domain template, connects a channel and a CRM, and an AI agent answers customers, captures leads, books appointments and keeps the CRM pipeline current. CRM stage changes flow back to the customer.

Primary reference: the approved proposal, https://claude.ai/artifact/XUAzZrPrGa4ZpZXHr6stzr. Section 7 lists every place this implementation differs from it and why.

## 1. Proposal summary (Phase 1 extraction)

| Topic | Proposal says |
|-------|---------------|
| Vision | Any business switches on an AI front desk in ~5 minutes; chats become a CRM pipeline; CRM changes message the customer; humans can take over |
| Architecture | n8n (router + AI agent + tools), Express API, PostgreSQL, Twenty CRM, all on one EC2 host with Docker Compose and Caddy (HTTPS on `sslip.io`); Next.js web app on AWS Amplify |
| Agent | n8n AI Agent with Gemini, Postgres Chat Memory (`tenant:phone`), tools: CRM upsert contact, update stage, add note, check availability, book appointment, handoff; Information Extractor for intent / lead score / sentiment |
| CRM | Twenty (self-hosted, open source) via REST; Person + Opportunity + Note; stages NEW → SCREENING → MEETING → PROPOSAL → CUSTOMER (+ LOST); Twenty webhook on stage change → WhatsApp message |
| Data ingestion | WhatsApp Trigger + web-chat webhook normalised to one envelope; dedupe on WhatsApp message id; STOP opt-out; human-mode gate |
| Domain abstraction | JSON domain templates (persona, goals, lead fields, guardrails, handoff triggers, pipeline, stage messages, sample config); tenant config (services, hours, FAQs) |
| AWS | EC2 t3.large (ap-south-1), Elastic IP, security group 22/80/443, Amplify Hosting (monorepo `apps/web`), EBS snapshots; production path: ECS Fargate, RDS, SQS, Secrets Manager, Cognito, CloudWatch |
| Security | Shared API key between web and API; browser never sees it (Next.js proxy); webhooks protected by a shared secret; secrets only in `.env`; production path Cognito + Secrets Manager |
| Stack | n8n, Gemini, WhatsApp Cloud API, Twenty, PostgreSQL 16, Node 22 / Express 5, Next.js, Caddy, Docker Compose, GitHub Actions |
| Roadmap | Phases 0–5 with checkpoints at H3, H6 (v0.5.0), H8:30 (v0.8.0), H10 (freeze, v1.0.0) |

## 2. System context

```mermaid
flowchart LR
  subgraph Channels
    WA[WhatsApp Cloud API]
    BR[Browser]
  end
  subgraph Amplify[AWS Amplify]
    WEB[Next.js web app<br/>onboarding, inbox, CRM settings, insights, playground]
  end
  subgraph EC2[AWS EC2 - Docker Compose]
    CADDY[Caddy HTTPS]
    N8N[n8n orchestrator<br/>agent + tools]
    API[AntiForge API<br/>Express 5]
    PG[(PostgreSQL<br/>tenants, conversations,<br/>chat memory, native CRM)]
    TW[Twenty CRM]
  end
  GEM[Gemini]
  GCAL[Google Calendar]
  SF[Salesforce / other CRMs]

  WA --> CADDY --> N8N
  BR --> WEB --> CADDY --> API
  N8N -- prepare / tools / outbound --> API
  API -- web chat, staff replies, CRM-event messages --> N8N
  N8N --> GEM
  N8N --> GCAL
  API --> PG
  N8N -- chat memory --> PG
  API -- CRM adapter --> TW
  API -. CRM adapter .-> SF
  TW -- webhook --> API
  N8N -- reply --> WA
```

## 3. Components and responsibilities

| Component | Location | Responsibility |
|-----------|----------|----------------|
| **n8n orchestrator** | `n8n/workflows/antiforge-*.json` | Channel triggers, AI Agent + Gemini, Postgres chat memory, calendar tools, insight extraction, WhatsApp send. Holds channel and Google credentials. Contains no business rules. |
| **AntiForge API** | `apps/api` | Tenancy, auth + RBAC, inbound pipeline (normalise, resolve tenant, dedupe, opt-out, human gate), prompt building, CRM service + adapters, agent tool endpoints, inbox, stats, CRM webhooks |
| **CRM abstraction** | `apps/api/src/crm` | Canonical model, provider adapters, field and stage mapping, permission checks, schema discovery, webhook parsing |
| **Domain templates** | `templates/domains/*.json` | Persona, terminology, lead fields, guardrails, handoff triggers, booking rules, canonical pipeline and default provider stage maps, stage messages, sample knowledge |
| **PostgreSQL** | `db/migrations` | System of record for tenants, conversations, messages, API keys, encrypted CRM connections, native CRM tables; n8n's own schema and chat memory |
| **Web app** | `apps/web` | Login, onboarding, inbox with takeover/reply, playground, CRM connection + field mapping, insights. Calls the API only through a server-side proxy |
| **Twenty CRM** | separate compose stack | Default CRM provider |
| **Infra** | `infra/`, `.github/workflows`, `amplify.yml` | Compose stack, Caddy, CI, deploy |

### API module layout

```
apps/api/src
├── app.js                 Express app factory (dependency-injected: db, crm registry, n8n client, config)
├── server.js              process entry: config, migrations, listen
├── config.js              environment parsing and validation (zod)
├── db.js                  pg pool + SQL migration runner
├── logger.js              pino with secret redaction
├── http/                  error type, async handler, validation helper
├── security/              api-key auth, RBAC policy, tenant scoping, AES-256-GCM secret box
├── channels/normalize.js  WhatsApp / web payload → canonical inbound message
├── domain/                template schema + loader, prompt builder, terminology
├── crm/
│   ├── model.js           canonical entities, stages, CrmError
│   ├── registry.js        provider name → adapter factory
│   ├── service.js         permission-aware operations, field/stage mapping, normalisation
│   └── adapters/          twenty.js, native.js, salesforce.js
├── services/              tenants, conversations (inbound pipeline), messaging (outbound), stats
└── routes/                auth, tenants, conversations, crm, agent (n8n), webhooks, chat, health
```

## 4. Core flows

### 4.1 Inbound message → reply

```mermaid
sequenceDiagram
  participant C as Customer
  participant N as n8n
  participant A as API
  participant G as Gemini
  participant R as CRM adapter
  C->>N: WhatsApp message (or web chat via API)
  N->>A: POST /v1/agent/inbound {source, payload}
  A->>A: normalise, resolve tenant, upsert conversation, dedupe, opt-out, status gate
  A->>R: get contact + open deal (grounding context)
  A-->>N: {action: reply, system_prompt, session_id, conversation_id, reply_target}
  N->>G: AI Agent (system prompt + memory + tools)
  G->>N: tool calls
  N->>A: POST /v1/agent/tools/{crm_upsert_contact|crm_update_stage|crm_add_note|crm_get_context|handoff_to_human}
  A->>R: permission-checked CRM operation
  N->>A: POST /v1/agent/outbound {conversation_id, text}
  A-->>N: {send: true, channel, to, phone_number_id}
  N->>C: WhatsApp send (web: reply already logged, browser polls)
```

`action` can also be `skip` (duplicate, human mode, opted out, unknown tenant) or `auto_reply` (opt-out confirmation, resume confirmation) with the text to send.

### 4.2 CRM → customer

Twenty (or another provider) calls `POST /v1/webhooks/crm/:tenantId/:token`. The adapter parses the provider payload into a canonical `deal.updated` event; the service maps the provider stage to a canonical stage, finds the conversation by `crm_deal_id`, and if the stage changed, renders the template's `stage_messages[canonicalStage]` and sends it through n8n's `agent-send` webhook. Stage changes made by the agent itself are already stored, so they do not echo.

### 4.3 Staff takeover

Inbox → `PATCH /v1/conversations/:id {status: human}`; inbound messages are logged but the agent is skipped. Staff replies go through `POST /v1/conversations/:id/reply` → n8n `agent-send`. `handoff_to_human` sets the same status and alerts the owner.

## 5. CRM abstraction

### 5.1 Canonical model

| Entity | Fields |
|--------|--------|
| Contact | `id, name, firstName, lastName, phone, email, attributes{}` |
| Deal | `id, title, stage (canonical), providerStage, amount, currency, contactId` |
| Note | `id, title, body, contactId` |

Canonical stages: `inquiry → qualified → booked → won`, plus `lost`. Each template declares the stages it uses and the label shown to customers (a clinic's `booked` is an "appointment", real estate's is a "site visit").

### 5.2 Adapter interface

```js
{
  provider: 'twenty',
  capabilities: { webhooks: true, discovery: true, notes: true },
  async testConnection(),
  async describe(),                                // dynamic discovery: objects + fields
  async findContactByPhone(phone),
  async getContact(id),
  async createContact(fields), async updateContact(id, fields),
  async listDealsForContact(contactId),
  async createDeal(fields), async updateDeal(id, fields),
  async addNote({ contactId, title, body }),
  parseWebhook(payload)                            // → { type, dealId, providerStage } | null
}
```

Adapters only translate between the canonical model and the provider API. They never decide permissions or mappings.

### 5.3 CRM service (provider-independent)

- **Permissions:** each tenant CRM connection has `permissions` such as `{ contact: ['read','create','update'], deal: ['read','create','update'], note: ['create'] }`. Every call is checked; deletes are not exposed to the agent at all. Denials return `403 crm_permission_denied` and are logged.
- **Field mapping:** templates define canonical lead fields (`budget`, `unit_size`, `preferred_time`…). The connection's `field_map` maps them to provider fields (`budget → budget` in Twenty, `budget → Budget__c` in Salesforce). Unmapped attributes are not dropped: they are written to a note so no captured data is lost.
- **Stage mapping:** `stage_map` maps canonical → provider stage (`booked → MEETING` in Twenty, `booked → Id. Decision Makers` in Salesforce); the reverse map is used for webhooks.
- **Normalisation:** phone numbers normalised to E.164 digits; national number + calling code derived for providers that store them separately.
- **Discovery:** `GET /v1/crm/schema` returns the provider's objects and fields so the web app can offer them in the field-mapping UI.

### 5.4 Providers

| Provider | Status | Notes |
|----------|--------|-------|
| `twenty` | Primary (proposal) | REST `/rest/people`, `/rest/opportunities`, `/rest/notes`, `/rest/noteTargets`, metadata for discovery, webhooks for stage changes |
| `native` | NEW | Built-in Postgres CRM for businesses that have no CRM. Fully functional and the zero-dependency demo path |
| `salesforce` | NEW, contract-tested | OAuth 2.0 client-credentials flow, REST + SOQL, `Contact` / `Opportunity` / `Task`, `describe` for discovery. No live org was available (no Trailhead account); see §8 |

Adding a provider = one adapter file + one registry line + contract tests. The agent workflow, prompts and API routes do not change.

### 5.5 Build vs integrate

Building a custom CRM was rejected as the primary path: a credible CRM (pipelines, roles, reporting, mobile) is far outside a hackathon, and businesses already own CRMs. The proposal's choice (integrate Twenty, an open-source CRM the business can self-host) is kept. The `native` adapter is deliberately minimal (contacts, deals, notes) and exists so the product works with no CRM at all, not to compete with one.

## 6. Domain configuration

Three layers, merged at prompt-build time:

1. **Base rules** (code, `domain/prompt.js`): reply style, language matching, honesty, booking procedure, tool usage. Derived from the baseline Aria prompt.
2. **Domain template** (`templates/domains/<id>.json`, validated by zod): persona, terminology, goals, lead fields, guardrails, handoff triggers, booking config, pipeline + default stage maps, stage messages, sample knowledge.
3. **Tenant config** (`tenants.config`): business name, knowledge (facts, services, hours, address, FAQs), overrides of terminology and lead fields.

Templates shipped: `real_estate` (the Aurelia baseline), `clinic`, `salon`, `coaching`, `restaurant`, `custom`.

## 7. Deviations from the proposal (improvements, called out explicitly)

| # | Proposal | Implemented | Why |
|---|----------|-------------|-----|
| D1 | CRM calls as n8n HTTP Request nodes inside sub-workflows | CRM calls in the API's CRM service; n8n tools call `/v1/agent/tools/*` | Required CRM abstraction (multiple providers, permissions, field mapping) and unit tests; n8n JSON cannot be unit-tested. n8n stays the orchestrator. |
| D2 | Tenant lookup, dedupe and prompt building as n8n Postgres + Code nodes | One API call `POST /v1/agent/inbound` | Same reasoning; one tested code path for both channels |
| D3 | Shared API key between web and API | Per-principal API keys (hashed) with roles `platform_admin`, `tenant_admin`, `agent`, `service` and tenant scoping | Required RBAC and tenant isolation. Still no third-party identity provider; Cognito remains the production path |
| D4 | Twenty API key stored as an n8n credential | CRM credentials stored per tenant, AES-256-GCM encrypted with `CREDENTIALS_KEY` | Each tenant can bring its own CRM; Secrets Manager/KMS is the production path |
| D5 | Stage messages keyed by Twenty stage names | Keyed by canonical stage | Provider independence |
| D6 | Twenty webhook handled by an n8n workflow | Handled by the API (`/v1/webhooks/crm/...`), sends via n8n `agent-send` | Needs adapter parsing and the reverse stage map |
| D7 | — | `native` and `salesforce` adapters | Demonstrates provider independence; native gives a dependency-free demo |
| D8 | PostgreSQL 16 | PostgreSQL 17 in the Compose stack | n8n 2.49 logs that Postgres 16 "is outside the supported range and receives compatibility support only". The API suite passes on both 16 and 17. |
| D9 | Shared API key added by the Next.js proxy | The proxy forwards the signed-in user's own key from an httpOnly cookie | Lets the API enforce each user's role and tenant (D3) instead of one shared identity |
| D10 | n8n workflows built by hand in the editor | Generated by `n8n/build-workflows.mjs`, imported with `scripts/n8n-setup.sh` | Reviewable diffs, no merge conflicts in n8n JSON (the proposal's "one owner per workflow" risk) |

## 8. Security model

| Concern | Implementation |
|---------|----------------|
| Authentication | `x-api-key` header; keys are random 32-byte tokens, stored as SHA-256 hashes; bootstrap platform-admin key from env |
| Authorisation | Role → permission policy in `security/rbac.js`; every route declares the permission it needs |
| Tenant isolation | Principals bound to one tenant can only address that tenant; every query filters by `tenant_id`; cross-tenant access returns 404 |
| n8n → API | `service` role key, limited to `agent:*` permissions |
| API → n8n | `x-hook-secret` header checked by n8n webhook Header Auth |
| CRM webhooks | Unguessable per-tenant token in the URL path, compared in constant time |
| Secrets | `.env` only (never committed); CRM credentials encrypted at rest; logs redact `authorization`, `x-api-key`, tokens, passwords |
| Input validation | zod schemas on every request body and query |
| CRM safety | Permission matrix per connection; no delete operations exposed to the agent |
| Browser | API key kept in an httpOnly cookie; the Next.js server proxy adds it |

## 9. Deployment

**Hackathon (as proposed):** EC2 t3.large in `ap-south-1`, Docker Compose (`infra/docker-compose.yml`: Caddy, Postgres 17, n8n, API), Twenty as a separate compose stack on port 3000, Caddy issuing certificates for `n8n.`, `api.`, `crm.` on `<elastic-ip>.sslip.io`. Web app on Amplify Hosting from `apps/web`. GitHub Actions: CI on every PR, SSH deploy of the backend on push to `main`.

**Production path (proposal's scale table):** n8n queue mode with workers on ECS Fargate, SQS in front of webhooks, RDS PostgreSQL Multi-AZ, Secrets Manager for tenant credentials, Cognito for users, CloudWatch logs and alarms, one Twenty workspace per tenant.

## 10. Known limitations

- **Salesforce** is verified against documented API shapes with mocked HTTP only; it has not run against a live org (no org available; see README for a free Developer Edition path). It does not receive webhooks yet.
- **Twenty** is verified live (`npm run crm:live-check` and the webhook loop) against `twentycrm/twenty:latest` on 2026-11-28. Field shapes change between Twenty versions; re-run the live check after upgrading.
- **Twenty webhook tokens:** Twenty's worker logs the full target URL, which contains the per-tenant token. Anyone with access to Twenty's logs can read it. Verifying Twenty's signed-payload header instead of a path token is the planned fix.
- **Agent quality** (Gemini) cannot be covered by unit tests. Without a Gemini key the pipeline was verified up to the agent; the agent's failure path (fallback reply + handoff) was verified end to end.
- **WhatsApp** live sending was not exercised (no Meta credentials available here); the web chat channel goes through the same pipeline.
- **Amplify + Next.js 16:** the build spec follows the proposal, but Amplify's support for Next.js 16 server features was not verified. If Amplify rejects the build, run the web app on the EC2 host (`npm run build && npm start` behind Caddy) until support is confirmed.
- **Phone numbers** are split assuming 10-digit national numbers after the default calling code (India, North America and many others).
- WhatsApp outside the 24-hour window requires approved message templates (not implemented).
