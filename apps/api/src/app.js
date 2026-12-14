import express from 'express';
import { authenticate } from './security/auth.js';
import { errorHandler, notFound } from './http/errors.js';
import { createSecretBox } from './security/secretBox.js';
import { createCrmConnections } from './services/crmConnections.js';
import { createTenantService } from './services/tenants.js';
import { createMessaging, createN8nClient } from './services/messaging.js';
import { createAgentService } from './services/agent.js';
import { tenantRoutes } from './routes/tenants.js';
import { conversationRoutes } from './routes/conversations.js';
import { agentRoutes, webhookRoutes } from './routes/agent.js';
import { aiRoutes } from './routes/ai.js';
import { createAi } from './ai/gemini.js';
import { createCopilot } from './services/copilot.js';

/**
 * Builds the Express app. Everything external is injected so tests can replace it:
 * db (pg Pool), templates (Map), config, logger, fetch (CRM + n8n HTTP), now (clock).
 */
export function createApp({ db, templates, config, logger, fetch = globalThis.fetch, now }) {
  const secretBox = createSecretBox(config.CREDENTIALS_KEY);
  const crmConnections = createCrmConnections({ db, secretBox, fetch });
  const tenantService = createTenantService({ db, templates });
  const n8n = createN8nClient({ baseUrl: config.N8N_URL, secret: config.N8N_HOOK_SECRET, fetch });
  const messaging = createMessaging({ db, n8n, logger });
  const agent = createAgentService({
    db,
    tenants: tenantService,
    templates,
    crm: crmConnections,
    messaging,
    logger,
    defaultCallingCode: config.DEFAULT_CALLING_CODE,
    now,
  });

  const ai = createAi({ apiKey: config.GEMINI_API_KEY, model: config.GEMINI_MODEL, baseUrl: config.GEMINI_BASE_URL, fetch, logger });
  const copilot = createCopilot({ db, ai, templates });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind Caddy
  app.use(express.json({ limit: '256kb' }));

  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      // req.path is router-relative once routing ran; use the original URL without the query string.
      // Webhook paths carry the CRM token, so only their shape is logged.
      const full = req.originalUrl.split('?')[0];
      const path = full.startsWith('/v1/webhooks/') ? '/v1/webhooks/crm/:tenantId/:token' : full;
      logger.info({ method: req.method, path, status: res.statusCode, ms: Math.round(ms), key: req.principal?.keyId }, 'request');
    });
    next();
  });

  app.get('/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ok', db: 'ok', n8n: n8n.configured ? 'configured' : 'not_configured', ai: ai.configured ? 'configured' : 'not_configured' });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'unreachable' });
    }
  });

  app.use('/v1/webhooks', webhookRoutes({ agent }));

  const v1 = express.Router();
  v1.use(authenticate({ db, bootstrapAdminKey: config.BOOTSTRAP_ADMIN_KEY, logger }));
  v1.get('/me', (req, res) => res.json({ principal: req.principal }));
  v1.use('/agent', agentRoutes({ agent }));
  v1.use(tenantRoutes({ db, tenantService, crmConnections, templates, config }));
  v1.use(aiRoutes({ ai, copilot }));
  v1.use(conversationRoutes({ db, tenantService, messaging, n8n, copilot }));
  app.use('/v1', v1);

  app.use((_req, _res, next) => next(notFound('Route')));
  app.use(errorHandler(logger));
  return app;
}
