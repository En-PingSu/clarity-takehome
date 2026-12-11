-- The Deal Monitor agent (B): a person's resolution of a plan check B could not settle.
-- B closes a check as needs_human (or leaves it open after one nudge); that disposition stays
-- in B's events. A reviewer in the review queue resolves it (with a note) or dismisses it.
-- Append-only, like decisions: a later resolution is a new row that names the row it
-- supersedes, and every row is also written to the hash-chained audit log.
CREATE TABLE IF NOT EXISTS check_reviews (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,  -- insertion order, never reused: rows are ordered by it
  review_id    TEXT NOT NULL UNIQUE,
  run_id       TEXT NOT NULL,          -- the B run whose check this is
  entity       TEXT NOT NULL,          -- deal:D-025
  check_id     TEXT NOT NULL,          -- the plan check id, or "deal" for a reason not tied to one check
  reviewed_at  TEXT NOT NULL,
  reviewer     TEXT NOT NULL,          -- the person's name, or a demo visitor's verified email
  resolution   TEXT NOT NULL CHECK (resolution IN ('resolved', 'dismissed')),
  note         TEXT NOT NULL DEFAULT '',  -- required to resolve; optional to dismiss
  supersedes   TEXT REFERENCES check_reviews(review_id),
  owner_email  TEXT                    -- a demo visitor's own view; NULL is the shared view
);
CREATE INDEX IF NOT EXISTS check_reviews_item ON check_reviews(run_id, entity, check_id, seq);

-- One chain per check and reviewer scope: a row is superseded at most once in a scope, and a
-- scope has one first row. Two submissions racing from the same prior row cannot both land.
CREATE UNIQUE INDEX IF NOT EXISTS check_reviews_one_successor ON check_reviews(supersedes, COALESCE(owner_email, '')) WHERE supersedes IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS check_reviews_one_first ON check_reviews(run_id, entity, check_id, COALESCE(owner_email, '')) WHERE supersedes IS NULL;

-- Every insert is checked before conflict resolution, so whatever the recursive-triggers setting,
-- in this order: it must not collide with an existing row (INSERT OR REPLACE and REPLACE would
-- delete that row, and a DELETE trigger fires for it only with recursive_triggers on); a row it
-- supersedes must exist and be a row of the same run, deal and check, in the shared view or the
-- same visitor's (not itself, which does not exist yet); and that row, or the check's first row
-- in this scope, must not already have a successor.
CREATE TRIGGER IF NOT EXISTS check_reviews_insert_guard
BEFORE INSERT ON check_reviews
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM check_reviews x WHERE x.review_id = NEW.review_id OR x.seq = NEW.seq)
      THEN RAISE(ABORT, 'check_reviews is append-only: that review already exists')
    WHEN NEW.supersedes IS NOT NULL AND NOT EXISTS (SELECT 1 FROM check_reviews x WHERE x.review_id = NEW.supersedes
        AND x.run_id = NEW.run_id AND x.entity = NEW.entity AND x.check_id = NEW.check_id
        AND (x.owner_email IS NULL OR x.owner_email = NEW.owner_email))
      THEN RAISE(ABORT, 'check_reviews: a review supersedes only an earlier review of the same check')
    WHEN EXISTS (SELECT 1 FROM check_reviews x WHERE COALESCE(x.owner_email, '') = COALESCE(NEW.owner_email, '') AND (
        (NEW.supersedes IS NOT NULL AND x.supersedes = NEW.supersedes) OR
        (NEW.supersedes IS NULL AND x.supersedes IS NULL AND x.run_id = NEW.run_id AND x.entity = NEW.entity AND x.check_id = NEW.check_id)))
      THEN RAISE(ABORT, 'check_reviews: that review was already superseded')
  END;
END;

-- Rows are ordered by seq, so a new row must come after every existing one. A writer that names
-- a seq of its own below the highest (where AUTOINCREMENT would not reach) is refused; a BEFORE
-- trigger cannot tell an omitted seq from an explicit one, so this checks the stored value.
CREATE TRIGGER IF NOT EXISTS check_reviews_seq_increasing
AFTER INSERT ON check_reviews
WHEN NEW.seq < (SELECT MAX(seq) FROM check_reviews)
BEGIN
  SELECT RAISE(ABORT, 'check_reviews: a review must come after every existing one (seq)');
END;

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
