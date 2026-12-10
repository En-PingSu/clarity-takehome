-- Deal sandbox (docs/deal-sandbox.md): deals a signed-in visitor built from a visible-test
-- template. Written only to the sandbox's own database (binding SANDBOX_DB), which has every
-- migration in this folder applied so it can also hold the sandbox runs' traces. The main
-- database gets the table too, because both share this folder, but nothing ever writes it there.
CREATE TABLE IF NOT EXISTS sandbox_deals (
  id               TEXT PRIMARY KEY,       -- D-SBX-XXXXXX
  owner_email      TEXT NOT NULL,          -- the signed-in email; each visitor sees only their own
  template_deal_id TEXT NOT NULL,          -- D-010 | D-005 | D-026
  input_json       TEXT NOT NULL,          -- the twist as submitted (presets and their inputs)
  fragment_json    TEXT NOT NULL,          -- the world fragment B reviews (64 KB at most)
  fragment_sha256  TEXT NOT NULL,
  changes_json     TEXT NOT NULL,          -- what changed from the template, shown to the panel, never to B
  run_id           TEXT,                   -- the sandbox run, in this same database
  status           TEXT NOT NULL CHECK (status IN ('running', 'ran', 'failed')),
  pinned           INTEGER NOT NULL DEFAULT 0, -- a rehearsed run kept as a fallback
  created_at       TEXT NOT NULL,
  expires_at       TEXT NOT NULL           -- created_at + 7 days; the database is dropped after the on-site
);
CREATE INDEX IF NOT EXISTS sandbox_deals_owner ON sandbox_deals(owner_email, created_at);
