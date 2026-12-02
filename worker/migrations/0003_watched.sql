-- Run once against the live database, before deploying the Worker that uses it:
-- npx wrangler d1 execute guestbook --remote --file migrations/0003_watched.sql
CREATE TABLE IF NOT EXISTS watched (
  ip_hash TEXT PRIMARY KEY,
  since TEXT NOT NULL
);
