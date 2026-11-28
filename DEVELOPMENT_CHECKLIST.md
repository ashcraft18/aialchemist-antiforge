# Development Checklist

`[x]` = implemented **and** verified. `[ ]` = pending or not yet verified. **BLOCKED** items name the missing dependency.

## 1. Proposal review
- [x] Read the approved proposal end to end — *Outcome:* summary table in `ARCHITECTURE.md` §1
- [x] Extract components, flows, AWS services, security model, roadmap — *Outcome:* `ARCHITECTURE.md` §1–3, §8–9
- [x] Record deviations explicitly — *Outcome:* `ARCHITECTURE.md` §7

## 2. Existing codebase analysis
- [x] Inventory every file and node of `antiforge/` (read-only) — *Outcome:* `CODEBASE_ANALYSIS.md` §1–3
- [x] Trace execution order, state, prompts, config, error handling, security — *Outcome:* `CODEBASE_ANALYSIS.md` §2–3
- [x] List defects and limitations — *Outcome:* L1–L13 in `CODEBASE_ANALYSIS.md` §4
- [x] REUSE / REFACTOR / NEW / REMOVE mapping — *Outcome:* `CODEBASE_ANALYSIS.md` §5

## 3. Architecture gap analysis
- [x] Target architecture, component responsibilities, flows — *Outcome:* `ARCHITECTURE.md`
- [x] CRM adapter strategy and build-vs-integrate decision — *Outcome:* `ARCHITECTURE.md` §5
- [x] Salesforce without Trailhead: alternatives identified — *Outcome:* contract tests + free Developer Edition org option (`ARCHITECTURE.md` §5.4, `IMPLEMENTATION_PLAN.md`)
- [x] Implementation sequence and testing strategy — *Outcome:* `IMPLEMENTATION_PLAN.md`

## 4. Repository setup
- [x] Clone repo, fetch, checkout `develop`, pull — *Outcome:* `develop` at `origin/develop`
- [x] Create `feature/scalable-domain-agnostic-crm-chatbot` from `develop` — *Outcome:* `git branch --show-current` shows the feature branch
- [ ] Extend `.gitignore` for Node/Next.js without removing existing rules
- [ ] Commit the baseline workflow copy to `n8n/workflows/v1-baseline.json`
- [ ] Monorepo layout (`apps/api`, `apps/web`, `db`, `templates`, `n8n`, `infra`, `scripts`)

## 5. Core framework (API)
- [ ] Config parsing with validation; fails fast on missing secrets — *Acceptance:* unit test
- [ ] Structured logging with secret redaction — *Acceptance:* unit test shows redacted fields
- [ ] Postgres pool + migration runner — *Acceptance:* migrations apply to empty Postgres 16
- [ ] Error model + validation helper (zod) — *Acceptance:* invalid bodies return 400 with field errors
- [ ] Health endpoint — *Acceptance:* `GET /health` returns db status

## 6. AI agent and conversational workflow
- [ ] Channel normaliser (WhatsApp text/button/list/media/status, web) — *Acceptance:* unit tests
- [ ] Inbound pipeline: tenant resolve, conversation upsert, dedupe, STOP, resume, human gate — *Acceptance:* integration tests
- [ ] Prompt builder: base rules + template + tenant knowledge + CRM context — *Acceptance:* unit tests per template
- [ ] Agent tool endpoints: `crm_get_context`, `crm_upsert_contact`, `crm_update_stage`, `crm_add_note`, `handoff_to_human` — *Acceptance:* integration tests
- [ ] Outbound logging + reply target resolution — *Acceptance:* integration test
- [ ] Insights endpoint (intent, lead score, sentiment) — *Acceptance:* integration test
- [ ] n8n `antiforge-inbound` workflow (WhatsApp + web triggers, agent, Postgres memory, tools, calendar, fallback) — *Acceptance:* imports into n8n
- [ ] n8n `antiforge-agent-send` workflow — *Acceptance:* imports into n8n
- [ ] Live agent conversation with Gemini — **BLOCKED:** needs Gemini API key

## 7. CRM abstraction and integrations
- [ ] Canonical model + adapter interface — *Acceptance:* documented and enforced by registry check
- [ ] CRM service: permissions, field map, stage map, unmapped attributes → note — *Acceptance:* unit tests
- [ ] Native (Postgres) adapter — *Acceptance:* integration tests against real Postgres
- [ ] Twenty adapter — *Acceptance:* contract tests with mocked HTTP
- [ ] Twenty adapter against a live Twenty instance — *Acceptance:* manual run recorded
- [ ] Salesforce adapter (client-credentials OAuth, SOQL, describe) — *Acceptance:* contract tests with mocked HTTP
- [ ] Salesforce live verification — **BLOCKED:** no Salesforce org (no Trailhead account); procedure in README
- [ ] Schema discovery endpoint — *Acceptance:* returns fields for native; tested for Twenty/Salesforce with mocks
- [ ] CRM webhook → canonical event → customer message — *Acceptance:* integration test
- [ ] Encrypted CRM credential storage — *Acceptance:* unit test; ciphertext in DB

## 8. Domain configuration
- [ ] Template schema (zod) — *Acceptance:* invalid template rejected with path
- [ ] Templates: real_estate (baseline Aurelia), clinic, salon, coaching, restaurant, custom — *Acceptance:* all validate
- [ ] Tenant knowledge + terminology overrides — *Acceptance:* prompt test shows overrides
- [ ] Seed: demo tenants incl. Aurelia — *Acceptance:* seed script runs idempotently

## 9. Data ingestion and normalisation
- [ ] Phone normalisation (E.164 digits, national + calling code) — *Acceptance:* unit tests
- [ ] Message dedupe by external id — *Acceptance:* integration test
- [ ] Non-text messages answered with a fallback instead of silence (fixes L6) — *Acceptance:* unit test

## 10. AWS integration and infrastructure
- [ ] `infra/docker-compose.yml` (Caddy, Postgres, n8n, API) + Caddyfile + `.env.example` — *Acceptance:* `docker compose config` valid; local stack healthy
- [ ] API Dockerfile — *Acceptance:* image builds and passes health check
- [ ] `amplify.yml` for `apps/web` — *Acceptance:* matches Amplify monorepo spec
- [ ] GitHub Actions CI (api tests with Postgres service, web build, JSON validation) — *Acceptance:* green run on GitHub
- [ ] GitHub Actions deploy (SSH to EC2) — *Acceptance:* file present; run needs EC2 secrets
- [ ] EC2 + Elastic IP + Twenty on AWS — **BLOCKED:** needs team AWS account access; steps in README

## 11. Security and access control
- [ ] API keys hashed at rest; bootstrap admin from env — *Acceptance:* unit test
- [ ] RBAC roles `platform_admin`, `tenant_admin`, `agent`, `service` — *Acceptance:* unit tests for allow/deny matrix
- [ ] Tenant isolation on every tenant-scoped route — *Acceptance:* integration test: tenant A key cannot read tenant B
- [ ] CRM webhook token check (constant time) — *Acceptance:* integration test
- [ ] Web app keeps the key server-side (httpOnly cookie + proxy) — *Acceptance:* code review + manual check

## 12. Testing and validation
- [ ] Unit test suite green
- [ ] Integration suite green against Postgres 16
- [ ] n8n workflow import verified
- [ ] Web build green
- [ ] Local end-to-end demo (web playground → API → CRM) without LLM — *Acceptance:* scripted run recorded in README

## 13. Documentation
- [x] `CODEBASE_ANALYSIS.md`, `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md`, this checklist
- [ ] `README.md`: setup, run locally, demo, deploy, live-credential test procedures
- [ ] `.env.example` files without secrets

## 14. MVP demonstration and final review
- [ ] Demo script updated for the implemented features
- [ ] Final report: implemented vs pending vs blocked
- [ ] Feature branch pushed (no merge)
