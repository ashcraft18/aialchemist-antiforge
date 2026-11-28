import crypto from 'node:crypto';
import { z } from 'zod';
import { tenantConfigSchema } from '../domain/templates.js';
import { badRequest, notFound } from '../http/errors.js';

const timezone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'must be an IANA time zone such as Asia/Kolkata');

export const tenantInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  template_id: z.string().min(1),
  wa_phone_number_id: z.string().regex(/^\d{5,30}$/, 'must be the numeric WhatsApp phone number ID').nullish(),
  owner_phone: z.string().regex(/^\+?\d{7,15}$/, 'must be a phone number with country code').nullish(),
  calendar_id: z.string().max(200).nullish(),
  timezone: timezone.default('Asia/Kolkata'),
  config: tenantConfigSchema.default({}),
});

export const tenantUpdateSchema = tenantInputSchema.partial();

const PUBLIC_COLUMNS = `id, name, template_id, wa_phone_number_id, owner_phone, calendar_id, timezone, config, created_at, updated_at`;

export function createTenantService({ db, templates }) {
  function assertTemplate(id) {
    if (!templates.has(id)) throw badRequest(`Unknown template "${id}". Available: ${[...templates.keys()].join(', ')}`);
  }

  return {
    async create(input) {
      assertTemplate(input.template_id);
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        // A WhatsApp number belongs to one tenant at a time; connecting it moves it (proposal 2.7).
        if (input.wa_phone_number_id) {
          await client.query('UPDATE tenants SET wa_phone_number_id = NULL WHERE wa_phone_number_id = $1', [input.wa_phone_number_id]);
        }
        const { rows } = await client.query(
          `INSERT INTO tenants (name, template_id, wa_phone_number_id, owner_phone, calendar_id, timezone, config, crm_webhook_token)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${PUBLIC_COLUMNS}`,
          [
            input.name,
            input.template_id,
            input.wa_phone_number_id ?? null,
            input.owner_phone ?? null,
            input.calendar_id ?? null,
            input.timezone,
            input.config,
            crypto.randomBytes(24).toString('base64url'),
          ],
        );
        await client.query('COMMIT');
        return rows[0];
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async get(id) {
      if (!z.string().uuid().safeParse(id).success) throw notFound('Tenant');
      const { rows } = await db.query(`SELECT ${PUBLIC_COLUMNS} FROM tenants WHERE id = $1`, [id]);
      if (!rows[0]) throw notFound('Tenant');
      return rows[0];
    },

    async list({ tenantId } = {}) {
      const { rows } = tenantId
        ? await db.query(`SELECT ${PUBLIC_COLUMNS} FROM tenants WHERE id = $1`, [tenantId])
        : await db.query(`SELECT ${PUBLIC_COLUMNS} FROM tenants ORDER BY created_at DESC`);
      return rows;
    },

    async update(id, patch) {
      await this.get(id);
      if (patch.template_id) assertTemplate(patch.template_id);
      const columns = ['name', 'template_id', 'wa_phone_number_id', 'owner_phone', 'calendar_id', 'timezone', 'config'];
      const sets = [];
      const values = [id];
      for (const col of columns) {
        if (patch[col] === undefined) continue;
        values.push(patch[col]);
        sets.push(`${col} = $${values.length}`);
      }
      if (!sets.length) return this.get(id);
      if (patch.wa_phone_number_id) {
        await db.query('UPDATE tenants SET wa_phone_number_id = NULL WHERE wa_phone_number_id = $1 AND id <> $2', [patch.wa_phone_number_id, id]);
      }
      const { rows } = await db.query(
        `UPDATE tenants SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${PUBLIC_COLUMNS}`,
        values,
      );
      return rows[0];
    },

    /** Internal: tenant row including the webhook token. */
    async findForInbound(lookup) {
      const sql =
        lookup.by === 'wa_phone_number_id'
          ? 'SELECT * FROM tenants WHERE wa_phone_number_id = $1'
          : 'SELECT * FROM tenants WHERE id::text = $1';
      const { rows } = await db.query(sql, [lookup.value]);
      return rows[0] ?? null;
    },

    async webhookToken(id) {
      const { rows } = await db.query('SELECT crm_webhook_token FROM tenants WHERE id = $1', [id]);
      return rows[0]?.crm_webhook_token ?? null;
    },
  };
}
