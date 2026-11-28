# Implementation Plan

Follows the proposal's phase order (foundations → core engine → integration → polish → ship) with the deviations listed in `ARCHITECTURE.md` §7. Track progress in `DEVELOPMENT_CHECKLIST.md`.

## Principles

- **MVP first:** one end-to-end path (message → intent → CRM operation → grounded reply) before any polish.
- **Logic in tested code, orchestration in n8n:** everything that can be unit-tested lives in `apps/api`.
- **Provider-agnostic core:** routes and prompts never import a specific CRM adapter.
- **Small verified increments:** each milestone ends with tests passing and the checklist updated.

## Milestones

| # | Milestone | Depends on | Exit criteria | Proposal phase |
|---|-----------|-----------|---------------|----------------|
| M0 | Analysis + docs + branch | — | Four docs committed on `feature/scalable-domain-agnostic-crm-chatbot` | Phase 0 |
| M1 | Repo scaffold, baseline workflow, templates, DB migration | M0 | Migration applies to an empty Postgres 16; templates validate | Phase 1 (1.4) |
| M2 | API core: config, logging, auth/RBAC, tenants | M1 | Unit tests for auth, RBAC and tenant isolation pass | Phase 2 (2.7) |
| M3 | Domain layer: template schema, prompt builder, normaliser | M1 | Unit tests for every template and both channels pass | Phase 2 (2.1, 2.3, 2.9) |
| M4 | CRM abstraction: service + native + Twenty + Salesforce adapters | M2 | Service tests (permissions, mapping) and adapter contract tests pass; native adapter verified against real Postgres | Phase 2 (2.5) |
| M5 | Agent endpoints: inbound, tools, outbound, insights | M3, M4 | Integration test drives a full conversation through HTTP against real Postgres | Phase 2 (2.2, 2.4–2.6) |
| M6 | Inbox, takeover, staff reply, web chat, CRM webhook loop, stats | M5 | Integration tests for takeover and CRM-event message pass | Phase 3 |
| M7 | n8n workflows | M5 | Workflows import into n8n without errors; inbound flow executes up to the agent | Phase 2/3 |
| M8 | Infra: compose stack, Caddy, env template | M5 | `docker compose up` on a clean machine gives a healthy API + n8n + Postgres | Phase 1 (1.1–1.3) |
| M9 | Web app | M6 | `next build` passes; pages work against the local API | Phase 1.6, 2.8, 3.2, 4.1 |
| M10 | CI/CD + Amplify config | M8, M9 | CI workflow green on the branch | Phase 3.5 |
| M11 | QA pass, docs, demo script | all | Checklist reflects reality; README run instructions verified | Phase 4–5 |

## Dependency graph

```
M0 → M1 → M2 → M4 → M5 → M6 → M9 → M10 → M11
          M3 ───────↗    ↘ M7
                          ↘ M8
```

## Priorities if time runs short

Cut in this order (mirrors the proposal's risk table): insights extraction → Salesforce adapter → CI/CD → web polish. Never cut: tenant routing, CRM abstraction with Twenty, handoff, CRM → customer loop.

## Testing strategy

| Level | Tooling | Scope |
|-------|---------|-------|
| Unit | `node --test` (built in, no extra dependency) | Normaliser, prompt builder, template validation, RBAC, secret box, CRM service mapping/permissions, adapters with mocked `fetch` |
| Contract | `node --test` + recorded payload shapes | Twenty and Salesforce request/response mapping |
| Integration | `node --test` against a real Postgres container (verified on 16 and 17) (`TEST_DATABASE_URL`) | Migrations, inbound pipeline, tool endpoints, takeover, webhooks, tenant isolation, native CRM |
| Workflow | n8n CLI `import:workflow` in the `n8nio/n8n` container | Workflow JSON validity |
| Web | `next build` + lint | Type and build errors |
| Manual / live | Documented procedures in `README.md` | WhatsApp, Gemini, Twenty and Salesforce with real credentials |

Integration tests skip (with a visible message) when `TEST_DATABASE_URL` is not set, so `npm test` works on any machine.

## Git workflow

- Branch: `feature/scalable-domain-agnostic-crm-chatbot`, created from `develop`.
- Conventional commits, one logical change per commit.
- No commits to `main` or `develop`; no force-push; no merge. A PR into `develop` is opened by the team after review.
- Tags from the proposal (`v0.5.0`, `v0.8.0`, `v1.0.0`) are created on `develop` after merge, not on the feature branch.

## Credentials needed for live verification

| Credential | Needed for | Without it |
|------------|-----------|------------|
| Gemini API key | Agent replies in n8n | Agent fails; fallback reply + handoff path is exercised instead |
| WhatsApp Cloud API token + phone number ID | Real WhatsApp | Use the web playground channel |
| Twenty API key | Twenty adapter live run | Use `native` provider; Twenty adapter covered by contract tests |
| Salesforce Developer Edition org (free, does not require Trailhead) | Salesforce live run | Contract tests only |
| AWS account | Deploy | Run locally with Docker Compose |
