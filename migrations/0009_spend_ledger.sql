-- One spend ledger for every entry point that can call a model (src/obs/spend-ledger.ts):
-- live runs, deal-sandbox runs, Clef's shadow calls and the Node scripts. The Worker keeps it
-- in its main database (DB), so the sandbox's spend lands here too although its runs are
-- recorded in SANDBOX_DB. Scripts keep it in the local D1 that `wrangler dev` serves.
--
-- A run first reserves its worst case (kind = 'reserve'), in one statement that also checks the
-- monthly cap, then settles the difference once its real cost is known (kind = 'settle', with the
-- reservation's ts so both rows fall in the same month). A run that never settles (a Worker
-- stopped mid-run) keeps its whole reservation: the ledger over-counts rather than under-counts.
-- Append-only, like audit_log and decisions.
CREATE TABLE IF NOT EXISTS spend_ledger (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,                 -- ISO time; month sums compare against it
  source    TEXT NOT NULL CHECK (source IN ('live', 'sandbox', 'clef', 'script', 'backfill')),
  kind      TEXT NOT NULL CHECK (kind IN ('reserve', 'settle', 'spend')),
  ref       TEXT NOT NULL,                 -- reservation id for reserve/settle, run id for spend
  cost_usd  REAL NOT NULL CHECK (cost_usd BETWEEN -1000000 AND 1000000),
  note      TEXT
);
CREATE INDEX IF NOT EXISTS spend_ledger_ts ON spend_ledger(ts);
CREATE INDEX IF NOT EXISTS spend_ledger_ref ON spend_ledger(ref);

CREATE TRIGGER IF NOT EXISTS spend_ledger_no_update
BEFORE UPDATE ON spend_ledger
BEGIN
  SELECT RAISE(ABORT, 'spend_ledger is append-only');
END;

CREATE TRIGGER IF NOT EXISTS spend_ledger_no_delete
BEFORE DELETE ON spend_ledger
BEGIN
  SELECT RAISE(ABORT, 'spend_ledger is append-only');
END;

-- Backfill: the spend this database already recorded for live runs (model calls of mode = 'live'
-- runs, and Clef's calls), so a migration mid-month keeps that month's spend under the cap.
-- In SANDBOX_DB (which shares this migrations directory) the rows land in a ledger nobody reads;
-- docs/deploy.md, "Spend ledger", says what that means for a redeploy mid-month.
INSERT INTO spend_ledger (ts, source, kind, ref, cost_usd, note)
  SELECT m.ts, 'backfill', 'spend', m.run_id, m.cost_usd, 'model_calls before 0009'
  FROM model_calls m JOIN runs r ON r.run_id = m.run_id
  WHERE r.mode = 'live' AND m.cost_usd IS NOT NULL AND m.cost_usd > 0;
INSERT INTO spend_ledger (ts, source, kind, ref, cost_usd, note)
  SELECT ts, 'backfill', 'spend', run_id, cost_usd, 'clef_labels before 0009'
  FROM clef_labels WHERE cost_usd > 0;
