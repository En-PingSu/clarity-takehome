-- Re-runnable backfill of the shared spend ledger (the same statements as the end of
-- migrations/0009_spend_ledger.sql). Every row's ref names its source row, so a second run adds
-- only spend recorded since the first; runs that started after the first non-backfill ledger row
-- are left out. Use it after draining paid work, before reopening it (docs/deploy.md, "Spend ledger"):
--   npx wrangler d1 execute <database> --env <env> --remote --file scripts/sql/spend-ledger-backfill.sql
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
