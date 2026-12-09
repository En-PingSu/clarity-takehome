-- Clef's shadow-mode second opinion on a live run (src/worker/clef.ts): one row per
-- deal of a live run, written beside B's run and never read by B. Replay pages read
-- stored outputs bundled with the Worker instead (eval/clef/visible-test.json).
-- cost_usd counts in the live monthly spend cap (live.ts, liveSpendSince).
CREATE TABLE IF NOT EXISTS clef_labels (
  run_id         TEXT NOT NULL,       -- the B run it ran beside
  deal_id        TEXT NOT NULL,
  ts             TEXT NOT NULL,
  model          TEXT NOT NULL,       -- @cf/cloudflare/clef
  status         TEXT NOT NULL,       -- ok | failed | timeout
  latency_ms     INTEGER NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL NOT NULL DEFAULT 0, -- a timeout is charged at the request's estimated size
  review_p       REAL,                -- p(full review tonight); null unless status = ok
  messages_json  TEXT,                -- [{msg_id, label, p, p_injection}]; null unless status = ok
  error          TEXT,
  PRIMARY KEY (run_id, deal_id)
);
CREATE INDEX IF NOT EXISTS clef_labels_ts ON clef_labels(ts);
