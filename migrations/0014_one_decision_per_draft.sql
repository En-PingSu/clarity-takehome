-- One terminal decision per draft and reviewer scope (a demo visitor's email; NULL is the shared view).
-- decideDraft reads the draft's status before it writes, so two clicks that arrive together can both
-- pass that read. This trigger runs inside the write's own transaction: once an approve, edit-approve
-- or reject is recorded for a draft in a scope, any later decision there (a second approval, or a
-- snooze) is refused and its approval, outbox and audit rows are rolled back with it. Existing rows
-- are not checked; a visitor's reset deletes only that visitor's rows, so they can decide again.
CREATE TRIGGER IF NOT EXISTS approvals_one_decision
BEFORE INSERT ON approvals
WHEN EXISTS (
  SELECT 1 FROM approvals a
  WHERE a.draft_id = NEW.draft_id
    AND COALESCE(a.owner_email, '') = COALESCE(NEW.owner_email, '')
    AND a.decision IN ('approve', 'edit_approve', 'reject')
)
BEGIN
  SELECT RAISE(ABORT, 'draft already decided');
END;
