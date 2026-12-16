-- Reviewer precedents, part 2 (docs/evaluation/precedents.md): each precedent's condition, and the
-- insert guard that keeps check_precedents append-only. Additive: one column and a replaced trigger
-- on 0012's table, read and written only when precedents are switched on.
--
-- A forward migration, so a database that already applied 0012 is upgraded the same way as a new one:
--   applies_when  record: the condition under which the precedent applies, as JSON, stated by the
--                 reviewer as facts code checks on a later deal's trusted records
--                 (src/prototypes/proto-b/precedents.ts). A record from before this migration has none,
--                 so code never hands it over (it is withheld as unreadable) until a reviewer revokes
--                 it and records the resolution again.
--   insert guard  replaces 0012's. Checked before conflict resolution, whatever the recursive-triggers
--                 setting, so INSERT OR REPLACE cannot delete an existing row: a new row must not collide
--                 with one by row_id or seq or on any of 0012's three unique keys (one precedent per
--                 resolution, one revocation per precedent, one override per answer). Every row has a
--                 bounded reviewer name (1 to 80 characters) and note (1 to 600). A record has a
--                 condition of the form code writes (a buyer type or null, at most 8 words or phrases of
--                 2 to 40 characters, and the issuer-counsel part on), and its note is the resolution's
--                 own note; it comes from a resolved review of the same check in the shared view that no
--                 later shared row supersedes (checked in the same statement, so a dismissal that lands
--                 first wins). A revoke or override has no condition and names a recorded precedent.
ALTER TABLE check_precedents ADD COLUMN applies_when TEXT;

DROP TRIGGER IF EXISTS check_precedents_insert_guard;
CREATE TRIGGER check_precedents_insert_guard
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
    WHEN length(NEW.reviewer) NOT BETWEEN 1 AND 80 OR length(NEW.note) NOT BETWEEN 1 AND 600
      THEN RAISE(ABORT, 'check_precedents: a reviewer name is 1 to 80 characters and a note 1 to 600')
    WHEN NEW.kind <> 'record' AND NEW.applies_when IS NOT NULL
      THEN RAISE(ABORT, 'check_precedents: only a record has a condition')
    WHEN NEW.kind = 'record' AND (NEW.applies_when IS NULL OR length(NEW.applies_when) > 1000 OR NOT json_valid(NEW.applies_when))
      THEN RAISE(ABORT, 'check_precedents: a precedent has a condition code can check')
    WHEN NEW.kind = 'record' AND NOT (json_type(NEW.applies_when) = 'object'
        AND (SELECT COUNT(*) FROM json_each(NEW.applies_when)) = 3
        AND (json_type(NEW.applies_when, '$.buyer_entity_type') = 'null'
          OR json_extract(NEW.applies_when, '$.buyer_entity_type') IN ('individual', 'entity', 'fund'))
        AND json_type(NEW.applies_when, '$.buyer_names_none_of') = 'array'
        AND json_array_length(NEW.applies_when, '$.buyer_names_none_of') <= 8
        AND NOT EXISTS (SELECT 1 FROM json_each(NEW.applies_when, '$.buyer_names_none_of') e WHERE e.type <> 'text' OR length(e.value) NOT BETWEEN 2 AND 40)
        AND json_type(NEW.applies_when, '$.no_issuer_message') = 'true')
      THEN RAISE(ABORT, 'check_precedents: a precedent has a condition code can check')
    WHEN NEW.kind = 'record' AND NOT EXISTS (SELECT 1 FROM check_reviews r WHERE r.review_id = NEW.review_id
        AND r.resolution = 'resolved' AND r.owner_email IS NULL AND r.check_id = NEW.check_id)
      THEN RAISE(ABORT, 'check_precedents: a precedent comes only from a resolved review of the same check in the shared view')
    WHEN NEW.kind = 'record' AND NOT EXISTS (SELECT 1 FROM check_reviews r WHERE r.review_id = NEW.review_id AND r.note = NEW.note)
      THEN RAISE(ABORT, 'check_precedents: a precedent''s ruling is its resolution''s note')
    WHEN NEW.kind = 'record' AND EXISTS (SELECT 1 FROM check_reviews r JOIN check_reviews s ON s.run_id = r.run_id AND s.entity = r.entity
        AND s.check_id = r.check_id AND s.owner_email IS NULL AND s.seq > r.seq WHERE r.review_id = NEW.review_id)
      THEN RAISE(ABORT, 'check_precedents: a later resolution supersedes that one')
    WHEN NEW.kind <> 'record' AND NOT EXISTS (SELECT 1 FROM check_precedents x WHERE x.row_id = NEW.precedent_id AND x.kind = 'record')
      THEN RAISE(ABORT, 'check_precedents: a revoke or override names a recorded precedent')
  END;
END;
