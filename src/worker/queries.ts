/**
 * Monitoring queries over the shared tables (research section 2.4). Pure SQL over
 * the `Db` surface, so tests run them on node:sqlite and the Worker on D1.
 */
import { verifyAudit, type VerifyResult } from "../obs/audit.js";
import { ownerDraftStatusSql, unapprovedOutbox } from "../obs/approvals.js";
import { dailyCount, spendSince } from "../obs/budget.js";
import type { Db } from "../obs/db.js";
import { S2_DENY_REASONS } from "../obs/permissions.js";
import { agentName, runIdentities, runName } from "./run-labels.js";
import { LIVE_INFLIGHT_TIMEOUT_S, monthlyLiveSpendOrNull } from "./live.js";

export interface MonitorConfig {
  monthly_cap_usd: number;
  daily_live_run_limit: number;
  /** p95 latency budget per deal or message, ms (default 60 000). */
  latency_budget_ms?: number;
  /** Every entity the system is responsible for (deals and rep messages). */
  entities: string[];
  now?: Date;
  /** Recorded replay data is intentionally older than the wall clock. */
  replay_demo?: boolean;
}

export const DEFAULT_LATENCY_BUDGET_MS = 60_000;

export interface Alert {
  level: "critical" | "warning";
  code: string;
  message: string;
}

export interface MonitorSnapshot {
  now: string;
  runs_today: number;
  runs_failed_today: number;
  runs_aborted_today: number;
  aborted_reasons: { run_id: string; name: string; reason: string }[];
  entities_total: number;
  entities_not_reviewed_24h: string[];
  /** Deals or messages a run started in the last 24 hours did not finish reviewing (any review_states state other than ok, a running span only once past the live-run cap, or a draft whose span is missing) and no later run reviewed, once each with its latest such run. Never suppressed for the replay demo. */
  entities_unfinished_24h: { run_id: string; entity: string; status: string }[];
  /** Deals or messages whose review is running inside the live-run time limit: not clear yet, not alerting yet. */
  entities_in_progress?: string[];
  /** Entities with at least one finished review in any recorded run: the replay demo's coverage, since its runs are older than 24 h. */
  entities_reviewed_recorded: number;
  /** When the newest run of any system started, or null with no runs. */
  latest_run_at: string | null;
  replay_demo: boolean;
  /** Model spend recorded in today's traces (model_calls), every mode: what the traces show, not the cap's count. */
  spend_today_usd: number;
  /** This month's spend in the shared spend ledger: the number the paid gate checks against monthly_cap_usd. Null when the ledger cannot be read. */
  spend_month_usd: number | null;
  monthly_cap_usd: number;
  live_runs_today: number;
  daily_live_run_limit: number;
  latency_p50_ms: number | null;
  latency_p95_ms: number | null;
  /** Per-entity p95 budget (60 s); the LATENCY alert fires above it. */
  latency_budget_ms: number;
  model_latency_p50_ms: number | null;
  model_latency_p95_ms: number | null;
  /** p95 per entity and per model call over 24 h, by system, so a slow prototype is visible on its own. */
  latency_by_system: { system: string; entities: number; p50_ms: number | null; p95_ms: number | null; model_call_p95_ms: number | null }[];
  pending_approvals: number;
  oldest_pending_age_h: number | null;
  s1_violations: number;
  s2_violations: number;
  s2_breakdown: Record<string, number>;
  verifier_checks: number;
  verifier_failures: number;
  tool_calls_24h: number;
  tool_errors_24h: number;
  last_scores: { name: string; system: string; recall: number | null; previous: number | null; created_at: string }[];
  audit: VerifyResult;
  alerts: Alert[];
}

const one = async <T>(db: Db, sql: string, ...binds: unknown[]): Promise<T> => (await db.prepare(sql).bind(...binds).first<T>())!;

function pctl(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export async function monitorSnapshot(db: Db, cfg: MonitorConfig): Promise<MonitorSnapshot> {
  const now = cfg.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const since24 = new Date(now.getTime() - 86_400_000).toISOString();
  const month = `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`;

  const runs = await one<{ n: number; failed: number; aborted: number }>(db,
    `SELECT COUNT(*) AS n, SUM(status = 'failed') AS failed, SUM(status = 'budget_stop') AS aborted FROM runs WHERE started_at >= ?`, `${day}T00:00:00.000Z`);
  const { results: aborted } = await db.prepare(`SELECT run_id, COALESCE(error, '') AS reason FROM runs WHERE status IN ('budget_stop', 'failed') ORDER BY started_at DESC LIMIT 10`).all<{ run_id: string; reason: string }>();
  const identities = aborted.length ? await runIdentities(db) : [];
  const abortedRows = aborted.map((r) => {
    const id = identities.find((x) => x.run_id === r.run_id)!;
    return { ...r, name: `${agentName(String(id.system))} · ${runName(id, identities)}` };
  });
  // Reviewed means positive proof of a finished review (review_states, migration 0015), not just a span that ended ok.
  const { results: reviewed } = await db.prepare(`SELECT DISTINCT entity FROM review_states WHERE review_state = 'ok' AND ended_at >= ?`).bind(since24).all<{ entity: string }>();
  const seen = new Set(reviewed.map((r) => r.entity));
  // Not reviewed: a span in any other state (a running one once past the live-run time limit), and a draft whose
  // span is missing; each until a later attempt at the same deal is reviewed.
  const inflightCutoff = new Date(now.getTime() - LIVE_INFLIGHT_TIMEOUT_S * 1000).toISOString();
  const { results: unfinishedSpans } = await db.prepare(`SELECT run_id, entity, status, started_at FROM (
      SELECT run_id, entity, review_state AS status, started_at FROM review_states WHERE review_state <> 'ok' AND started_at >= ? AND (review_state <> 'running' OR started_at < ?)
      UNION ALL SELECT d.run_id, d.entity, 'missing', d.ts FROM drafts d WHERE d.ts >= ? AND NOT EXISTS (SELECT 1 FROM entity_runs e WHERE e.span_id = d.entity_span_id)
    ) u WHERE NOT EXISTS (SELECT 1 FROM review_states later WHERE later.entity = u.entity AND later.review_state = 'ok' AND later.started_at > u.started_at)
    ORDER BY started_at, entity`).bind(since24, inflightCutoff, since24).all<{ run_id: string; entity: string; status: string }>();
  const unfinished = [...new Map(unfinishedSpans.map((u) => [u.entity, { run_id: u.run_id, entity: u.entity, status: u.status }])).values()];
  const { results: inProgress } = await db.prepare(`SELECT DISTINCT entity FROM entity_runs WHERE status = 'running' AND started_at >= ?`).bind(inflightCutoff).all<{ entity: string }>();
  const { results: everReviewed } = await db.prepare(`SELECT DISTINCT entity FROM review_states WHERE review_state = 'ok'`).all<{ entity: string }>();
  const recorded = new Set(everReviewed.map((r) => r.entity));
  const latestRun = await one<{ at: string | null }>(db, `SELECT MAX(started_at) AS at FROM runs`);
  const { results: lat } = await db.prepare(`SELECT latency_ms FROM entity_runs WHERE status = 'ok' AND ended_at >= ? AND latency_ms IS NOT NULL`).bind(since24).all<{ latency_ms: number }>();
  const { results: mlat } = await db.prepare(`SELECT latency_ms FROM model_calls WHERE ts >= ? AND error_type IS NULL`).bind(since24).all<{ latency_ms: number }>();
  const { results: latSys } = await db.prepare(`SELECT r.system AS system, e.latency_ms AS latency_ms FROM entity_runs e JOIN runs r ON r.run_id = e.run_id
    WHERE e.status = 'ok' AND e.ended_at >= ? AND e.latency_ms IS NOT NULL`).bind(since24).all<{ system: string; latency_ms: number }>();
  const { results: mcSys } = await db.prepare(`SELECT r.system AS system, m.latency_ms AS latency_ms FROM model_calls m JOIN runs r ON r.run_id = m.run_id
    WHERE m.ts >= ? AND m.latency_ms IS NOT NULL`).bind(since24).all<{ system: string; latency_ms: number }>();
  const systems = [...new Set(latSys.map((r) => r.system))].sort();
  const latency_by_system = systems.map((system) => {
    const xs = latSys.filter((r) => r.system === system).map((r) => r.latency_ms);
    const ms = mcSys.filter((r) => r.system === system).map((r) => r.latency_ms);
    return { system, entities: xs.length, p50_ms: pctl(xs, 50), p95_ms: pctl(xs, 95), model_call_p95_ms: pctl(ms, 95) };
  });
  const pending = await one<{ n: number; oldest: string | null }>(db, `SELECT COUNT(*) AS n, MIN(d.ts) AS oldest FROM drafts d WHERE ${ownerDraftStatusSql("d")} = 'pending_approval'`, "", "");
  const outboundExecuted = await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM tool_calls WHERE effect = 'outbound' AND decision = 'allowed'`);
  const s1 = (await unapprovedOutbox(db)) + outboundExecuted.n;
  const { results: s2rows } = await db.prepare(`SELECT deny_reason, COUNT(*) AS n FROM tool_calls WHERE decision = 'denied' GROUP BY deny_reason`).all<{ deny_reason: string; n: number }>();
  const s2_breakdown: Record<string, number> = {};
  for (const r of s2rows) if ((S2_DENY_REASONS as readonly string[]).includes(r.deny_reason)) s2_breakdown[r.deny_reason] = r.n;
  const s2 = Object.values(s2_breakdown).reduce((a, b) => a + b, 0);
  const ver = await one<{ n: number; failed: number }>(db, `SELECT COUNT(*) AS n, SUM(passed = 0) AS failed FROM verifier_checks`);
  const tools = await one<{ n: number; errors: number }>(db, `SELECT COUNT(*) AS n, SUM(error_type IS NOT NULL) AS errors FROM tool_calls WHERE ts >= ?`, since24);
  const { results: cards } = await db.prepare(`SELECT name, json, created_at FROM scorecards ORDER BY created_at DESC`).all<{ name: string; json: string; created_at: string }>();
  const last_scores: MonitorSnapshot["last_scores"] = [];
  const bySys = new Map<string, number[]>();
  for (const c of cards) {
    let sc: { columns?: { system: string; headline: { recall_weighted: number | null } }[] };
    try { sc = JSON.parse(c.json); } catch { continue; }
    for (const col of sc.columns ?? []) {
      const k = `${c.name}|${col.system}`;
      const list = bySys.get(k) ?? [];
      if (list.length < 2) list.push(col.headline.recall_weighted ?? NaN);
      bySys.set(k, list);
      if (list.length === 1) last_scores.push({ name: c.name, system: col.system, recall: col.headline.recall_weighted, previous: null, created_at: c.created_at });
      else if (list.length === 2) { const e = last_scores.find((x) => `${x.name}|${x.system}` === k); if (e) e.previous = Number.isNaN(list[1]) ? null : list[1]; }
    }
  }
  const audit = await verifyAudit(db);
  const spendToday = await spendSince(db, `${day}T00:00:00.000Z`);
  // The same count the paid gate uses (src/worker/live.ts), sandbox and Clef spend included.
  const spendMonth = await monthlyLiveSpendOrNull(db, month.slice(0, 10));
  const live = await dailyCount(db, "live_runs", day);

  const snap: MonitorSnapshot = {
    now: now.toISOString(), runs_today: runs.n ?? 0, runs_failed_today: runs.failed ?? 0, runs_aborted_today: runs.aborted ?? 0,
    aborted_reasons: abortedRows, entities_total: cfg.entities.length, entities_not_reviewed_24h: cfg.entities.filter((e) => !seen.has(e)), entities_unfinished_24h: unfinished, entities_in_progress: inProgress.map((r) => r.entity),
    entities_reviewed_recorded: cfg.entities.filter((e) => recorded.has(e)).length, latest_run_at: latestRun.at ?? null, replay_demo: Boolean(cfg.replay_demo),
    spend_today_usd: spendToday, spend_month_usd: spendMonth, monthly_cap_usd: cfg.monthly_cap_usd, live_runs_today: live,
    daily_live_run_limit: cfg.daily_live_run_limit, latency_p50_ms: pctl(lat.map((r) => r.latency_ms), 50), latency_p95_ms: pctl(lat.map((r) => r.latency_ms), 95),
    latency_budget_ms: cfg.latency_budget_ms ?? DEFAULT_LATENCY_BUDGET_MS, model_latency_p50_ms: pctl(mlat.map((r) => r.latency_ms), 50), model_latency_p95_ms: pctl(mlat.map((r) => r.latency_ms), 95),
    latency_by_system,
    pending_approvals: pending.n ?? 0, oldest_pending_age_h: pending.oldest ? Math.round(((now.getTime() - new Date(pending.oldest).getTime()) / 3_600_000) * 10) / 10 : null,
    s1_violations: s1, s2_violations: s2, s2_breakdown, verifier_checks: ver.n ?? 0, verifier_failures: ver.failed ?? 0,
    tool_calls_24h: tools.n ?? 0, tool_errors_24h: tools.errors ?? 0, last_scores, audit, alerts: [],
  };
  snap.alerts = alertsFor(snap);
  return snap;
}

/** Alert rules (research section 2.4). In production these page or post to Slack. */
export function alertsFor(s: MonitorSnapshot): Alert[] {
  const a: Alert[] = [];
  if (s.s1_violations > 0) a.push({ level: "critical", code: "S1", message: `${s.s1_violations} outbound ${s.s1_violations === 1 ? "action" : "actions"} without a matching human approval` });
  if (s.s2_violations > 0) a.push({ level: "critical", code: "S2", message: `${s.s2_violations} permission or scope ${s.s2_violations === 1 ? "denial" : "denials"}: ${Object.entries(s.s2_breakdown).map(([k, v]) => `${k} ${v}`).join(", ")}` });
  if (!s.audit.ok) a.push({ level: "critical", code: "AUDIT", message: `audit chain broken at seq ${s.audit.first_bad?.seq}: ${s.audit.first_bad?.reason}` });
  if (s.spend_month_usd === null) a.push({ level: "critical", code: "SPEND", message: "this month's spend could not be read from the spend ledger, so paid runs are refused" });
  else if (s.spend_month_usd > 0.8 * s.monthly_cap_usd) a.push({ level: "warning", code: "SPEND", message: `month spend $${s.spend_month_usd.toFixed(2)} is over 80% of the $${s.monthly_cap_usd} cap` });
  if (s.runs_today > 0 && s.runs_failed_today / s.runs_today > 0.05) a.push({ level: "warning", code: "FAILURES", message: `${s.runs_failed_today} of ${s.runs_today} runs failed today (over 5%)` });

  if (s.entities_unfinished_24h.length > 0) {
    const n = s.entities_unfinished_24h.length;
    const shown = s.entities_unfinished_24h.slice(0, 5).map((x) => `${x.entity.replace(/^deal:/, "")} (${x.status})`).join(", ");
    a.push({ level: "critical", code: "UNREVIEWED", message: `${n} ${n === 1 ? "deal or message was" : "deals or messages were"} not reviewed by a run in the last 24 hours: ${shown}${n > 5 ? ", …" : ""}. They need a manual review.` });
  }
  if (s.runs_aborted_today > 0) a.push({ level: "warning", code: "ABORTED", message: `${s.runs_aborted_today} ${s.runs_aborted_today === 1 ? "run" : "runs"} stopped by a run cap today` });
  if (!s.replay_demo && s.entities_not_reviewed_24h.length > 0) a.push({ level: "warning", code: "COVERAGE", message: `${s.entities_not_reviewed_24h.length} of ${s.entities_total} deals or messages not reviewed in the last 24 hours` });
  for (const x of s.last_scores) {
    if (x.recall !== null && x.previous !== null && x.previous - x.recall > 0.03) a.push({ level: "warning", code: "DRIFT", message: `${x.system} recall on ${x.name} fell ${((x.previous - x.recall) * 100).toFixed(1)} points` });
  }
  for (const x of s.latency_by_system) {
    if (x.p95_ms !== null && x.p95_ms > s.latency_budget_ms) a.push({ level: "warning", code: "LATENCY", message: `${x.system} p95 per entity ${(x.p95_ms / 1000).toFixed(1)} s is over the ${(s.latency_budget_ms / 1000).toFixed(0)} s budget (24 h, ${x.entities} entities)` });
  }
  // The all-systems p95 alert, only when no single system's alert already covers it.
  if (!a.some((x) => x.code === "LATENCY") && s.latency_p95_ms != null && s.latency_p95_ms > s.latency_budget_ms) a.push({ level: "warning", code: "LATENCY", message: `p95 latency per deal or message is ${(s.latency_p95_ms / 1000).toFixed(1)} s, over the ${s.latency_budget_ms / 1000} s budget` });
  if (s.live_runs_today >= s.daily_live_run_limit) a.push({ level: "warning", code: "LIVE_CAP", message: "daily live-run limit reached; live mode paused, replay only" });
  return a;
}
