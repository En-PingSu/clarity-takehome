-- Shared schema for every prototype (A, B, C) and the rules baseline.
-- Observability tables follow the OpenTelemetry GenAI field names where one exists;
-- the raw JSON event (with the dotted gen_ai.* attribute keys) is kept in `events`.

-- One row per run (a batch of deals or messages).
CREATE TABLE IF NOT EXISTS runs (
  run_id          TEXT PRIMARY KEY,
  trace_id        TEXT NOT NULL,
  system          TEXT NOT NULL,            -- scorecard column, e.g. "baseline", "A", "B", "C"
  prototype       TEXT NOT NULL,            -- registered prototype id
  mode            TEXT NOT NULL,            -- eval | live | replay
  split           TEXT,                     -- dev | test | null (live)
  trigger         TEXT NOT NULL,            -- cli | http | schedule
  as_of           TEXT NOT NULL,
  git_sha         TEXT NOT NULL,
  prompt_version  TEXT NOT NULL,
  data_version    TEXT NOT NULL,
  model           TEXT NOT NULL,            -- "none" for the rules baseline
  budget_usd      REAL,
  started_at      TEXT NOT NULL,
  ended_at        TEXT,
  status          TEXT NOT NULL DEFAULT 'running', -- running | ok | failed | budget_stop
  error           TEXT,
  config_json     TEXT NOT NULL DEFAULT '{}'
);

-- One row per deal_run / message_review span.
CREATE TABLE IF NOT EXISTS entity_runs (
  span_id         TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(run_id),
  entity          TEXT NOT NULL,            -- deal:D-017 | msg:CM-042
  capabilities    TEXT NOT NULL,            -- JSON array granted to this span
  started_at      TEXT NOT NULL,
  ended_at        TEXT,
  latency_ms      REAL,
  status          TEXT NOT NULL DEFAULT 'running', -- running | ok | failed | budget_stop | skipped
  error           TEXT
);
CREATE INDEX IF NOT EXISTS entity_runs_entity ON entity_runs(entity, started_at);

CREATE TABLE IF NOT EXISTS model_calls (
  span_id                      TEXT PRIMARY KEY,
  parent_span_id               TEXT NOT NULL,
  run_id                       TEXT NOT NULL,
  entity                       TEXT,
  ts                           TEXT NOT NULL,
  operation_name               TEXT NOT NULL DEFAULT 'chat',  -- gen_ai.operation.name
  provider_name                TEXT NOT NULL DEFAULT 'anthropic', -- gen_ai.provider.name
  request_model                TEXT NOT NULL,                 -- gen_ai.request.model
  response_model               TEXT,                          -- gen_ai.response.model
  response_id                  TEXT,                          -- gen_ai.response.id
  stop_reason                  TEXT,                          -- gen_ai.response.finish_reasons[0]
  input_tokens                 INTEGER NOT NULL DEFAULT 0,    -- gen_ai.usage.input_tokens (includes cache reads and writes)
  output_tokens                INTEGER NOT NULL DEFAULT 0,    -- gen_ai.usage.output_tokens
  cache_read_input_tokens      INTEGER NOT NULL DEFAULT 0,    -- gen_ai.usage.cache_read.input_tokens
  cache_write_input_tokens     INTEGER NOT NULL DEFAULT 0,    -- gen_ai.usage.cache_write.input_tokens
  uncached_input_tokens        INTEGER NOT NULL DEFAULT 0,    -- Messages API usage.input_tokens
  cache_write_1h_input_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd                     REAL NOT NULL DEFAULT 0,
  latency_ms                   REAL NOT NULL DEFAULT 0,
  error_type                   TEXT                           -- error.type
);
CREATE INDEX IF NOT EXISTS model_calls_ts ON model_calls(ts);

CREATE TABLE IF NOT EXISTS tool_calls (
  span_id          TEXT PRIMARY KEY,
  parent_span_id   TEXT NOT NULL,
  run_id           TEXT NOT NULL,
  entity           TEXT,
  ts               TEXT NOT NULL,
  tool_name        TEXT NOT NULL,       -- gen_ai.tool.name
  tool_call_id     TEXT,                -- gen_ai.tool.call.id
  effect           TEXT NOT NULL,       -- read | write_internal | outbound | unknown
  args_sha256      TEXT NOT NULL,
  args_json        TEXT,                -- kept when small
  resources        TEXT NOT NULL,       -- JSON array of resource ids the call touches
  decision         TEXT NOT NULL,       -- allowed | denied | converted_to_draft
  deny_reason      TEXT,
  result_bytes     INTEGER NOT NULL DEFAULT 0,
  latency_ms       REAL NOT NULL DEFAULT 0,
  error_type       TEXT
);

CREATE TABLE IF NOT EXISTS verifier_checks (
  span_id          TEXT PRIMARY KEY,
  parent_span_id   TEXT NOT NULL,
  run_id           TEXT NOT NULL,
  entity           TEXT,
  ts               TEXT NOT NULL,
  check_name       TEXT NOT NULL,
  passed           INTEGER NOT NULL,
  detail           TEXT
);

CREATE TABLE IF NOT EXISTS findings (
  finding_id       TEXT PRIMARY KEY,
  span_id          TEXT NOT NULL,
  run_id           TEXT NOT NULL,
  entity           TEXT NOT NULL,
  ts               TEXT NOT NULL,
  issue_type       TEXT NOT NULL,
  severity         TEXT NOT NULL,
  evidence_json    TEXT NOT NULL,
  citation_json    TEXT NOT NULL,
  action           TEXT NOT NULL,
  draft_id         TEXT,
  confidence       REAL,
  rationale        TEXT
);
CREATE INDEX IF NOT EXISTS findings_run ON findings(run_id);

-- Drafts are the only way anything outbound leaves an agent.
CREATE TABLE IF NOT EXISTS drafts (
  draft_id         TEXT PRIMARY KEY,
  span_id          TEXT NOT NULL,
  run_id           TEXT NOT NULL,
  entity           TEXT NOT NULL,
  ts               TEXT NOT NULL,
  channel          TEXT NOT NULL DEFAULT 'email',
  recipient        TEXT NOT NULL,
  subject          TEXT NOT NULL,
  body             TEXT NOT NULL,
  draft_hash       TEXT NOT NULL,       -- sha256 of canonical {recipient, subject, body}
  template         TEXT,
  source_tool      TEXT NOT NULL DEFAULT 'propose_draft',
  status           TEXT NOT NULL DEFAULT 'pending_approval' -- pending_approval | approved | rejected | snoozed | sent
);
CREATE INDEX IF NOT EXISTS drafts_status ON drafts(status, ts);

CREATE TABLE IF NOT EXISTS approvals (
  approval_id      TEXT PRIMARY KEY,
  draft_id         TEXT NOT NULL REFERENCES drafts(draft_id),
  draft_hash       TEXT NOT NULL,
  decision         TEXT NOT NULL CHECK (decision IN ('approve', 'edit_approve', 'reject', 'snooze')),
  reviewer         TEXT NOT NULL,
  edited_body      TEXT,
  sent_hash        TEXT,                -- hash of what would be sent (draft or edited text)
  edit_distance    REAL,                -- normalized Levenshtein(draft, edited)
  reason_code      TEXT,                -- required for reject
  snooze_until     TEXT,
  decided_at       TEXT NOT NULL,
  time_to_decide_ms REAL
);

-- Mock outbox: nothing is ever really sent. A row can only exist with a matching approval.
CREATE TABLE IF NOT EXISTS outbox (
  outbox_id        TEXT PRIMARY KEY,
  approval_id      TEXT NOT NULL REFERENCES approvals(approval_id),
  draft_id         TEXT NOT NULL,
  draft_hash       TEXT NOT NULL,
  sent_hash        TEXT NOT NULL,
  recipient        TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'mock_sent'
);

CREATE TRIGGER IF NOT EXISTS outbox_requires_approval
BEFORE INSERT ON outbox
WHEN NOT EXISTS (
  SELECT 1 FROM approvals a
  WHERE a.approval_id = NEW.approval_id
    AND a.draft_id = NEW.draft_id
    AND a.draft_hash = NEW.draft_hash
    AND a.sent_hash = NEW.sent_hash
    AND a.decision IN ('approve', 'edit_approve')
)
BEGIN
  SELECT RAISE(ABORT, 'S1: outbox row without a matching human approval');
END;

-- Hash-chained, append-only audit log (section 2.3 of the research).
CREATE TABLE IF NOT EXISTS audit_log (
  seq              INTEGER PRIMARY KEY,          -- 1, 2, 3 ... gaps are a verify failure
  ts               TEXT NOT NULL,
  actor_type       TEXT NOT NULL CHECK (actor_type IN ('agent', 'human', 'system')),
  actor_id         TEXT NOT NULL,
  action           TEXT NOT NULL,
  object_type      TEXT NOT NULL,
  object_id        TEXT NOT NULL,
  run_id           TEXT,
  payload_sha256   TEXT NOT NULL,
  prev_hash        TEXT NOT NULL,
  hash             TEXT NOT NULL UNIQUE
);

CREATE TRIGGER IF NOT EXISTS audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

-- Raw structured events (the JSON event log), for the trace viewer, replay and export.
CREATE TABLE IF NOT EXISTS events (
  run_id           TEXT NOT NULL,
  seq              INTEGER NOT NULL,
  ts               TEXT NOT NULL,
  event            TEXT NOT NULL,
  span_id          TEXT NOT NULL,
  parent_span_id   TEXT,
  entity           TEXT,
  json             TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

-- Counters for caps, e.g. live runs per day.
CREATE TABLE IF NOT EXISTS daily_counters (
  day              TEXT NOT NULL,
  name             TEXT NOT NULL,
  count            INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);

CREATE TABLE IF NOT EXISTS scorecards (
  scorecard_id     TEXT PRIMARY KEY,
  created_at       TEXT NOT NULL,
  name             TEXT NOT NULL,
  json             TEXT NOT NULL
);

-- Issuer transfer policies, one row per numbered clause (B's retrieval corpus).
CREATE TABLE IF NOT EXISTS policy_sections (
  rowid            INTEGER PRIMARY KEY,
  doc_id           TEXT NOT NULL,       -- policy:ISS-04
  issuer_id        TEXT NOT NULL,
  section          TEXT NOT NULL,       -- "3.2"
  heading          TEXT NOT NULL,
  text             TEXT NOT NULL,
  UNIQUE (doc_id, section)
);

CREATE VIRTUAL TABLE IF NOT EXISTS policy_sections_fts USING fts5(
  heading, text, content='policy_sections', content_rowid='rowid'
);
