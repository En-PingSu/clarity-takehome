-- Re-runnable backfill of the shared spend ledger (the same statements as the end of
-- migrations/0010_spend_ledger_v2.sql). It adds the spend of live runs the ledger does not name by
-- run_id (runs an old Worker made), one row per model call or Clef call. Every row's ref names its
-- source row, so a second run adds only what is new; run it again after a late write lands
-- (docs/deploy.md, "Spend ledger"):
--   npx wrangler d1 execute <database> --env <env> --remote --file scripts/sql/spend-ledger-backfill.sql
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
