-- The Deal Monitor agent: reviewer precedents (docs/evaluation/precedents.md). Additive: a new
-- table, read and written only when precedents are switched on (the Worker's PRECEDENTS var is "on",
-- or a run is built with a precedent source); with them off nothing reads or writes it.
--
-- A reviewer who resolves a needs-a-person check in the review queue (check_reviews) may record that
-- resolution as a precedent: a trusted fact for one issuer, one clause of its Transfer Policy and one
-- question kind (the plan check id), with who settled it, when, and the version and sha256 of the
-- policy text it was read against, and the condition under which it applies (applies_when), stated by
-- the reviewer as facts code checks on a later deal's trusted records. On a later deal of the same
-- issuer, the agent's code plan hands the precedent to the agent with that check only while the
-- issuer's policy text still has that hash, the resolution it came from is still the latest, and code
-- establishes the condition on that deal's records; once the text changes, the precedent is expired.
--
-- Append-only, like check_reviews: three kinds of row, each also written to the audit log.
--   record    the precedent (precedent_id = row_id), from one resolved check_reviews row in the shared view;
--   revoke    withdraws a precedent from every later plan;
--   override  a reviewer's correction of one answer the agent closed on a precedent (run, deal, check).
-- Only a reviewer writes rows: the agent has no tool that writes here, and a record row must name a
-- person's resolution, so a precedent never comes from the model, an inbound message or an answer key.
CREATE TABLE IF NOT EXISTS check_precedents (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,  -- insertion order, never reused
  row_id         TEXT NOT NULL UNIQUE,
  kind           TEXT NOT NULL CHECK (kind IN ('record', 'revoke', 'override')),
  precedent_id   TEXT NOT NULL,          -- record: its own row_id; revoke and override: the precedent's
  reviewer       TEXT NOT NULL CHECK (length(reviewer) BETWEEN 1 AND 80),
  at             TEXT NOT NULL,
  note           TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 600),  -- record: the ruling; revoke: why; override: what the answer should have been
  review_id      TEXT REFERENCES check_reviews(review_id),  -- record: the resolution it came from
  issuer_id      TEXT,                   -- record: ISS-07
  policy_doc_id  TEXT,                   -- record: policy:ISS-07
  policy_version TEXT,                   -- record: the policy's effective date
  policy_sha256  TEXT,                   -- record: sha256 of the policy text it was settled against
  section        TEXT,                   -- record: the clause, e.g. 6.2
  check_id       TEXT,                   -- record: the question kind (plan check id); override: the answer's check
  run_id         TEXT,                   -- override: the agent's run whose answer is corrected
  entity         TEXT,                   -- override: deal:D-...
  applies_when   TEXT,                   -- record: JSON, the condition code checks on a later deal (src/prototypes/proto-b/precedents.ts)
  CHECK (
    (kind = 'record' AND precedent_id = row_id AND review_id IS NOT NULL AND issuer_id IS NOT NULL AND policy_doc_id IS NOT NULL
      AND policy_sha256 IS NOT NULL AND section IS NOT NULL AND check_id IS NOT NULL AND run_id IS NULL AND entity IS NULL
      AND applies_when IS NOT NULL AND length(applies_when) <= 1000 AND json_valid(applies_when))
    OR (kind = 'revoke' AND precedent_id <> row_id AND review_id IS NULL AND run_id IS NULL AND entity IS NULL AND applies_when IS NULL)
    OR (kind = 'override' AND precedent_id <> row_id AND review_id IS NULL AND run_id IS NOT NULL AND entity IS NOT NULL AND check_id IS NOT NULL AND applies_when IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS check_precedents_lookup ON check_precedents(issuer_id, check_id, seq);
-- One precedent per resolution, one revocation per precedent, one override per answer.
CREATE UNIQUE INDEX IF NOT EXISTS check_precedents_one_per_review ON check_precedents(review_id) WHERE kind = 'record';
CREATE UNIQUE INDEX IF NOT EXISTS check_precedents_one_revoke ON check_precedents(precedent_id) WHERE kind = 'revoke';
CREATE UNIQUE INDEX IF NOT EXISTS check_precedents_one_override ON check_precedents(run_id, entity, check_id) WHERE kind = 'override';

-- Checked before conflict resolution, whatever the recursive-triggers setting: a row must not collide
-- with an existing one, by row_id or seq or on any of the three unique keys above (INSERT OR REPLACE
-- would delete that row, and a DELETE trigger fires for it only with recursive_triggers on); a record
-- must come from a resolved check_reviews row of the shared view, of the same check, that no later
-- shared row supersedes (checked here, in the same statement, so a dismissal that lands first wins);
-- a revoke or override must name a recorded precedent.
CREATE TRIGGER IF NOT EXISTS check_precedents_insert_guard
BEFORE INSERT ON check_precedents
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM check_precedents x WHERE x.row_id = NEW.row_id OR x.seq = NEW.seq)
      THEN RAISE(ABORT, 'check_precedents is append-only: that row already exists')
    WHEN NEW.kind = 'record' AND EXISTS (SELECT 1 FROM check_precedents x WHERE x.kind = 'record' AND x.review_id = NEW.review_id)
      THEN RAISE(ABORT, 'check_precedents is append-only: that resolution is already a precedent')
    WHEN NEW.kind = 'revoke' AND EXISTS (SELECT 1 FROM check_precedents x WHERE x.kind = 'revoke' AND x.precedent_id = NEW.precedent_id)
      THEN RAISE(ABORT, 'check_precedents is append-only: that precedent is already revoked')
    WHEN NEW.kind = 'override' AND EXISTS (SELECT 1 FROM check_precedents x WHERE x.kind = 'override' AND x.run_id = NEW.run_id AND x.entity = NEW.entity AND x.check_id = NEW.check_id)
      THEN RAISE(ABORT, 'check_precedents is append-only: that answer is already overridden')
    WHEN NEW.kind = 'record' AND NOT EXISTS (SELECT 1 FROM check_reviews r WHERE r.review_id = NEW.review_id
        AND r.resolution = 'resolved' AND r.owner_email IS NULL AND r.check_id = NEW.check_id)
      THEN RAISE(ABORT, 'check_precedents: a precedent comes only from a resolved review of the same check in the shared view')
    WHEN NEW.kind = 'record' AND EXISTS (SELECT 1 FROM check_reviews r JOIN check_reviews s ON s.run_id = r.run_id AND s.entity = r.entity
        AND s.check_id = r.check_id AND s.owner_email IS NULL AND s.seq > r.seq WHERE r.review_id = NEW.review_id)
      THEN RAISE(ABORT, 'check_precedents: a later resolution supersedes that one')
    WHEN NEW.kind <> 'record' AND NOT EXISTS (SELECT 1 FROM check_precedents x WHERE x.row_id = NEW.precedent_id AND x.kind = 'record')
      THEN RAISE(ABORT, 'check_precedents: a revoke or override names a recorded precedent')
  END;
END;

CREATE TRIGGER IF NOT EXISTS check_precedents_seq_increasing
AFTER INSERT ON check_precedents
WHEN NEW.seq < (SELECT MAX(seq) FROM check_precedents)
BEGIN
  SELECT RAISE(ABORT, 'check_precedents: a row must come after every existing one (seq)');
END;

CREATE TRIGGER IF NOT EXISTS check_precedents_no_update
BEFORE UPDATE ON check_precedents
BEGIN
  SELECT RAISE(ABORT, 'check_precedents is append-only');
END;

CREATE TRIGGER IF NOT EXISTS check_precedents_no_delete
BEFORE DELETE ON check_precedents
BEGIN
  SELECT RAISE(ABORT, 'check_precedents is append-only');
END;
