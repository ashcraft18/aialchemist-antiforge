import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { loadTemplates, syncTemplates } from './domain/templates.js';
import { createLogger } from './logger.js';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL });
const db = createPool(config.DATABASE_URL);

await migrate(db, config.MIGRATIONS_DIR, logger);
const templates = await loadTemplates(config.TEMPLATES_DIR);
await syncTemplates(db, templates);
logger.info({ templates: [...templates.keys()] }, 'domain templates loaded');

const app = createApp({ db, templates, config, logger });
const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, 'AntiForge API listening'));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    logger.info({ signal }, 'shutting down');
    server.close(() => db.end().then(() => process.exit(0)));
  });
}
