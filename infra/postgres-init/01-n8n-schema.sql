-- Runs once, on an empty data volume. n8n stores its own tables in this schema (DB_POSTGRESDB_SCHEMA=n8n).
CREATE SCHEMA IF NOT EXISTS n8n;
