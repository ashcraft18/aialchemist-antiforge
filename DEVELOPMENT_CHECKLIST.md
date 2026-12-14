# Development Checklist

`[x]` = implemented **and** verified (the evidence is noted). `[ ]` = pending or not yet verified. **BLOCKED** items name the missing dependency.
Last updated: 2026-11-28, branch `feature/scalable-domain-agnostic-crm-chatbot`.

## 1. Proposal review
- [x] Read the approved proposal end to end. *Evidence:* summary in `ARCHITECTURE.md` §1
- [x] Extract components, flows, AWS services, security model and roadmap. *Evidence:* `ARCHITECTURE.md` §1–3, §8–9
- [x] Record every deviation explicitly. *Evidence:* `ARCHITECTURE.md` §7 (D1–D10)

## 2. Existing codebase analysis
- [x] Inventory every file and node of `antiforge/` without modifying it. *Evidence:* `CODEBASE_ANALYSIS.md` §1–3; the original folder is untouched and the baseline copy is byte-identical (`cmp`)
- [x] Trace execution order, state, prompts, config, error handling and security. *Evidence:* `CODEBASE_ANALYSIS.md` §2–3
- [x] List defects and limitations. *Evidence:* L1–L13, including the handoff defect L1
- [x] REUSE / REFACTOR / NEW / REMOVE mapping. *Evidence:* `CODEBASE_ANALYSIS.md` §5

## 3. Architecture gap analysis
- [x] Target architecture, component responsibilities and flows. *Evidence:* `ARCHITECTURE.md`
- [x] CRM adapter strategy and build-vs-integrate decision. *Evidence:* `ARCHITECTURE.md` §5
- [x] Salesforce without Trailhead: evaluated. A contract-tested adapter was built, then removed at the team's request; the MVP is Twenty-only (`ARCHITECTURE.md` D7)
- [x] Implementation sequence and testing strategy. *Evidence:* `IMPLEMENTATION_PLAN.md`

## 4. Repository setup
- [x] Clone, fetch, checkout `develop`, pull. *Evidence:* `develop` matched `origin/develop` (initial commit only)
- [x] Create `feature/scalable-domain-agnostic-crm-chatbot` from `develop`; all commits on it. *Evidence:* `git log`
- [x] Extend `.gitignore` for Node/Next.js without removing existing rules; add `.gitattributes`. *Evidence:* `infra/.env` confirmed ignored
- [x] Baseline workflow committed as `n8n/workflows/v1-baseline.json`
- [x] Monorepo layout (`apps/api`, `apps/web`, `db`, `templates`, `n8n`, `infra`, `scripts`)

## 5. Core framework (API)
- [x] Config validation that lists every problem at once. *Evidence:* unit test `config`
- [x] Structured logging with secret redaction, webhook tokens masked. *Evidence:* unit test `logger`; a bug where the token could reach logs was found in the e2e run and fixed (commit `b6e584c`)
- [x] Postgres pool + migration runner with advisory lock. *Evidence:* migrations apply on Postgres 16 and 17
- [x] Error model + zod validation with field-level details. *Evidence:* integration test "returns field-level validation errors"
- [x] Health endpoint. *Evidence:* integration test + container healthcheck

## 6. AI agent and conversational workflow
- [x] Channel normaliser (WhatsApp text/button/list/media/status, raw Meta envelope, web). *Evidence:* 8 unit tests
- [x] Inbound pipeline: tenant routing, conversation upsert, dedupe, STOP/START, `resume`, human gate. *Evidence:* integration tests
- [x] Prompt builder: base rules + template + tenant knowledge + CRM context + booking on/off. *Evidence:* 6 unit tests
- [x] Agent tools `crm_get_context`, `crm_upsert_contact`, `crm_update_stage`, `crm_add_note`, `handoff_to_human`. *Evidence:* integration tests (built-in CRM) and live run against Twenty
- [x] Outbound logging, reply clean-up, reply target. *Evidence:* integration test
- [x] Insights endpoint (intent, lead score, sentiment). *Evidence:* integration test
- [x] n8n `AntiForge - Inbound` and web-only variant (agent, Postgres memory, 7 tools, fallback, insights). *Evidence:* imported and published in n8n 2.49.8; web message ran through every node; memory table created; agent error path → handoff → fallback verified
- [x] n8n `AntiForge - Agent send`. *Evidence:* imported and published; API → n8n webhook verified with header auth
- [x] Setup script for credentials + workflows. *Evidence:* ran against the Compose stack; leftover-secret bugs found and fixed
- [x] Live agent conversation with Gemini. *Evidence:* AWS deployment, `gemini-3.5-flash-lite`: grounded price answers, CRM contact + deal, intent and lead score (2026-11-29)
- [x] WhatsApp live send/receive. *Evidence:* message from a real phone to the Meta test number answered by the salon agent (2026-11-29). Needed: correct phone number ID, app credentials in n8n, republish, and `POST /{waba-id}/subscribed_apps`
- [x] Google Calendar availability/booking tools live. *Evidence:* "haircut this Sunday at 5 pm" created a calendar event, stage → booked, no double booking on follow-up (2026-11-29)

## 7. CRM abstraction and integrations
- [x] Canonical model + adapter interface enforced by the registry. *Evidence:* registry unit test checks all methods for every provider
- [x] CRM service: permissions, field map, stage map, unmapped attributes → note, partial-failure safety. *Evidence:* 9 unit tests
- [x] Built-in (native) adapter. *Evidence:* integration tests against Postgres
- [x] Twenty adapter: contract tests. *Evidence:* 11 contract tests
- [x] Twenty adapter against a live Twenty instance. *Evidence:* `npm run crm:live-check` all 10 steps pass; two incompatibilities found (metadata shape, `targetPersonId`) and fixed
- [x] Twenty webhook → canonical event → customer message, live. *Evidence:* deal moved in Twenty → "your appointment … is confirmed" logged, audit `qualified → booked`
- [x] Schema discovery endpoint. *Evidence:* built-in tested; Twenty live (person 27 fields, opportunity 22, note 13)
- [x] Encrypted CRM credential storage, secrets never returned. *Evidence:* integration test checks the ciphertext and API responses

## 8. Domain configuration
- [x] Template schema with readable errors. *Evidence:* unit test
- [x] Templates: real_estate (baseline Aurelia), clinic, salon, coaching, restaurant, custom. *Evidence:* all six validate on startup
- [x] Tenant knowledge, assistant name and terminology overrides. *Evidence:* unit tests
- [x] Idempotent seed with the Aurelia baseline facts and two more demo businesses. *Evidence:* ran in the Compose stack

## 9. Data ingestion and normalisation
- [x] Phone normalisation. *Evidence:* unit tests
- [x] Dedupe by external id. *Evidence:* integration test
- [x] Non-text messages described instead of dropped (fixes L6). *Evidence:* unit test

## 10. AWS integration and infrastructure
- [x] Compose stack (Postgres 17, n8n, API, Caddy edge profile), Caddyfile, `.env.example`. *Evidence:* `docker compose up` healthy locally; `config` valid with the example env
- [x] API Dockerfile. *Evidence:* image builds; container healthy; seed runs inside
- [x] `amplify.yml`. *Evidence:* valid YAML; matches the proposal's spec. Not deployed (see below)
- [x] GitHub Actions CI and deploy workflows. *Evidence:* valid YAML; every CI step run locally. First run on GitHub happens on push
- [x] CI green on GitHub. *Evidence:* run 46167508073, all 4 jobs passed
- [x] Deploy to EC2 (account `hackathon`, `ap-south-1`, m7i-flex.large, Elastic IP 3.111.253.28, HTTPS on sslip.io). Web app served from EC2 at `app.`; Amplify not used
- [ ] Amplify support for Next.js 16 confirmed. Pending an Amplify build (fallback documented in `ARCHITECTURE.md` §10)

## 11. Security and access control
- [x] API keys hashed at rest; bootstrap admin from env. *Evidence:* integration test
- [x] RBAC roles and allow/deny matrix. *Evidence:* unit + integration tests
- [x] Tenant isolation on every tenant-scoped route. *Evidence:* integration tests (tenants, conversations, takeover)
- [x] CRM webhook token check (constant time). *Evidence:* integration test (wrong token → 404)
- [x] Web app keeps the key server-side; agent/webhook routes blocked in the proxy. *Evidence:* live HTTP checks (401 without session, httpOnly cookie, 404 for `/api/af/agent/*`)
- [x] Audit log written before responding. *Evidence:* race found by tests and fixed (commit `f9b1d85`)
- [ ] Twenty signed webhook verification instead of a path token. Planned (see `ARCHITECTURE.md` §10)

## 12. Testing and validation
- [x] API unit suite: 51 tests green (after removing the 9 Salesforce contract tests)
- [x] API integration suite: 31 tests green on Postgres 16 and 17 (82 total after the Salesforce removal)
- [x] Malformed tenant ids answer 404 instead of 500; web visitors' phone numbers shared after the contact exists are saved to the CRM. *Evidence:* 52 unit + 33 integration tests green (85 total) on Postgres 17
- [x] Multi-language customer messages (en, hi, hinglish, mr, ta, te, bn, gu, kn): language detection and storage, localized opt-out/opt-in/fallback and stage messages, STOP/START in each language. *Evidence:* 62 unit + 38 integration tests green (100 total) on Postgres 17. Translations pending native-speaker review; deployed n8n needs the regenerated workflows re-imported
- [x] AI pack: AI business setup (description → template + config overrides for persona, goals, handoff triggers, booking), staff co-pilot brief with a reply in the customer's language, staff→customer translation, hot-lead and unhappy-customer alerts (auto handoff, localized), impact stats on Insights. *Evidence:* 67 unit + 47 integration tests green (114 total) on Postgres 17 with a mocked Gemini; web `eslint` and `next build` green. Not yet tried against live Gemini
- [x] n8n workflow import and execution verified (n8n 2.49.8)
- [x] Web `next build` and `eslint` green; pages and proxy verified over HTTP
- [x] Local end-to-end without an LLM: web app → API → n8n → API (fallback path), and live Twenty CRM loop
- [ ] Visual check of the web UI in a browser. Not done here (no browser available); pages render server-side with HTTP 200

## 13. Documentation
- [x] `CODEBASE_ANALYSIS.md`, `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md`, this checklist
- [x] `README.md`: run locally, tests, demo, live integrations, AWS deploy, security
- [x] `.env.example` without secrets

## 14. MVP demonstration and final review
- [x] Demo script updated for the implemented features (README "Demo")
- [x] Final report: implemented vs pending vs blocked
- [x] Feature branch pushed to origin (not merged)
