-- Demo visitor actions are scoped to the verified Access email. The recorded draft
-- status remains the seeded state; the queue derives each visitor's view from these rows.
ALTER TABLE approvals ADD COLUMN owner_email TEXT;
ALTER TABLE outbox ADD COLUMN owner_email TEXT;
ALTER TABLE decisions ADD COLUMN owner_email TEXT;
CREATE INDEX IF NOT EXISTS approvals_owner_draft ON approvals(owner_email, draft_id, decided_at);
CREATE INDEX IF NOT EXISTS outbox_owner ON outbox(owner_email, created_at);
CREATE INDEX IF NOT EXISTS decisions_owner_entity ON decisions(owner_email, entity, reviewed_at);
CREATE TABLE IF NOT EXISTS demo_resets (
  owner_email TEXT PRIMARY KEY,
  reset_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce TEXT PRIMARY KEY,
  used_at TEXT NOT NULL
);
