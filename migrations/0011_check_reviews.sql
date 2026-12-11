-- The Deal Monitor agent (B): a person's resolution of a plan check B could not settle.
-- B closes a check as needs_human (or leaves it open after one nudge); that disposition stays
-- in B's events. A reviewer in the review queue resolves it (with a note) or dismisses it.
-- Append-only, like decisions: a later resolution is a new row that names the row it
-- supersedes, and every row is also written to the hash-chained audit log.
CREATE TABLE IF NOT EXISTS check_reviews (
  review_id    TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL,          -- the B run whose check this is
  entity       TEXT NOT NULL,          -- deal:D-025
  check_id     TEXT NOT NULL,          -- the plan check id, or "deal" for a reason not tied to one check
  reviewed_at  TEXT NOT NULL,
  reviewer     TEXT NOT NULL,          -- the person's name, or a demo visitor's verified email
  resolution   TEXT NOT NULL CHECK (resolution IN ('resolved', 'dismissed')),
  note         TEXT NOT NULL,
  supersedes   TEXT REFERENCES check_reviews(review_id),
  owner_email  TEXT                    -- a demo visitor's own view; NULL is the shared view
);
CREATE INDEX IF NOT EXISTS check_reviews_item ON check_reviews(run_id, entity, check_id, reviewed_at);

CREATE TRIGGER IF NOT EXISTS check_reviews_no_update
BEFORE UPDATE ON check_reviews
BEGIN
  SELECT RAISE(ABORT, 'check_reviews is append-only');
END;

CREATE TRIGGER IF NOT EXISTS check_reviews_no_delete
BEFORE DELETE ON check_reviews
BEGIN
  SELECT RAISE(ABORT, 'check_reviews is append-only');
END;
