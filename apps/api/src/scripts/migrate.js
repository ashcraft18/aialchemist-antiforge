import { loadConfig } from '../config.js';
import { createPool, migrate } from '../db.js';
import { loadTemplates, syncTemplates } from '../domain/templates.js';
import { createLogger } from '../logger.js';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL });
const db = createPool(config.DATABASE_URL);
try {
  const ran = await migrate(db, config.MIGRATIONS_DIR, logger);
  const templates = await loadTemplates(config.TEMPLATES_DIR);
  await syncTemplates(db, templates);
  logger.info({ migrations: ran, templates: [...templates.keys()] }, 'database is up to date');
} finally {
  await db.end();
}
