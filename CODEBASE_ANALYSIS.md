# Codebase Analysis: existing AntiForge workflow

Source analysed: `C:\Users\Akshit\Desktop\Hackathon\antiforge` (read-only reference; never modified).
A byte-for-byte copy is committed at [`n8n/workflows/v1-baseline.json`](n8n/workflows/v1-baseline.json) so the baseline is versioned in this repo.

## 1. What exists

| Path | Purpose |
|------|---------|
| `README.md` | Setup guide for a local n8n instance |
| `start-n8n.bat` | Starts n8n with `npx n8n` on Windows (`N8N_SECURE_COOKIE=false`, `GENERIC_TIMEZONE=Asia/Kolkata`) |
| `workflows/Whatsapp_Automations.json` | The entire application: one n8n workflow, 11 nodes |
| `scripts/` | Empty |
| `.gitignore` | Ignores `.env`, `.n8n/`, keys |

**Technology stack:** n8n (self-hosted via `npx`, SQLite, local), Google Gemini (`models/gemini-3.6-flash`) via the LangChain AI Agent node (typeVersion 3.1), WhatsApp Business Cloud API, Google Sheets, Google Calendar. No application code, no tests, no database, no deployment.

**Business domain:** "Aria", a sales assistant for one real-estate project (Aurelia Business Square, Noida). Project facts, pricing, visit hours and reply rules are written directly into the system prompt.

## 2. Execution sequence

```
WhatsApp Trigger (updates: messages)
  └─► Filter (messages[0].text.body not empty)
        ├─► Append or update row in sheet   (Phone, LastMsgAt, Nudged=no)  [onError: continue]
        └─► Code in JavaScript1             (pause gate: skip if phone paused; "resume" unpauses)
              └─► AI Agent  ◄── Google Gemini Chat Model1 (model)
                   │         ◄── Simple Memory (window 10, key = sender phone)
                   │         ◄── Tool: Append or update row in sheet in Google Sheets (Phone, Name, Budget, Notes via $fromAI)
                   │         ◄── Tool: Create an event in Google Calendar (start, end, summary via $fromAI)
                   └─► Code in JavaScript  (if output contains "[HANDOFF]": pause phone, strip tag)
                         └─► Send message (WhatsApp, phoneNumberId hard-coded, retry 2)
```

## 3. Component inventory

| Node | Role | Notes |
|------|------|-------|
| WhatsApp Trigger | Inbound webhook from Meta | Registers the app webhook on activation; one active trigger per Meta app |
| Filter | Drops non-text events | Also drops buttons, media and interactive replies silently |
| Append or update row in sheet | Inbound lead log | Sheet URL hard-coded; columns `Phone`, `LastMsgAt`, `Nudged` (a "nudge" follow-up feature was planned but no node uses it) |
| Code in JavaScript1 | Human-handoff gate | State in `$getWorkflowStaticData('global')` |
| AI Agent | Conversation | ~5 KB system prompt; domain facts and rules mixed together |
| Google Gemini Chat Model1 | LLM | Default options |
| Simple Memory | Chat history | `memoryBufferWindow`, 10 messages, key = phone |
| Sheets tool | Lead capture (CRM substitute) | Upsert by `Phone`; `Name`, `Budget`, `Notes` filled by the model |
| Calendar tool | Site-visit booking | Calendar `icandoit9311@gmail.com` hard-coded |
| Code in JavaScript | Handoff detection | Looks for literal `[HANDOFF]` |
| Send message | Outbound WhatsApp | `phoneNumberId` `1421453067714035` hard-coded |

**Prompts and LLM interaction:** a single system message containing live context (`$now` in Asia/Kolkata, sender phone), project facts, eight reply-style rules, lead-saving rules, a six-step booking procedure, handoff rules and an off-topic rule. The reply-style and booking rules are high quality and domain-independent; they are reused as the base rules of the new prompt builder.

**State management:** chat history in process memory (lost on restart, not shared between n8n workers); pause flags in workflow static data (only persisted for production executions, not shared across instances, not visible to staff).

**Configuration:** none externalised. Phone number ID, sheet ID, calendar ID and all business facts live inside node parameters. Credentials are referenced by n8n credential IDs (no secrets in the JSON).

**Error handling and logging:** `retryOnFail` on the agent (2 tries, 2 s) and Send node (2 tries); `continueRegularOutput` on the inbound sheet write. No fallback reply if the agent fails, no alerting, no structured logs beyond n8n's execution list.

**Security:** relies on n8n credential storage. No authentication for staff (there is no staff UI), no tenant concept, `N8N_SECURE_COOKIE=false`, local-only with an ngrok-style tunnel for webhooks.

## 4. Defects and limitations found

| # | Finding | Impact |
|---|---------|--------|
| L1 | The prompt's handoff instruction ends with a placeholder (`[HANDOFF: keep whatever exact wording or tag your Handoff Detect node looks for]`) and never tells the model to output the literal `[HANDOFF]`. The code node only pauses on `[HANDOFF]`. | **Handoff never pauses the bot** unless the model happens to emit the exact tag. |
| L2 | Single tenant: phone number ID, sheet, calendar and business facts hard-coded. | A second business needs a copy of the whole workflow. |
| L3 | Domain facts and generic behaviour rules mixed in one prompt string. | No reuse across domains. |
| L4 | `Simple Memory` is in-process. | History lost on restart; incorrect with queue-mode workers. |
| L5 | No deduplication of webhook deliveries. | Meta retries cause double replies. |
| L6 | Filter drops all non-text messages without a reply. | Customers sending a voice note or tapping a button get silence. |
| L7 | Google Sheets as CRM: no relations, no pipeline stages, no notes, no permission model. | Leads cannot be worked as a pipeline. |
| L8 | Calendar tool creates events with no availability check. | Double bookings. |
| L9 | Handoff state is invisible to staff and can only be cleared by the customer typing `resume`. | Staff cannot take over or hand back. |
| L10 | No opt-out (`STOP`) handling. | Consent and compliance gap. |
| L11 | No fallback reply or alert when the agent fails. | Silent failures. |
| L12 | Planned "nudge" follow-up (`Nudged` column) never implemented. | Dead column. |
| L13 | Runs on a laptop with `npx n8n` and SQLite. | Not deployable or scalable. |

## 5. Mapping to the approved proposal

Classification: **REUSE** (keep as is), **REFACTOR** (keep the idea, change the implementation), **NEW**, **REMOVE**.

| Existing component | Class | Target in the new architecture |
|--------------------|-------|-------------------------------|
| WhatsApp Trigger | REUSE | Kept as the WhatsApp entry point of `antiforge-inbound`; tenant chosen by `metadata.phone_number_id` |
| Filter | REFACTOR | Replaced by channel normalisation in the API (`channels/normalize.js`): handles text, buttons, lists, media placeholders, status events |
| Append or update row in sheet (inbound log) | REMOVE | Superseded by Postgres `conversations` + `messages` with unique `external_id` dedupe. Sheets has no relations or uniqueness guarantees. |
| Code in JavaScript1 (pause gate) | REFACTOR | Conversation `status` (`bot`/`human`/`opted_out`) in Postgres, controlled from the inbox and the `handoff_to_human` tool. The `resume` keyword is kept for compatibility. |
| AI Agent | REUSE | Same node type; system message now comes from the API's prompt builder |
| Gemini chat model | REUSE | Unchanged model and credential |
| System prompt | REFACTOR | Split into generic base rules (reused verbatim in spirit from the baseline), domain template (`templates/domains/*.json`) and tenant knowledge (`tenants.config`). The Aurelia facts become the seeded `real_estate` demo tenant. |
| Simple Memory | REFACTOR | Postgres Chat Memory, session key `tenant_id:customer_id` |
| Sheets tool (lead capture) | REFACTOR | CRM tools (`crm_upsert_contact`, `crm_update_stage`, `crm_add_note`) calling the API's CRM service, which writes to Twenty (or another adapter) |
| Calendar tool | REUSE + REFACTOR | Same node; calendar ID from the tenant; preceded by a new availability check |
| Code in JavaScript (handoff tag) | REFACTOR | Replaced by an explicit `handoff_to_human` tool (fixes L1); reply clean-up kept |
| Send message | REFACTOR | `phoneNumberId` comes from the tenant; replies for the web channel are logged instead |
| `start-n8n.bat` | REUSE (local dev) | Still valid for running n8n locally; the deployed stack uses Docker Compose |
| — | NEW | Tenant & template store (Postgres), Express API, CRM abstraction layer with Twenty / native / Salesforce adapters, auth + RBAC, credential encryption, inbox with takeover, web playground, CRM→customer webhook loop, insight extraction, Next.js web app on Amplify, EC2 compose stack, CI/CD |

## 6. What carries over unchanged in behaviour

- Reply style: answer first, one follow-up question, match language (English/Hindi/Hinglish), plain text, no fake urgency.
- Never ask for the phone number; never invent facts outside the provided knowledge.
- Booking procedure: resolve relative dates from "now", ask only for the missing piece, stay inside business hours, never in the past, confirm only after the tool succeeds, never double-book.
- Human handoff on request, price negotiation, complaints.

These are encoded in `apps/api/src/domain/prompt.js` as the base rules for every domain.
