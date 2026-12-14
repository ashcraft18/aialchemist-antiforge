# AI Alchemist – AntiForge

A multi-tenant, domain-agnostic AI front desk. Any business picks a domain template (real estate, clinic, salon, coaching, restaurant, custom), connects WhatsApp and a CRM, and an AI agent answers customers, captures leads, books appointments and keeps the CRM pipeline up to date. When a deal moves in the CRM, the customer gets a message. Staff can take over any conversation.

It grew out of the original single-business n8n bot ("Aria" for one real-estate project). That workflow is kept unchanged in [`n8n/workflows/v1-baseline.json`](n8n/workflows/v1-baseline.json).

| Document | What it covers |
|----------|----------------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Target architecture, CRM abstraction, domain configuration, security, and every deviation from the approved proposal |
| [CODEBASE_ANALYSIS.md](CODEBASE_ANALYSIS.md) | Analysis of the original workflow and the REUSE / REFACTOR / NEW / REMOVE mapping |
| [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) | Milestones, dependencies and testing strategy |
| [DEVELOPMENT_CHECKLIST.md](DEVELOPMENT_CHECKLIST.md) | What is done and verified, what is pending, what is blocked |

## How it works

```
WhatsApp ─► n8n ──► AntiForge API: who is the business? duplicate? opted out? human mode? CRM context? → system prompt
Browser ─► Web app ─► API ─► n8n         │
                                          ▼
                           n8n AI Agent (Gemini + Postgres memory)
                             tools ─► API ─► CRM adapter (Twenty · built-in)
                             tools ─► Google Calendar
                                          ▼
                           API logs the reply ─► n8n sends it on WhatsApp
CRM webhook (deal stage changed) ─► API ─► n8n ─► WhatsApp message to the customer
```

n8n only orchestrates (triggers, agent, memory, calendar, WhatsApp). Tenancy, business rules, prompts and all CRM access live in the API, where they are unit-tested.

## Languages

The AI agent replies in whatever language the customer writes. Around it, AntiForge supports English, Hindi, Hinglish, Marathi, Tamil, Telugu, Bengali, Gujarati and Kannada:

- **Detection.** Each customer's language is worked out from their messages (the script they write in, plus common Hindi words in English letters) and stored on the conversation. The AI insights step corrects it when the customer switches. Short replies such as "ok" or "12" keep the known language.
- **Automatic messages** (opt-out, welcome back, the fallback when the AI fails) and **CRM stage messages** ("your appointment is confirmed") are sent in the customer's language. Anything not translated falls back to English.
- **Keywords.** STOP and START work in every supported language (e.g. "बंद करो", "நிறுத்து", "shuru").
- Staff see each customer's language in the inbox.

Translations live in `apps/api/src/domain/i18n.js` and in each template's `stage_messages` (`{ "en": "...", "hi": "...", ... }`; a plain string still works and means English only). They were written for the MVP: have a native speaker review them before production.

## AI features for the business

Besides the customer-facing agent (in n8n), the API calls Gemini directly for four features. They need `GEMINI_API_KEY` in `infra/.env` (the same key n8n uses is fine). Without it these return 503 and everything else works.

- **AI business setup.** On *Onboard a business*, the owner describes the business in a few sentences, in any language. AI picks the domain template and writes the assistant's name, persona, goals, services, hours, FAQs, extra details to collect, business rules, when to hand over, and booking length. The owner reviews every step before creating the business. A business that fits no template well still gets a tailored assistant (`POST /v1/ai/business-draft`).
- **Staff co-pilot.** In the inbox, *✨ AI brief* reads the chat and gives a summary, what the customer wants, the details they shared, their mood, a next step, and a suggested reply **in the customer's language**. *Use this reply* puts it in the reply box. Nothing is sent without the staff member (`POST /v1/conversations/:id/assist`).
- **Write in yours, send in theirs.** When the customer writes in another language, the reply box has a *→ Tamil* (etc.) button: staff type in English or Hindi and send the translation (`POST /v1/conversations/:id/translate`).
- **Smart alerts** (no extra AI call: they use the insights step). When a lead's score crosses 80, the owner gets a WhatsApp "hot lead" alert once. When a customer is negative two turns in a row, the bot hands the chat to a person, tells the customer in their language, and alerts the owner.
- **Impact dashboard.** *Insights* opens with what the assistant did: replies by AI, questions answered after hours (20:00–09:00 in the business's time zone), median reply time, staff time saved (2 min per AI reply, shown on screen), estimated value of bookings (bookings × average listed service price) and conversations per language.

## Repository layout

```
apps/api            Express 5 API (Node 22): tenants, auth/RBAC, inbound pipeline, prompt builder, CRM layer
apps/web            Next.js 16 dashboard: onboarding, inbox, playground, CRM settings, insights
templates/domains   Domain templates (JSON, validated on startup)
db/migrations       SQL migrations (applied automatically by the API)
n8n/                Workflow generator + generated workflows (+ the original baseline)
infra/              Docker Compose stack (Postgres 17, n8n, API, Caddy) and env template
scripts/            n8n setup script
.github/workflows   CI and EC2 deploy
amplify.yml         AWS Amplify build spec for apps/web
```

## Run it locally

Requirements: Docker Desktop, Node.js 22.

```bash
# 1. Backend stack
cp infra/.env.example infra/.env
#    Fill in the secrets (each line in the file says how to generate it), e.g.:
#    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
docker compose -f infra/docker-compose.yml --env-file infra/.env up -d --build

# 2. Demo businesses (prints a one-time admin key per business)
docker compose -f infra/docker-compose.yml --env-file infra/.env exec api node src/scripts/seed.js

# 3. n8n: a service key for n8n, then import credentials + workflows
KEY=$(docker compose -f infra/docker-compose.yml --env-file infra/.env exec -T api node src/scripts/create-key.js service "n8n orchestrator" | tail -1)
ANTIFORGE_SERVICE_KEY="$KEY" GEMINI_API_KEY="<your key>" WEB_ONLY=1 bash scripts/n8n-setup.sh
#    WEB_ONLY=1 runs without Meta credentials (web chat only). See "WhatsApp" below for the full workflow.
#    Open http://localhost:5678 once to create the n8n owner account.

# 4. Web app
cd apps/web && npm install && API_URL=http://localhost:4000 npm run dev
#    http://localhost:3000 → sign in with BOOTSTRAP_ADMIN_KEY from infra/.env (platform admin)
#    or with a business admin key printed in step 2.
```

Without a Gemini key everything runs, but the agent cannot answer: you will see the fallback reply ("Sorry, I'm having trouble replying right now…") and the conversation switches to human mode. That is the designed failure path.

## Tests

```bash
cd apps/api
npm run test:unit                                   # 67 unit + contract tests, no database needed
docker run -d --name af-test-pg -p 5434:5432 -e POSTGRES_USER=antiforge -e POSTGRES_PASSWORD=antiforge -e POSTGRES_DB=antiforge_test postgres:17
TEST_DATABASE_URL=postgres://antiforge:antiforge@localhost:5434/antiforge_test npm test   # all 114 tests
npm run lint

cd ../web && npm run lint && API_URL=http://localhost:4000 npm run build
node n8n/build-workflows.mjs && git diff --exit-code n8n/workflows   # workflows are up to date
```

The integration tests reset the `public` schema of the database they are given. Never point `TEST_DATABASE_URL` at real data.

## Demo (3 minutes)

1. **Onboard live, with AI.** Web app → *Onboard a business* → type a few sentences about a business ("Smile Dental in Koramangala, cleaning ₹800, open Mon–Sat 10–7…") → *Set up with AI* → every step is filled in → *Create business*. Copy the admin key it shows.
2. **Chat.** *Playground* tab (or WhatsApp, if connected): "Hi, how much is a hair spa? I'm Priya." The agent answers from the business's own price list.
3. **CRM.** *Inbox* → the conversation shows the contact and deal the agent created. On the *CRM* tab switch to Twenty to show the same data landing in a real CRM.
4. **Same engine, another domain.** Open **Sunrise Family Clinic** → Playground: "my father has chest pain" → emergency guidance + handoff; the Inbox shows *Needs a person*; reply as staff.
5. **CRM talks back.** In Twenty, move the deal to *Meeting* → the customer gets "your appointment is confirmed" on WhatsApp.
6. **Co-pilot.** Write to the bot in Tamil or Hindi, then in the *Inbox* click *✨ AI brief*: summary, mood and a reply in the customer's language → *Take over and use this reply*.
7. **Insights.** "What AntiForge did for you": after-hours answers, reply time, time saved, booking value, languages. Then pipeline, intents and hot leads.

## Live integrations

### Gemini
Pass `GEMINI_API_KEY` to `scripts/n8n-setup.sh` (or edit the "Google Gemini(PaLM) Api account" credential in n8n). Use a key with billing enabled so free-tier rate limits cannot hit during a demo. The model is set in `n8n/build-workflows.mjs`: `models/gemini-3.5-flash-lite`. The original workflow used `gemini-3.6-flash`, which returned 503 "high demand" errors on the free tier; Flash Lite answered in about 3 seconds. Free-tier quota is per Google Cloud project, so use a key from a fresh project (or enable billing) if you hit "requests per day limit exceeded".

The API's own AI features (setup, co-pilot, translation) read `GEMINI_API_KEY` and `GEMINI_MODEL` (default `gemini-3.5-flash-lite`) from `infra/.env`. `GET /health` shows `"ai": "configured"` when the key is set.

### WhatsApp (Meta Cloud API)
1. In Meta Business Settings create a **System User** with access to the app and the WhatsApp account and generate a permanent token (the temporary token expires after 24 hours).
2. Run the setup script without `WEB_ONLY`, passing `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_ID` and `WHATSAPP_APP_SECRET`.
3. n8n must be reachable on public HTTPS for Meta's webhook (on EC2 that is `https://n8n.<DOMAIN>`). Publishing *AntiForge - Inbound* registers the webhook with Meta. Only one trigger per Meta app is active: unpublish the old workflow wherever it runs.
4. Put the **phone number ID** on the business (onboarding step 4). The test number can message only five verified recipients.

### Google Calendar
In n8n open the "Google Calendar account" credential and connect your Google account. Add `https://n8n.<DOMAIN>/rest/oauth2-credential/callback` as an authorised redirect URI in Google Cloud. Then set each business's calendar ID; booking is enabled only for businesses with a calendar.

### Twenty CRM
Run Twenty next to the stack with its official compose file:

```bash
mkdir ~/twenty && cd ~/twenty
curl -o docker-compose.yml https://raw.githubusercontent.com/twentyhq/twenty/main/packages/twenty-docker/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/twentyhq/twenty/main/packages/twenty-docker/.env.example
# edit .env: SERVER_URL=https://crm.<DOMAIN> (or http://localhost:3000),
#            APP_SECRET=<random>, ENCRYPTION_KEY=<random>, PG_DATABASE_PASSWORD=<random>
docker compose up -d
```

Then in Twenty: create the workspace → Settings → APIs & Webhooks → create an API key (current Twenty asks for a role; *Admin* works). In the AntiForge web app → business → *CRM* → **Twenty CRM**, enter the URL and key → *Test and save*. Optional:
- **Custom fields:** Settings → Data model → People → add fields (e.g. `budget`), then map them on the *CRM* tab (*Discover fields* suggests names). Unmapped details are saved as notes.
- **Lost stage:** add a `LOST` option to Opportunity → Stage, or map *lost* to another stage.
- **Stage-change messages:** add a webhook in Twenty (operation `opportunity.updated`) pointing at the *Webhook URL* shown on the *CRM* tab. Set `PUBLIC_API_URL=https://api.<DOMAIN>` so that URL is public: Twenty refuses to call private IP addresses (SSRF protection). For a local test only, set `OUTBOUND_HTTP_ALLOWED_INTERNAL_HOSTS=api` on Twenty's `server` and `worker`, attach them to the `antiforge_default` network, and use `http://api:4000/...` as the target.

Check any Twenty instance end to end with the adapter's live check. It creates one test contact, deal and note:

```bash
cd apps/api && CRM_PROVIDER=twenty TWENTY_URL=http://localhost:3000 TWENTY_API_KEY=<key> npm run crm:live-check
```

Verified on 2026-11-28 against the `twentycrm/twenty:latest` image: all live-check steps, field discovery, and the webhook → stage → customer message loop.

### Adding another CRM
Write `apps/api/src/crm/adapters/<name>.js` implementing the adapter interface in [ARCHITECTURE.md §5.2](ARCHITECTURE.md), register it in `apps/api/src/crm/registry.js`, and add contract tests like `test/unit/twenty-adapter.test.js`. Nothing else changes. Salesforce, HubSpot or Zoho would each be one adapter.

## Deploy to AWS

Follows the approved proposal: one EC2 host for the backend, Amplify for the web app.

1. **EC2** (`ap-south-1`): Ubuntu 24.04, t3.large (or **m7i-flex.large** on an AWS free-plan account, which only allows free-tier types; same 2 vCPU / 8 GB), 40 GB gp3. Security group: 22 from your IP, 80 and 443 from anywhere. Allocate and attach an **Elastic IP**. Your domain is the IP with dashes on sslip.io, e.g. `13-233-10-20.sslip.io`.
2. On the instance:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker ubuntu && newgrp docker
   sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   git clone https://github.com/ashcraft18/aialchemist-antiforge.git ~/aialchemist-antiforge
   cd ~/aialchemist-antiforge && cp infra/.env.example infra/.env   # fill in; set DOMAIN, PUBLIC_API_URL=https://api.<DOMAIN>,
                                                                   # N8N_HOST/N8N_PROTOCOL/N8N_WEBHOOK_URL/N8N_SECURE_COOKIE for HTTPS
   docker compose -f infra/docker-compose.yml --env-file infra/.env --profile edge up -d --build
   ```
   Caddy obtains certificates for `app.` (web app), `api.`, `n8n.` and `crm.` automatically. Run `docker compose exec` commands with `</dev/null` when piping a script over SSH, or they swallow the rest of it. Then run Twenty (above, with `SERVER_URL=https://crm.<DOMAIN>`), the seed, and `scripts/n8n-setup.sh` (needs `sudo apt-get install -y nodejs`). **Immediately** open `https://n8n.<DOMAIN>` and `https://crm.<DOMAIN>` and create the owner accounts: until you do, anyone who finds the URL can claim them.
3. **Amplify (optional):** the `edge` profile already serves the web app at `https://app.<DOMAIN>`. To use Amplify instead: Create app → GitHub → this repo and branch → monorepo, app root `apps/web` (uses [`amplify.yml`](amplify.yml)) → environment variable `API_URL=https://api.<DOMAIN>` → deploy.
4. **GitHub Actions:** add repository secrets `EC2_HOST` and `EC2_SSH_KEY` to enable [`deploy.yml`](.github/workflows/deploy.yml) on pushes to `main`. CI ([`ci.yml`](.github/workflows/ci.yml)) runs on every push and pull request.

Production path (load, scale, managed services) is in [ARCHITECTURE.md §9](ARCHITECTURE.md).

## Security notes

- API keys are random 32-byte tokens stored as SHA-256 hashes. Roles: `platform_admin`, `tenant_admin`, `agent`, `service` (n8n only). A key bound to one business cannot see another business; other tenants answer "not found".
- CRM credentials are encrypted with AES-256-GCM (`CREDENTIALS_KEY`) and never returned by the API.
- Each CRM connection has a permission matrix (read / create / update per entity). Delete is never exposed to the agent.
- The web app keeps the user's key in an httpOnly cookie; the browser talks only to the Next.js proxy, which blocks agent and webhook routes.
- Logs redact keys, tokens and passwords; webhook URLs are logged without their token.
- `infra/.env` and any `.env*` are git-ignored. `scripts/n8n-setup.sh` deletes the copied credentials file from the container.

## Team git workflow

Develop on feature branches from `develop`, open pull requests into `develop`, never push to `main` or `develop` directly. CI must pass before merging.
