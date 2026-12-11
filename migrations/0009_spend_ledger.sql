-- One spend ledger for every entry point that can call a model (src/obs/spend-ledger.ts):
-- live runs, deal-sandbox runs, Clef's shadow calls and the Node scripts. The Worker keeps it
-- in its main database (DB), so the sandbox's spend lands here too although its runs are
-- recorded in SANDBOX_DB. Scripts keep it in the local D1 that `wrangler dev` serves.
--
-- Amounts are integer microdollars (cost_micro), so sums and cap checks are exact.
--
-- A run first reserves its worst case, one row per part (kind = 'reserve'; for example 'run' and
-- 'shadow'), in one statement that also checks the monthly cap. Each part is then settled once
-- (kind = 'settle'): the row holds actual minus reserved, computed in SQL from the reserve row,
-- under the reservation's ts so both rows fall in the same month. (ref, part, kind) is unique, so
-- a retried settlement or release writes nothing the second time, and a settlement without its
-- reservation is refused. A part that never settles (a Worker stopped mid-run, or a call whose
-- billing is unknown) keeps its whole reservation: the ledger over-counts rather than under-counts.
-- Append-only, like audit_log and decisions.
CREATE TABLE IF NOT EXISTS spend_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,                 -- ISO time; month sums compare against it
  source      TEXT NOT NULL CHECK (source IN ('live', 'sandbox', 'clef', 'script', 'backfill')),
  kind        TEXT NOT NULL CHECK (kind IN ('reserve', 'settle', 'spend')),
  ref         TEXT NOT NULL,                 -- reservation id for reserve/settle; a unique spend id for spend
  part        TEXT NOT NULL DEFAULT '',      -- the reservation part ('' for spend)
  cost_micro  INTEGER NOT NULL CHECK (cost_micro BETWEEN -1000000000000 AND 1000000000000),
  note        TEXT,
  CHECK (kind <> 'reserve' OR cost_micro >= 0),
  CHECK (kind <> 'spend' OR cost_micro >= 0)
);
CREATE INDEX IF NOT EXISTS spend_ledger_ts ON spend_ledger(ts);
CREATE UNIQUE INDEX IF NOT EXISTS spend_ledger_once ON spend_ledger(ref, part, kind);

CREATE TRIGGER IF NOT EXISTS spend_ledger_settle_needs_reserve
BEFORE INSERT ON spend_ledger
WHEN NEW.kind = 'settle' AND NOT EXISTS (SELECT 1 FROM spend_ledger WHERE ref = NEW.ref AND part = NEW.part AND kind = 'reserve')
BEGIN
  SELECT RAISE(ABORT, 'spend_ledger: a settlement needs its reservation');
END;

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
-- runs, and Clef's calls), so a migration mid-month keeps that month's spend under the cap. Each
-- row's ref names its source row, so running the same statements again (scripts/sql/
-- spend-ledger-backfill.sql, after draining paid work; docs/deploy.md, "Spend ledger") adds only
-- what is new. Runs that started after the first non-backfill ledger row are left out: the new
-- code wrote their spend already.
INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, note)
  SELECT m.ts, 'backfill', 'spend', 'model_call:' || m.span_id, '', CAST(ROUND(m.cost_usd * 1000000) AS INTEGER), 'model_calls'
  FROM model_calls m JOIN runs r ON r.run_id = m.run_id
  WHERE r.mode = 'live' AND m.cost_usd IS NOT NULL AND m.cost_usd > 0
    AND r.started_at < COALESCE((SELECT MIN(ts) FROM spend_ledger WHERE source <> 'backfill'), '9999')
  ON CONFLICT(ref, part, kind) DO NOTHING;
INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, note)
  SELECT ts, 'backfill', 'spend', 'clef_label:' || run_id || ':' || deal_id, '', CAST(ROUND(cost_usd * 1000000) AS INTEGER), 'clef_labels'
  FROM clef_labels
  WHERE cost_usd > 0
    AND ts < COALESCE((SELECT MIN(ts) FROM spend_ledger WHERE source <> 'backfill'), '9999')
  ON CONFLICT(ref, part, kind) DO NOTHING;
