-- Read paths on the replay pages are keyed by a recorded run and, for queue
-- panes, by entity. These indexes keep those lookups bounded as the event log
-- grows with live runs.
CREATE INDEX IF NOT EXISTS entity_runs_run_entity ON entity_runs(run_id, entity);
CREATE INDEX IF NOT EXISTS model_calls_run_id ON model_calls(run_id);
CREATE INDEX IF NOT EXISTS tool_calls_run_entity ON tool_calls(run_id, entity);
CREATE INDEX IF NOT EXISTS verifier_checks_run_entity ON verifier_checks(run_id, entity);
CREATE INDEX IF NOT EXISTS findings_run_entity_severity_ts ON findings(run_id, entity, severity, ts);
CREATE INDEX IF NOT EXISTS drafts_run_entity_ts ON drafts(run_id, entity, ts);
