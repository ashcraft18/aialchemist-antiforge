import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../security/auth.js';
import { validate } from '../http/errors.js';
import { insightsSchema } from '../services/agent.js';

const inboundInput = z.object({
  source: z.enum(['whatsapp', 'web']),
  payload: z.record(z.string(), z.unknown()),
});
const toolInput = z.object({
  conversation_id: z.string().uuid(),
  args: z.record(z.string(), z.unknown()).default({}),
});
const outboundInput = z.object({
  conversation_id: z.string().uuid(),
  text: z.string().max(20000),
});

/** Endpoints called by the n8n orchestrator with a `service` key. */
export function agentRoutes({ agent }) {
  const r = Router();
  r.use(requirePermission('agent:invoke'));

  r.post('/inbound', async (req, res) => {
    res.json(await agent.inbound(validate(inboundInput, req.body)));
  });

  r.get('/tools', (_req, res) => {
    res.json({ tools: agent.TOOL_NAMES });
  });

  r.post('/tools/:tool', async (req, res) => {
    res.json(await agent.runTool(req.params.tool, validate(toolInput, req.body)));
  });

  r.post('/outbound', async (req, res) => {
    res.json(await agent.outbound(validate(outboundInput, req.body)));
  });

  r.post('/insights', async (req, res) => {
    res.json(await agent.insights(validate(insightsSchema, req.body)));
  });

  return r;
}

/** CRM → AntiForge webhooks. Authenticated by the per-tenant token in the path, not an API key. */
export function webhookRoutes({ agent }) {
  const r = Router();
  r.post('/crm/:tenantId/:token', async (req, res) => {
    res.json(await agent.crmWebhook({ tenantId: req.params.tenantId, token: req.params.token, payload: req.body ?? {} }));
  });
  return r;
}
