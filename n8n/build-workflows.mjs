// Generates the n8n workflows in n8n/workflows/ from code, so they stay reviewable and consistent.
// Run: node n8n/build-workflows.mjs   (then import the JSON files into n8n)
//
// n8n is the orchestrator only: triggers, the AI Agent with Gemini, chat memory, calendar tools and WhatsApp send.
// Every business rule and every CRM call lives in the AntiForge API (ARCHITECTURE.md §3, deviations D1/D2).
// Node versions and parameter names were checked against n8n 2.49.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'workflows');
const id = (seed) => crypto.createHash('sha1').update(seed).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');

// Credentials are referenced by name; create them in n8n with exactly these names (README §n8n).
const CRED = {
  api: { httpHeaderAuth: { id: 'antiforgeApiKey', name: 'AntiForge API key' } },
  hook: { httpHeaderAuth: { id: 'antiforgeHookSecret', name: 'AntiForge hook secret' } },
  postgres: { postgres: { id: 'antiforgePostgres', name: 'AntiForge Postgres' } },
  whatsapp: { whatsAppApi: { id: 'antiforgeWhatsApp', name: 'WhatsApp account' } },
  whatsappTrigger: { whatsAppTriggerApi: { id: 'antiforgeWhatsAppTrigger', name: 'WhatsApp OAuth account' } },
  gemini: { googlePalmApi: { id: 'antiforgeGemini', name: 'Google Gemini(PaLM) Api account' } },
  calendar: { googleCalendarOAuth2Api: { id: 'antiforgeCalendar', name: 'Google Calendar account' } },
};

const API = "={{ $env.ANTIFORGE_API_URL }}";
const PREP = "$('Prepare (API)').item.json";

function node(name, type, typeVersion, position, parameters, extra = {}) {
  return { parameters, type, typeVersion, position, id: id(name + type), name, ...extra };
}

function apiCall(name, position, apiPath, jsonBodyExpr, extra = {}) {
  return node(
    name,
    'n8n-nodes-base.httpRequest',
    4.2,
    position,
    {
      method: 'POST',
      url: `${API}${apiPath}`,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: `={{ ${jsonBodyExpr} }}`,
      options: { timeout: 20000 },
    },
    { credentials: CRED.api, ...extra },
  );
}

function apiTool(toolName, position, description, argsExpr) {
  return node(
    toolName,
    'n8n-nodes-base.httpRequestTool',
    4.2,
    position,
    {
      descriptionType: 'manual',
      toolDescription: description,
      method: 'POST',
      url: `${API}/v1/agent/tools/${toolName}`,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: `={{ JSON.stringify({ conversation_id: ${PREP}.conversation_id, args: ${argsExpr} }) }}`,
      options: { timeout: 20000 },
    },
    { credentials: CRED.api },
  );
}

function whatsAppSend(name, position, { phoneNumberId, to, text }) {
  return node(
    name,
    'n8n-nodes-base.whatsApp',
    1.1,
    position,
    { operation: 'send', phoneNumberId, recipientPhoneNumber: to, textBody: text, additionalFields: {} },
    { credentials: CRED.whatsapp, retryOnFail: true, maxTries: 2, webhookId: id(name + 'webhook') },
  );
}

function ifNode(name, position, conditions) {
  return node(name, 'n8n-nodes-base.if', 2.2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
      conditions: conditions.map(([leftValue, operation, rightValue], i) => ({
        id: id(`${name}-${i}`),
        leftValue,
        rightValue,
        operator: operation === 'true' ? { type: 'boolean', operation: 'true', singleValue: true } : { type: 'string', operation },
      })),
      combinator: 'and',
    },
    options: {},
  });
}

const main = (...targets) => ({ main: [targets.map((t) => ({ node: t, type: 'main', index: 0 }))] });
const mainOutputs = (...outputs) => ({ main: outputs.map((targets) => targets.map((t) => ({ node: t, type: 'main', index: 0 }))) });
const sub = (kind, target) => ({ [kind]: [[{ node: target, type: kind, index: 0 }]] });

// ---------------------------------------------------------------------------------------------
// Workflow 1: inbound messages → agent → reply
// ---------------------------------------------------------------------------------------------
const inboundNodes = [
  node('WhatsApp Trigger', 'n8n-nodes-base.whatsAppTrigger', 1, [0, 200], { updates: ['messages'], options: {} }, {
    credentials: CRED.whatsappTrigger,
    webhookId: id('wa-trigger'),
  }),
  node(
    'Web chat',
    'n8n-nodes-base.webhook',
    2.1,
    [0, 420],
    { httpMethod: 'POST', path: 'web-chat', authentication: 'headerAuth', responseMode: 'onReceived', options: {} },
    { credentials: CRED.hook, webhookId: id('web-chat') },
  ),
  node('Build envelope', 'n8n-nodes-base.code', 2, [220, 300], {
    mode: 'runOnceForEachItem',
    jsCode:
      "// WhatsApp Trigger items are Meta 'value' objects; web chat arrives already wrapped by the API.\n" +
      "const j = $json;\nif (j.body && j.body.source === 'web') return { json: j.body };\nreturn { json: { source: 'whatsapp', payload: j } };",
  }),
  apiCall('Prepare (API)', [440, 300], '/v1/agent/inbound', 'JSON.stringify($json)', { retryOnFail: true, maxTries: 2 }),
  ifNode('Reply with agent?', [660, 300], [['={{ $json.action }}', 'equals', 'reply']]),
  ifNode('Auto reply on WhatsApp?', [880, 520], [
    ['={{ $json.action }}', 'equals', 'auto_reply'],
    ['={{ $json.channel }}', 'equals', 'whatsapp'],
  ]),
  whatsAppSend('Send auto reply', [1100, 520], {
    phoneNumberId: '={{ $json.reply_target.phone_number_id }}',
    to: '={{ $json.reply_target.to }}',
    text: '={{ $json.text }}',
  }),

  node(
    'AI Agent',
    '@n8n/n8n-nodes-langchain.agent',
    3.1,
    [960, 200],
    { promptType: 'define', text: '={{ $json.text }}', options: { systemMessage: '={{ $json.system_prompt }}', maxIterations: 8 } },
    { onError: 'continueErrorOutput', retryOnFail: true, maxTries: 2, waitBetweenTries: 2000 },
  ),
  node('Gemini', '@n8n/n8n-nodes-langchain.lmChatGoogleGemini', 1.2, [720, 460], { modelName: 'models/gemini-3.5-flash-lite', options: {} }, { credentials: CRED.gemini }),
  node(
    'Postgres Chat Memory',
    '@n8n/n8n-nodes-langchain.memoryPostgresChat',
    1.3,
    [860, 460],
    { sessionIdType: 'customKey', sessionKey: `={{ ${PREP}.session_id }}`, tableName: 'n8n_chat_histories', contextWindowLength: 15 },
    { credentials: CRED.postgres },
  ),
  apiTool(
    'crm_get_context',
    [1000, 560],
    'Look up what the CRM already knows about this customer: contact details, saved attributes and open deals.',
    '{}',
  ),
  apiTool(
    'crm_upsert_contact',
    [1120, 560],
    'Create or update this customer in the CRM. Call as soon as you learn their name or any lead attribute, and again when you learn more.',
    "{ name: $fromAI('name', 'Customer full name, if known. Empty if unknown.', 'string'), email: $fromAI('email', 'Customer email, if they shared it. Empty otherwise.', 'string'), attributes: $fromAI('attributes', 'JSON object of lead attributes using only the attribute keys listed in the system prompt, e.g. {\"budget\": \"50 lakh\"}', 'json') }",
  ),
  apiTool(
    'crm_update_stage',
    [1240, 560],
    'Move the customer in the sales pipeline. stage must be one of: qualified, booked, won, lost.',
    "{ stage: $fromAI('stage', 'One of: qualified, booked, won, lost', 'string'), title: $fromAI('title', 'Short deal title, e.g. what they want. Empty to use the default.', 'string') || undefined }",
  ),
  apiTool(
    'crm_add_note',
    [1360, 560],
    'Save an important detail about the customer that does not fit the lead attributes.',
    "{ title: $fromAI('title', 'Short note title', 'string'), body: $fromAI('body', 'The note text', 'string') }",
  ),
  apiTool(
    'handoff_to_human',
    [1480, 560],
    'Pause the bot and alert the business team so a person takes over this conversation.',
    "{ reason: $fromAI('reason', 'Short reason for the handoff', 'string') }",
  ),
  node(
    'check_availability',
    'n8n-nodes-base.googleCalendarTool',
    1.3,
    [1600, 560],
    {
      descriptionType: 'manual',
      toolDescription: 'Check whether the business calendar is free for a time slot. Always call before book_appointment.',
      resource: 'calendar',
      calendar: { __rl: true, mode: 'id', value: `={{ ${PREP}.booking.calendar_id }}` },
      timeMin: "={{ $fromAI('start', 'Slot start, ISO 8601 with the business time zone offset', 'string') }}",
      timeMax: "={{ $fromAI('end', 'Slot end, ISO 8601 with the business time zone offset', 'string') }}",
      options: { timezone: `={{ ${PREP}.booking.timezone }}` },
    },
    { credentials: CRED.calendar },
  ),
  node(
    'book_appointment',
    'n8n-nodes-base.googleCalendarTool',
    1.3,
    [1720, 560],
    {
      descriptionType: 'manual',
      toolDescription: 'Create the booking in the business calendar. Call once, only after check_availability says the slot is free.',
      calendar: { __rl: true, mode: 'id', value: `={{ ${PREP}.booking.calendar_id }}` },
      start: "={{ $fromAI('start', 'Start time, ISO 8601 with the business time zone offset', 'string') }}",
      end: "={{ $fromAI('end', 'End time, ISO 8601 with the business time zone offset', 'string') }}",
      additionalFields: {
        summary: "={{ $fromAI('summary', 'Event title as described in the system prompt', 'string') }}",
        description: "={{ $fromAI('description', 'Name, contact and what the customer wants', 'string') }}",
      },
    },
    { credentials: CRED.calendar },
  ),

  apiCall('Handoff after error', [1180, 380], '/v1/agent/tools/handoff_to_human', `JSON.stringify({ conversation_id: ${PREP}.conversation_id, args: { reason: 'The AI agent failed to reply' } })`, {
    onError: 'continueRegularOutput',
  }),
  node('Fallback reply', 'n8n-nodes-base.set', 3.4, [1400, 380], {
    assignments: {
      assignments: [
        // The API prepares the fallback in the customer's language; the English text is a last resort.
        { id: id('fallback'), name: 'output', type: 'string', value: `={{ ${PREP}.fallback_text || "Sorry, I'm having trouble replying right now. Someone from our team will get back to you shortly." }}` },
      ],
    },
    options: {},
  }),
  apiCall('Log reply (API)', [1620, 200], '/v1/agent/outbound', `JSON.stringify({ conversation_id: ${PREP}.conversation_id, text: $json.output })`),
  ifNode('Send on WhatsApp?', [1840, 200], [['={{ $json.send }}', 'true', '']]),
  whatsAppSend('Send reply', [2060, 200], {
    phoneNumberId: '={{ $json.reply_target.phone_number_id }}',
    to: '={{ $json.reply_target.to }}',
    text: '={{ $json.text }}',
  }),

  node(
    'Extract insights',
    '@n8n/n8n-nodes-langchain.informationExtractor',
    1.2,
    [1620, 0],
    {
      text: `=Customer: {{ ${PREP}.text }}\nAssistant: {{ $('AI Agent').item.json.output }}`,
      schemaType: 'fromAttributes',
      attributes: {
        attributes: [
          { name: 'intent', type: 'string', description: 'One of: inquiry, pricing, booking, reschedule, complaint, other', required: true },
          { name: 'lead_score', type: 'number', description: 'Whole number 0-100: how likely the customer is to buy or book', required: true },
          { name: 'sentiment', type: 'string', description: 'One of: positive, neutral, negative', required: true },
          {
            name: 'language',
            type: 'string',
            description:
              "Language of the customer's message. One of: en, hi (Hindi in Devanagari), hinglish (Hindi in English letters), mr, ta, te, bn, gu, kn, other. Use unknown if the message is too short to tell, such as ok, yes, a number or a time.",
            required: true,
          },
        ],
      },
      options: {},
    },
    { onError: 'continueRegularOutput' },
  ),
  node('Gemini (insights)', '@n8n/n8n-nodes-langchain.lmChatGoogleGemini', 1.2, [1620, -180], { modelName: 'models/gemini-3.5-flash-lite', options: {} }, { credentials: CRED.gemini }),
  apiCall(
    'Save insights (API)',
    [1840, 0],
    '/v1/agent/insights',
    `JSON.stringify({ conversation_id: ${PREP}.conversation_id, intent: String($json.output?.intent ?? '').toLowerCase() || undefined, lead_score: Math.max(0, Math.min(100, Math.round(Number($json.output?.lead_score)))) || undefined, sentiment: ['positive','neutral','negative'].includes(String($json.output?.sentiment).toLowerCase()) ? String($json.output.sentiment).toLowerCase() : undefined, language: ['en','hi','hinglish','mr','ta','te','bn','gu','kn'].includes(String($json.output?.language).toLowerCase()) ? String($json.output.language).toLowerCase() : undefined })`,
    { onError: 'continueRegularOutput' },
  ),
];

const inboundConnections = {
  'WhatsApp Trigger': main('Build envelope'),
  'Web chat': main('Build envelope'),
  'Build envelope': main('Prepare (API)'),
  'Prepare (API)': main('Reply with agent?'),
  'Reply with agent?': mainOutputs(['AI Agent'], ['Auto reply on WhatsApp?']),
  'Auto reply on WhatsApp?': mainOutputs(['Send auto reply'], []),
  // Output 0 (success): log + send first, then extract insights. Output 1 (error): fallback path.
  'AI Agent': mainOutputs(['Log reply (API)', 'Extract insights'], ['Handoff after error']),
  'Handoff after error': main('Fallback reply'),
  'Fallback reply': main('Log reply (API)'),
  'Log reply (API)': main('Send on WhatsApp?'),
  'Send on WhatsApp?': mainOutputs(['Send reply'], []),
  'Extract insights': main('Save insights (API)'),
  Gemini: sub('ai_languageModel', 'AI Agent'),
  'Gemini (insights)': sub('ai_languageModel', 'Extract insights'),
  'Postgres Chat Memory': sub('ai_memory', 'AI Agent'),
  ...Object.fromEntries(
    ['crm_get_context', 'crm_upsert_contact', 'crm_update_stage', 'crm_add_note', 'handoff_to_human', 'check_availability', 'book_appointment'].map((t) => [
      t,
      sub('ai_tool', 'AI Agent'),
    ]),
  ),
};

// ---------------------------------------------------------------------------------------------
// Workflow 2: API → WhatsApp (staff replies, owner alerts, CRM stage messages)
// ---------------------------------------------------------------------------------------------
const sendNodes = [
  node(
    'From AntiForge API',
    'n8n-nodes-base.webhook',
    2.1,
    [0, 200],
    { httpMethod: 'POST', path: 'agent-send', authentication: 'headerAuth', responseMode: 'lastNode', responseData: 'firstEntryJson', options: {} },
    { credentials: CRED.hook, webhookId: id('agent-send') },
  ),
  whatsAppSend('Send WhatsApp message', [240, 200], {
    phoneNumberId: '={{ $json.body.phone_number_id }}',
    to: '={{ $json.body.to }}',
    text: '={{ $json.body.text }}',
  }),
];

// Stable ids let scripts/n8n-setup.sh publish the workflows after importing them.
function workflow(id, name, nodes, connections) {
  return {
    id,
    name,
    nodes,
    pinData: {},
    connections,
    active: false,
    settings: { executionOrder: 'v1', callerPolicy: 'workflowsFromSameOwner' },
    tags: [],
  };
}

// Same flow without the WhatsApp Trigger: activates without Meta credentials (web chat / local demo).
const webOnlyNodes = inboundNodes.filter((n) => n.name !== 'WhatsApp Trigger');
const { 'WhatsApp Trigger': _wa, ...webOnlyConnections } = inboundConnections;

const files = {
  'antiforge-inbound.json': workflow('AfInboundAll0001', 'AntiForge - Inbound', inboundNodes, inboundConnections),
  'antiforge-inbound-web-only.json': workflow('AfInboundWeb0001', 'AntiForge - Inbound (web chat only)', webOnlyNodes, webOnlyConnections),
  'antiforge-agent-send.json': workflow('AfAgentSend00001', 'AntiForge - Agent send', sendNodes, { 'From AntiForge API': main('Send WhatsApp message') }),
};

// Fail loudly on dangling connections.
for (const [file, wf] of Object.entries(files)) {
  const names = new Set(wf.nodes.map((n) => n.name));
  if (names.size !== wf.nodes.length) throw new Error(`${file}: duplicate node names`);
  for (const [from, kinds] of Object.entries(wf.connections)) {
    if (!names.has(from)) throw new Error(`${file}: connection from unknown node ${from}`);
    for (const outputs of Object.values(kinds)) for (const out of outputs) for (const c of out) if (!names.has(c.node)) throw new Error(`${file}: unknown target ${c.node}`);
  }
  fs.writeFileSync(path.join(outDir, file), JSON.stringify(wf, null, 2) + '\n');
  console.log(`wrote n8n/workflows/${file} (${wf.nodes.length} nodes)`);
}
