// Creates demo tenants (idempotent: existing names are skipped) and prints a tenant-admin key for each new one.
// Aurelia Business Square carries the facts from the original single-tenant workflow (n8n/workflows/v1-baseline.json).
import { loadConfig } from '../config.js';
import { createPool, migrate } from '../db.js';
import { loadTemplates, syncTemplates } from '../domain/templates.js';
import { createLogger } from '../logger.js';
import { generateApiKey, hashApiKey } from '../security/auth.js';
import { createTenantService, tenantInputSchema } from '../services/tenants.js';

export const DEMO_TENANTS = [
  {
    name: 'Aurelia Business Square',
    template_id: 'real_estate',
    timezone: 'Asia/Kolkata',
    config: {
      assistant_name: 'Aria',
      knowledge: {
        facts: [
          'Project: Aurelia Business Square, Sector 12, Noida Expressway, Noida. Developer: Aurelia Realty Group',
          'Ready to move in, occupancy certificate received, RERA registered (UPRERAPRJ-DEMO-2041)',
          'Studio apartments only: 520 sq ft at Rs 48 to 54 lakh, 640 sq ft at Rs 58 to 64 lakh, depending on floor and facing',
          'Included: one covered car parking per unit, fully tiled flooring, modular kitchen counter, split AC provision',
          'Amenities: 24x7 security with CCTV, power backup, 2 high-speed lifts per tower, food court, co-working lounge, landscaped podium garden, gym, visitor parking',
          'About 1.5 km from the nearest metro station, close to the expressway, offices and malls nearby',
          'Payment: 10% booking amount, balance within 30 days of agreement. Home loans available from major banks',
          'Maintenance: about Rs 3 per sq ft per month',
          'Indicative rental: Rs 22,000 to Rs 28,000 per month depending on size (an estimate, not guaranteed)',
        ],
        services: [],
        hours: 'Site visits every day, 10:00 AM to 7:00 PM',
        address: 'Project sales office, Sector 12, Noida Expressway',
        faqs: [],
      },
    },
  },
  {
    name: 'Sunrise Family Clinic',
    template_id: 'clinic',
    timezone: 'Asia/Kolkata',
    config: {
      knowledge: {
        facts: ['Dr. Mehta (general physician) and Dr. Rao (paediatrician)'],
        services: [
          { name: 'General consultation', price: 500, duration: 20 },
          { name: 'Paediatric consultation', price: 600, duration: 20 },
        ],
        hours: 'Mon-Sat, 9:00 AM to 8:00 PM',
        address: '14 MG Road, Pune',
        faqs: [{ q: 'Do you accept walk-ins?', a: 'Yes, but patients with appointments are seen first.' }],
      },
    },
  },
  {
    name: 'Glow Studio Salon',
    template_id: 'salon',
    timezone: 'Asia/Kolkata',
    config: {
      knowledge: {
        facts: [],
        services: [
          { name: 'Haircut', price: 400, duration: 30 },
          { name: 'Hair spa', price: 1200, duration: 60 },
          { name: 'Facial', price: 1500, duration: 45 },
        ],
        hours: 'Tue-Sun, 10:00 AM to 8:00 PM, closed Monday',
        address: 'Shop 4, Baner Road, Pune',
        faqs: [{ q: 'Payment options?', a: 'UPI, cards and cash.' }],
      },
    },
  },
];

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL });
const db = createPool(config.DATABASE_URL);
try {
  await migrate(db, config.MIGRATIONS_DIR, logger);
  const templates = await loadTemplates(config.TEMPLATES_DIR);
  await syncTemplates(db, templates);
  const tenants = createTenantService({ db, templates });

  for (const demo of DEMO_TENANTS) {
    const { rows } = await db.query('SELECT id FROM tenants WHERE name = $1', [demo.name]);
    if (rows[0]) {
      console.log(`exists   ${demo.name} (${rows[0].id})`);
      continue;
    }
    const tenant = await tenants.create(tenantInputSchema.parse(demo));
    const key = generateApiKey();
    await db.query(
      `INSERT INTO api_keys (tenant_id, role, name, key_hash, key_prefix) VALUES ($1, 'tenant_admin', 'seed', $2, $3)`,
      [tenant.id, hashApiKey(key), key.slice(0, 10)],
    );
    console.log(`created  ${demo.name} (${tenant.id})  template=${demo.template_id}  admin key: ${key}`);
  }
} finally {
  await db.end();
}
