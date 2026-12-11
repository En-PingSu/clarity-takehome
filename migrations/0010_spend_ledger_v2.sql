-- The spend ledger's second form (src/obs/spend-ledger.ts). 0009 created the first form: amounts
-- in REAL dollars and no per-part identity. This migration rebuilds the table in place, so a
-- database that already applied 0009 (a local copy from before this change) upgrades on the next
-- `migrations apply`, and a fresh database goes through 0009 and then this.
--
-- Amounts are integer microdollars (cost_micro), so sums and cap checks are exact.
--
-- A run first reserves its worst case, one row per part (kind = 'reserve'; for example 'run' and
-- 'shadow'), in one statement that also checks the monthly cap. Each part is then settled once
-- (kind = 'settle'): the row holds actual minus reserved, computed in SQL from the reserve row,
-- under the reservation's ts, so a run's spend counts in the month its reservation was made.
-- (ref, part, kind) is unique and ref is a fresh UUID per reservation, so a retried settlement or
-- release writes nothing the second time, and a settlement without its reservation is refused. A
-- part that never settles (a Worker stopped mid-run, or a call whose billing is unknown) keeps its
-- whole reservation: the ledger over-counts rather than under-counts.
--
-- run_id names the run a reservation pays for (live and sandbox runs). The backfill below, and its
-- re-runnable copy (scripts/sql/spend-ledger-backfill.sql) and the sandbox reconciliation
-- (scripts/ledger-reconcile-sandbox.ts), leave out every run the ledger already names, so they need
-- no cutover time: spend an old Worker records late is picked up by running them again.
-- Append-only, like audit_log and decisions.
CREATE TABLE spend_ledger_v2 (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,                 -- ISO time; month sums compare against it
  source      TEXT NOT NULL CHECK (source IN ('live', 'sandbox', 'clef', 'script', 'backfill')),
  kind        TEXT NOT NULL CHECK (kind IN ('reserve', 'settle', 'spend')),
  ref         TEXT NOT NULL,                 -- reservation id (a UUID) for reserve/settle; a unique spend id for spend
  part        TEXT NOT NULL DEFAULT '',      -- the reservation part ('' for spend)
  cost_micro  INTEGER NOT NULL CHECK (cost_micro BETWEEN -1000000000000 AND 1000000000000),
  run_id      TEXT,                          -- the run a live or sandbox reservation pays for
  note        TEXT,
  CHECK (kind <> 'reserve' OR cost_micro >= 0),
  CHECK (kind <> 'spend' OR cost_micro >= 0)
);

-- Rows the earlier code wrote (pre-release local copies only; the deployed demo never had 0009):
-- kept as one spend per reservation, at its net amount, so a reservation part that never settled
-- stays counted in full. Their backfill rows are left behind and re-derived below, with per-row refs.
--
-- Two layouts of 0009 were applied under the same file name: the first form (REAL dollars,
-- cost_usd) and the first fix round's (integer microdollars, cost_micro, and part). The rows are
-- read through json_group_array in a subquery, and a column that table lacks resolves to the outer
-- `absent` row's NULL (SQLite looks up an unknown name in the enclosing query), so one statement
-- reads either layout.
INSERT INTO spend_ledger_v2 (ts, source, kind, ref, part, cost_micro, run_id, note)
  SELECT MIN(json_extract(j.value, '$.ts')), MIN(json_extract(j.value, '$.source')), 'spend', 'legacy:' || json_extract(j.value, '$.ref'), '',
    MAX(0, SUM(COALESCE(json_extract(j.value, '$.micro'), CAST(ROUND(json_extract(j.value, '$.usd') * 1000000) AS INTEGER)))), NULL, 'written before 0010'
  FROM (SELECT NULL AS cost_usd, NULL AS cost_micro) AS absent,
    json_each((SELECT json_group_array(json_object('ts', ts, 'source', source, 'ref', ref, 'usd', cost_usd, 'micro', cost_micro))
      FROM spend_ledger WHERE source <> 'backfill')) AS j
  GROUP BY json_extract(j.value, '$.ref');

DROP TABLE spend_ledger;
ALTER TABLE spend_ledger_v2 RENAME TO spend_ledger;
CREATE INDEX spend_ledger_ts ON spend_ledger(ts);
CREATE UNIQUE INDEX spend_ledger_once ON spend_ledger(ref, part, kind);
CREATE INDEX spend_ledger_run ON spend_ledger(run_id);

CREATE TRIGGER spend_ledger_settle_needs_reserve
BEFORE INSERT ON spend_ledger
WHEN NEW.kind = 'settle' AND NOT EXISTS (SELECT 1 FROM spend_ledger WHERE ref = NEW.ref AND part = NEW.part AND kind = 'reserve')
BEGIN
  SELECT RAISE(ABORT, 'spend_ledger: a settlement needs its reservation');
END;

CREATE TRIGGER spend_ledger_no_update
BEFORE UPDATE ON spend_ledger
BEGIN
  SELECT RAISE(ABORT, 'spend_ledger is append-only');
END;

CREATE TRIGGER spend_ledger_no_delete
BEFORE DELETE ON spend_ledger
BEGIN
  SELECT RAISE(ABORT, 'spend_ledger is append-only');
END;

-- Backfill: the spend this database recorded for live runs that the ledger does not account for
-- (model calls of mode = 'live' runs, and Clef's calls). A run is accounted for when a ledger row
-- names its run_id. Each row's ref names its source row (ON CONFLICT DO NOTHING), so running the
-- same statements again adds only what is new. On a pre-release copy with rows from the first form
-- (legacy refs, which name no run), runs from the first such row on are left out: that code had
-- already counted them.
INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, note)
  SELECT m.ts, 'backfill', 'spend', 'model_call:' || m.span_id, '', CAST(ROUND(m.cost_usd * 1000000) AS INTEGER), 'model_calls'
  FROM model_calls m JOIN runs r ON r.run_id = m.run_id
  WHERE r.mode = 'live' AND m.cost_usd IS NOT NULL AND m.cost_usd > 0
    AND NOT EXISTS (SELECT 1 FROM spend_ledger s WHERE s.run_id = m.run_id)
    AND r.started_at < COALESCE((SELECT MIN(ts) FROM spend_ledger WHERE ref LIKE 'legacy:%' AND source IN ('live', 'sandbox', 'clef')), '9999')
  ON CONFLICT(ref, part, kind) DO NOTHING;
INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, note)
  SELECT c.ts, 'backfill', 'spend', 'clef_label:' || c.run_id || ':' || c.deal_id, '', CAST(ROUND(c.cost_usd * 1000000) AS INTEGER), 'clef_labels'
  FROM clef_labels c
  WHERE c.cost_usd > 0
    AND NOT EXISTS (SELECT 1 FROM spend_ledger s WHERE s.run_id = c.run_id)
    AND c.ts < COALESCE((SELECT MIN(ts) FROM spend_ledger WHERE ref LIKE 'legacy:%' AND source IN ('live', 'sandbox', 'clef')), '9999')
  ON CONFLICT(ref, part, kind) DO NOTHING;
