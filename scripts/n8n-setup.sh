#!/usr/bin/env bash
# Imports AntiForge credentials and workflows into the n8n container of infra/docker-compose.yml, then publishes them.
#
# Usage (from the repo root, stack running):
#   ANTIFORGE_SERVICE_KEY=afk_... GEMINI_API_KEY=... bash scripts/n8n-setup.sh
#
# Environment:
#   ANTIFORGE_SERVICE_KEY   required  service key from: docker compose exec api node src/scripts/create-key.js service n8n
#   GEMINI_API_KEY          optional  without it the agent fails and the fallback + handoff path runs
#   WHATSAPP_ACCESS_TOKEN, WHATSAPP_BUSINESS_ACCOUNT_ID       optional  WhatsApp send (permanent System User token)
#   WHATSAPP_APP_ID, WHATSAPP_APP_SECRET                      optional  WhatsApp Trigger (Meta app id / secret)
#   WEB_ONLY=1              publish the web-chat-only inbound workflow (no Meta credentials needed)
#
# Google Calendar needs an OAuth sign-in: open n8n → Credentials → "Google Calendar account" → Connect.
# Re-running is safe: credentials and workflows are overwritten by id.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${ANTIFORGE_SERVICE_KEY:?Set ANTIFORGE_SERVICE_KEY (see the header of this script)}"
ENV_FILE=infra/.env
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (copy infra/.env.example)"; exit 1; }
get() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | sed 's/[[:space:]]*#.*$//'; }
COMPOSE=(docker compose -f infra/docker-compose.yml --env-file "$ENV_FILE")

export HOOK_SECRET="$(get N8N_HOOK_SECRET)" PG_DB="$(get POSTGRES_DB)" PG_USER="$(get POSTGRES_USER)" PG_PASSWORD="$(get POSTGRES_PASSWORD)"
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
node - "$TMP" <<'NODE'
const fs = require('fs');
const e = process.env;
const env = (k, d = 'not-configured') => (e[k] && e[k].trim()) || d;
const creds = [
  { id: 'antiforgeApiKey', name: 'AntiForge API key', type: 'httpHeaderAuth', data: { name: 'x-api-key', value: e.ANTIFORGE_SERVICE_KEY } },
  { id: 'antiforgeHookSecret', name: 'AntiForge hook secret', type: 'httpHeaderAuth', data: { name: 'x-hook-secret', value: e.HOOK_SECRET } },
  { id: 'antiforgePostgres', name: 'AntiForge Postgres', type: 'postgres', data: { host: 'postgres', port: 5432, database: e.PG_DB, user: e.PG_USER, password: e.PG_PASSWORD, ssl: 'disable' } },
  { id: 'antiforgeGemini', name: 'Google Gemini(PaLM) Api account', type: 'googlePalmApi', data: { host: 'https://generativelanguage.googleapis.com', apiKey: env('GEMINI_API_KEY') } },
  { id: 'antiforgeWhatsApp', name: 'WhatsApp account', type: 'whatsAppApi', data: { accessToken: env('WHATSAPP_ACCESS_TOKEN'), businessAccountId: env('WHATSAPP_BUSINESS_ACCOUNT_ID', '0') } },
  { id: 'antiforgeWhatsAppTrigger', name: 'WhatsApp OAuth account', type: 'whatsAppTriggerApi', data: { clientId: env('WHATSAPP_APP_ID'), clientSecret: env('WHATSAPP_APP_SECRET') } },
  { id: 'antiforgeCalendar', name: 'Google Calendar account', type: 'googleCalendarOAuth2Api', data: { clientId: env('GOOGLE_OAUTH_CLIENT_ID'), clientSecret: env('GOOGLE_OAUTH_CLIENT_SECRET') } },
];
fs.writeFileSync(process.argv[2], JSON.stringify(creds));
NODE

"${COMPOSE[@]}" cp "$TMP" n8n:/tmp/antiforge-creds.json
"${COMPOSE[@]}" cp n8n/workflows/. n8n:/tmp/antiforge-workflows/
INBOUND=AfInboundAll0001
INBOUND_FILE=antiforge-inbound.json
if [ "${WEB_ONLY:-0}" = "1" ]; then INBOUND=AfInboundWeb0001; INBOUND_FILE=antiforge-inbound-web-only.json; fi

# The copied credential file holds secrets and is owned by root: always delete it as root, even if the import fails.
cleanup_container() { "${COMPOSE[@]}" exec -T -u root n8n sh -c 'rm -f /tmp/antiforge-creds.json' || true; }
trap 'rm -f "$TMP"; cleanup_container' EXIT

"${COMPOSE[@]}" exec -T -e INBOUND="$INBOUND" -e INBOUND_FILE="$INBOUND_FILE" n8n sh -c '
  set -e
  n8n import:credentials --input=/tmp/antiforge-creds.json
  for f in "$INBOUND_FILE" antiforge-agent-send.json; do n8n import:workflow --input="/tmp/antiforge-workflows/$f"; done
  n8n publish:workflow --id="$INBOUND"
  n8n publish:workflow --id=AfAgentSend00001
'
cleanup_container   # before the restart below, while the container is up
"${COMPOSE[@]}" restart n8n >/dev/null
echo "n8n is set up: $INBOUND and AfAgentSend00001 are published. Open http://localhost:5678 to review."
