import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../security/auth.js';
import { validate } from '../http/errors.js';

const draftInput = z.object({ description: z.string().trim().min(20, 'describe the business in at least a sentence').max(4000) });

/** AI features that are not tied to one conversation. */
export function aiRoutes({ ai, copilot }) {
  const r = Router();

  r.get('/ai/status', (_req, res) => {
    res.json({ configured: ai.configured, model: ai.model });
  });

  // Onboarding: "describe your business" → template + assistant setup, for the owner to review before creating.
  r.post('/ai/business-draft', requirePermission('tenant:create'), async (req, res) => {
    res.json({ draft: await copilot.businessDraft(validate(draftInput, req.body)) });
  });

  return r;
}
