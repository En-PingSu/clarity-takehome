-- When a deal counts as reviewed, in one place the pages, the monitors and the approval write all read.
--
-- 1. Each draft names the deal span that wrote it (the draft event's parent span), so a draft is judged
--    by its own review attempt, not by any span of the same deal in the run. Existing rows are filled
--    from the draft events; the recorder writes the column from now on.
ALTER TABLE drafts ADD COLUMN entity_span_id TEXT;
UPDATE drafts SET entity_span_id = (
  SELECT ev.parent_span_id FROM events ev WHERE ev.run_id = drafts.run_id AND ev.span_id = drafts.span_id AND ev.event = 'draft'
) WHERE entity_span_id IS NULL;

-- Log events hang off their deal span; the view below reads a span's coverage record through this.
CREATE INDEX IF NOT EXISTS events_parent_span ON events(parent_span_id, event);

-- 2. review_states: one row per deal or message span, with review_state:
--    - the span's own status when it did not end ok (failed, skipped, budget_stop, running);
--    - for a run of the Deal Monitor agent (system B or B-<variant>), 'incomplete' unless the span's last
--      coverage record shows every planned check dispositioned and the loop ended normally: a refusal,
--      a cut-off reply (max_tokens) or the turn limit (stop reason tool_use) is incomplete, and a span
--      with no coverage record is incomplete, since completion cannot be shown;
--    - otherwise 'ok'. Other systems record no coverage, so their span status is their review state.
--    A check the agent closed as needs_human is complete: it is a referral, not an unfinished plan.
CREATE VIEW IF NOT EXISTS review_states AS
SELECT x.span_id, x.run_id, x.entity, x.status, x.error, x.started_at, x.ended_at, x.coverage,
  CASE
    WHEN x.status <> 'ok' THEN x.status
    WHEN x.system IS NULL OR NOT (x.system = 'B' OR x.system LIKE 'B-%') THEN 'ok'
    WHEN x.coverage IS NULL THEN 'incomplete'
    WHEN json_extract(x.coverage, '$.checks') IS NOT json_extract(x.coverage, '$.dispositioned') THEN 'incomplete'
    WHEN COALESCE(json_extract(x.coverage, '$.stop_reason'), '') IN ('refusal', 'max_tokens', 'tool_use') THEN 'incomplete'
    ELSE 'ok'
  END AS review_state
FROM (
  SELECT e.span_id, e.run_id, e.entity, e.status, e.error, e.started_at, e.ended_at, r.system,
    (SELECT json_extract(ev.json, '$.attributes."clarity.b.json"') FROM events ev
      WHERE ev.parent_span_id = e.span_id AND ev.event = 'log' AND json_extract(ev.json, '$.attributes."clarity.b.kind"') = 'coverage'
      ORDER BY ev.seq DESC LIMIT 1) AS coverage
  FROM entity_runs e LEFT JOIN runs r ON r.run_id = e.run_id
) x;

-- 3. An approval or edit-approval is refused inside its own transaction unless the draft's deal span is
--    reviewed: a missing span, an unfinished one and an incomplete plan all refuse, and an audit-head
--    retry re-runs this check against the state at that moment.
CREATE TRIGGER IF NOT EXISTS approvals_require_review
BEFORE INSERT ON approvals
WHEN NEW.decision IN ('approve', 'edit_approve') AND COALESCE((
  SELECT s.review_state FROM drafts d JOIN review_states s ON s.span_id = d.entity_span_id WHERE d.draft_id = NEW.draft_id
), 'missing') <> 'ok'
BEGIN
  SELECT RAISE(ABORT, 'draft review not complete');
END;
