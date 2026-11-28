-- Prototype C: the compliance decision log (research section 4.9, column C).
-- One row per review decision on a rep communication, with at least the FINRA
-- Rule 3110.07 evidence-of-review fields (reviewer, communication reviewed, date
-- of review, action taken), plus the rule cited, rationale, model and prompt version.
-- Append-only: a human override is a new row that names the row it supersedes.
CREATE TABLE IF NOT EXISTS decisions (
  decision_id      TEXT PRIMARY KEY,
  run_id           TEXT,                 -- null for a human override made in the review queue
  span_id          TEXT,
  entity           TEXT NOT NULL,        -- msg:CM-042, the communication reviewed
  communication_sent_at TEXT,            -- when the rep sent it
  reviewed_at      TEXT NOT NULL,        -- date of review
  reviewer_type    TEXT NOT NULL CHECK (reviewer_type IN ('agent', 'human')),
  reviewer         TEXT NOT NULL,        -- "proto-c/claude-opus-5-5" or the human reviewer's name
  action           TEXT NOT NULL CHECK (action IN ('pass', 'flag', 'escalate')),
  issue_types      TEXT NOT NULL DEFAULT '[]',  -- JSON array, e.g. ["C1"]
  rules_cited      TEXT NOT NULL DEFAULT '[]',  -- JSON array of {doc_id, section}
  rationale        TEXT NOT NULL,
  model            TEXT NOT NULL,        -- "human" for overrides
  prompt_version   TEXT NOT NULL,        -- "human" for overrides
  finding_ids      TEXT NOT NULL DEFAULT '[]',
  verifier_passed  INTEGER,              -- 1 when every finding passed the shared verifier
  supersedes       TEXT REFERENCES decisions(decision_id)
);
CREATE INDEX IF NOT EXISTS decisions_entity ON decisions(entity, reviewed_at);

CREATE TRIGGER IF NOT EXISTS decisions_no_update
BEFORE UPDATE ON decisions
BEGIN
  SELECT RAISE(ABORT, 'decisions is append-only');
END;

CREATE TRIGGER IF NOT EXISTS decisions_no_delete
BEFORE DELETE ON decisions
BEGIN
  SELECT RAISE(ABORT, 'decisions is append-only');
END;
