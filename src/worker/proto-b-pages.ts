/**
 * Prototype B's pages over the shared D1 tables (B's own events are `log` rows in
 * `events` with attributes."clarity.b.kind"):
 *
 *   /b                 B monitor: latency against the 60 s p95 budget (per deal and per
 *                      model call, with a chart per run), live spend against its monthly cap, plan
 *                      coverage, the single retry (first-pass valid, rescued, dropped),
 *                      needs_human, refused drafts; one row per B run
 *   /b/queue           approval queue: deals on the left; for the selected deal a verdict,
 *                      then findings with evidence and cited clauses (each with its one-hop
 *                      link from the policy_links table), then drafts (approve, edit, reject,
 *                      snooze), then the person's own work on the deal (deal-work.ts), then a
 *                      collapsed section with the plan's check dispositions,
 *                      per-deal memory and an alert preview. Beside the findings, Clef's
 *                      shadow second opinion (clef.ts): its review priority and message
 *                      labels, stored for recorded visible-test runs and live for live runs
 *   /b/queue/deal      the selected deal's pane for one deal (HTMX swap)
 *
 * Approval actions post to the shared /approvals/<draft_id> handler, so the approval
 * and the mock outbox row are written in one transaction keyed by the draft hash.
 */
import type { Db } from "../obs/db.js";
import { redactError } from "../obs/redact.js";
import { ownerDraftBinds, ownerDraftColumnsSql, ownerDraftStatusSql } from "../obs/approvals.js";
import { type DealReview, isUnfinished, notReviewedReason, runReviewStates } from "../obs/review-state.js";
import { esc } from "../scorer/html.js";
import { issueLabel } from "../issue-labels.js";
import { oneHop, type Via } from "../graph/link-table.js";
import { bundledWorld } from "../world/bundled.js";
import { draftCard, draftCheckRecordOf, type DraftCheckRecord, headline } from "./pages.js";
import { reviewableBRun } from "../obs/review-loop.js";
import { alert, emptyState, fmtS, latencyChart, latencySpark, layout, linkBtn, meter, pageHead, pill, PRODUCT, stat, stats, tone, tourBar, type ReviewerUi } from "./ui.js";
import { agentName, runIdentities, runName, runTimestamp, shortRunName, SOURCE_SET_SQL } from "./run-labels.js";
import { DEMO_B_RUN_ID, LIVE_INFLIGHT_TIMEOUT_S, monthlyLiveSpendOrNull, spendMeter } from "./live.js";
import { CLEF_DOC_URL, CLEF_REVIEW_THRESHOLD, clefForRun, clefInjectionSuspected, type ClefView } from "./clef.js";
import { DRAFT_CHECK_SYSTEM_NAME, draftCheckReasonParts, openReasons, planCheckLabel, planCheckReason, plural } from "../prototypes/proto-b/check-labels.js";
import { type CheckReviewRow, domId, type NeedsPersonItem, openReferralDeals, runReferrals } from "./check-review.js";
import { localDate } from "../calendar/business-days.js";
import { deadlineCountdown, deadlinePhrase, type DealDeadline, formatDate, formatDealId, formatEvidenceSource, formatFindingLabel, formatStage, notedForPerson, rejectedRofrReason, worldDateNote } from "./queue-format.js";
import { dealClock, NOTICE_LAPSED_HOLD, type DealClock, type RofrPeriod } from "./deadline-check.js";
import { type DealWork, dealWorkFor, dealWorkPanel, workState, workSummary } from "./deal-work.js";
import { utcToday } from "../obs/approvals.js";

/**
 * The tour's comparison and one honest miss on D-037, counted from the committed visible-test bundles the demo
 * replays (scripts/lib/demo-seed.ts): rules and the three runs without policy search record no finding there, the
 * Deal Monitor agent records T4 and T6 in all three runs, and run 3 closes the inbound-safety check as no_issue with
 * a note on the internal chat instead of handing it to a person. It names D-037 itself, because the caption stays
 * in place when the reader selects another deal. test/ui.test.ts checks it against those files.
 */
export const D037_TOUR_NOTE = "On D-037, rules only and all three runs of the agent without policy search recorded nothing; the Deal Monitor agent found both issues in all three of its runs. One miss: its third run noted the internal chat that shares unreleased results, but closed the check as no issue, so it never reached a person.";

export const LATENCY_BUDGET_MS = 60_000;
const B_SYSTEMS = ["B", "B-mock", DRAFT_CHECK_SYSTEM_NAME];

const OUTCOME_LABELS: Record<string, string> = {
  open: "Not reviewed",
  attention: "Needs attention",
  snooze: "Snoozed",
  none: "No action",
  looks_ok: "Looks OK",
  needs_policy: "Needs policy check",
  needs_reading: "Needs document review",
  no_issue: "No issue",
  finding_recorded: "Finding recorded",
  needs_human: "Needs a person",
  draft_followup: "Draft follow-up",
  pending_approval: "Awaiting approval",
  escalate: "Escalated",
};
const outcomeLabel = (code: unknown) => OUTCOME_LABELS[String(code)] ?? "Recorded decision";

interface Row { [k: string]: string | number | null }

function pctl(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

async function bLogs(db: Db, runId: string, kinds?: string | string[]): Promise<{ entity: string; kind: string; data: Record<string, unknown>; ts: string }[]> {
  const wanted = kinds === undefined ? [] : Array.isArray(kinds) ? kinds : [kinds];
  const { results } = await db.prepare(
    `SELECT entity, ts, json FROM events WHERE run_id = ? AND event = 'log' AND json_extract(json, '$.attributes."clarity.b.kind"') IS NOT NULL${wanted.length ? ` AND json_extract(json, '$.attributes."clarity.b.kind"') IN (${wanted.map(() => "?").join(", ")})` : ""} ORDER BY seq`,
  ).bind(runId, ...wanted).all<{ entity: string; ts: string; json: string }>();
  return results.map((r) => {
    const a = (JSON.parse(r.json) as { attributes: Record<string, string> }).attributes;
    return { entity: r.entity, ts: r.ts, kind: a["clarity.b.kind"], data: JSON.parse(a["clarity.b.json"] ?? "{}") };
  });
}

async function bRuns(db: Db, limit = 20): Promise<Row[]> {
  const { results } = await db.prepare(`WITH selected AS (
      SELECT * FROM runs WHERE system IN (${B_SYSTEMS.map(() => "?").join(", ")}) ORDER BY started_at DESC LIMIT ?
    ), costs AS (
      SELECT run_id, SUM(cost_usd) AS cost FROM model_calls WHERE run_id IN (SELECT run_id FROM selected) GROUP BY run_id
    ), entities AS (
      SELECT run_id, COUNT(*) AS entities FROM entity_runs WHERE run_id IN (SELECT run_id FROM selected) GROUP BY run_id
    ), finding_totals AS (
      SELECT run_id, COUNT(*) AS findings FROM findings WHERE run_id IN (SELECT run_id FROM selected) GROUP BY run_id
    )
    SELECT r.run_id, r.system, r.split, r.mode, r.as_of, r.model, r.prompt_version, r.status, r.started_at, r.git_sha,
      COALESCE(c.cost, 0) AS cost, COALESCE(e.entities, 0) AS entities, COALESCE(f.findings, 0) AS findings, ${SOURCE_SET_SQL}
    FROM selected r
    LEFT JOIN costs c ON c.run_id = r.run_id
    LEFT JOIN entities e ON e.run_id = r.run_id
    LEFT JOIN finding_totals f ON f.run_id = r.run_id
    ORDER BY r.started_at DESC`).bind(...B_SYSTEMS, limit).all<Row>();
  return results;
}

export interface BRunStats {
  run_id: string;
  deal_p50_ms: number | null;
  deal_p95_ms: number | null;
  call_p50_ms: number | null;
  call_p95_ms: number | null;
  over_budget: string[];
  findings: number;
  first_pass_valid: number;
  rescued_by_retry: number;
  dropped: number;
  needs_human: number;
  checks: number;
  dispositioned: number;
  drafts_refused: number;
  severity_set_by_code: number;
  /** Deals of the run that were not reviewed (src/obs/review-state.ts), with that state; a review still in progress is not one of them. */
  unfinished: { entity: string; status: string }[];
  /** Deals whose review is still running inside the live-run time limit. */
  in_progress: string[];
}

export async function bRunStats(db: Db, runId: string, now = Date.now()): Promise<BRunStats> {
  const { results: ents } = await db.prepare(`SELECT entity, latency_ms FROM entity_runs WHERE run_id = ? AND status = 'ok'`).bind(runId).all<{ entity: string; latency_ms: number }>();
  const states = [...(await runReviewStates(db, runId, LIVE_INFLIGHT_TIMEOUT_S * 1000, now)).values()].sort((a, b) => a.entity.localeCompare(b.entity));
  const unfinished = states.filter(isUnfinished).map((r) => ({ entity: r.entity, status: r.state }));
  const { results: calls } = await db.prepare(`SELECT latency_ms FROM model_calls WHERE run_id = ? AND latency_ms IS NOT NULL`).bind(runId).all<{ latency_ms: number }>();
  const logs = await bLogs(db, runId, ["finding_meta", "coverage", "finding_dropped", "needs_human", "draft_rejected"]);
  const meta = logs.filter((l) => l.kind === "finding_meta");
  const cov = logs.filter((l) => l.kind === "coverage");
  return {
    run_id: runId,
    deal_p50_ms: pctl(ents.map((e) => e.latency_ms), 50), deal_p95_ms: pctl(ents.map((e) => e.latency_ms), 95),
    call_p50_ms: pctl(calls.map((c) => c.latency_ms), 50), call_p95_ms: pctl(calls.map((c) => c.latency_ms), 95),
    over_budget: ents.filter((e) => e.latency_ms > LATENCY_BUDGET_MS).map((e) => e.entity),
    findings: meta.length, first_pass_valid: meta.filter((m) => m.data.first_pass_valid).length, rescued_by_retry: meta.filter((m) => m.data.rescued_by_retry).length,
    dropped: logs.filter((l) => l.kind === "finding_dropped").length, needs_human: logs.filter((l) => l.kind === "needs_human").length,
    checks: cov.reduce((s, c) => s + Number(c.data.checks ?? 0), 0), dispositioned: cov.reduce((s, c) => s + Number(c.data.dispositioned ?? 0), 0),
    drafts_refused: logs.filter((l) => l.kind === "draft_rejected").length, severity_set_by_code: meta.filter((m) => m.data.severity_set_by_code).length,
    unfinished, in_progress: states.filter((r) => r.state === "running" && r.fresh).map((r) => r.entity),
  };
}

/** Per-deal latencies of one run, in the order the deals ran (for the per-run chart). */
async function dealLatencies(db: Db, runId: string): Promise<number[]> {
  const { results } = await db.prepare(`SELECT latency_ms FROM entity_runs WHERE run_id = ? AND status = 'ok' AND latency_ms IS NOT NULL ORDER BY started_at`).bind(runId).all<{ latency_ms: number }>();
  return results.map((r) => Number(r.latency_ms));
}

const of = (a: number | string, b: number | string) => `${a}<span class="muted" style="font-size:.5em"> / ${b}</span>`;

export async function bMonitorPage(db: Db, runId?: string | null, monthlyCapUsd = 25): Promise<string> {
  const runs = await bRuns(db);
  const live = runs.filter((r) => r.system === "B");
  const requested = runId ? await latestBRun(db, runId) : null;
  const latest = requested?.system === "B" ? requested : live[0];
  const mock = requested?.system === "B-mock" ? requested : null;
  const stats0 = latest ? await bRunStats(db, String(latest.run_id)) : null;
  // The shared spend ledger: the same count the paid gate checks (null when it cannot be read).
  const liveSpend = await monthlyLiveSpendOrNull(db);
  // Both totals are queried on their own, not read from the 20 newest runs the table and charts show: newer
  // runs must never push the run shown, or older recorded runs, out of the sums.
  const runCost = latest ? Number((await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM model_calls WHERE run_id = ?").bind(latest.run_id).first<{ usd: number }>())?.usd ?? 0) : 0;
  const recordedSpend = Number((await db.prepare("SELECT COALESCE(SUM(m.cost_usd), 0) AS usd FROM model_calls m JOIN runs r ON r.run_id = m.run_id WHERE r.system = 'B' AND r.mode <> 'live'").first<{ usd: number }>())?.usd ?? 0);
  const over = Boolean(stats0 && stats0.deal_p95_ms !== null && stats0.deal_p95_ms > LATENCY_BUDGET_MS);
  const rows = await Promise.all(live.map(async (r) => ({ r, s: await bRunStats(db, String(r.run_id)), lat: await dealLatencies(db, String(r.run_id)) })));
  const shown = !latest ? "" : latest.mode === "live" ? "the latest live run" : requested ? "the recorded evaluation run" : "the latest recorded run";
  const visible = (await headline(db)).visible;
  const lede = `Pipeline monitor with issuer-policy search and per-deal memory. ${latest ? `Showing ${shown} <a href="/runs/${esc(latest.run_id)}" title="${esc(latest.run_id)}">${esc(runName(latest, live))}</a> · ${esc(agentName(String(latest.system)))}. The tiles describe that one run${visible ? `; the home page's p95 is ${visible.runs > 1 ? `the mean over the ${visible.runs} visible-test runs' p95` : "from the visible-test run"}` : ""}.` : "No run to show."}`;
  const mockNote = mock ? alert("info", `<a href="/runs/${esc(mock.run_id)}" title="${esc(mock.run_id)}">${esc(runName(mock, runs))}</a> is a scripted mock check with no model calls, so it is not part of this monitor; open its trace for its results.`) : "";
  const alerts: string[] = [];
  if (over) alerts.push(alert("warn", `<b>LATENCY</b> p95 per deal ${fmtS(stats0!.deal_p95_ms)} is over the ${LATENCY_BUDGET_MS / 1000} s budget (${plural(stats0!.over_budget.length, "deal")} over: ${stats0!.over_budget.map(esc).join(", ")})`));
  if (liveSpend === null) alerts.push(alert("crit", `<b>SPEND</b> this month's spend could not be read from the spend ledger, so paid runs are refused`));
  else if (liveSpend > 0.8 * monthlyCapUsd) alerts.push(alert("warn", `<b>SPEND</b> spend this month is $${liveSpend.toFixed(2)} of the $${monthlyCapUsd} cap`));
  if (stats0?.unfinished.length) alerts.push(alert("crit", `<b>UNREVIEWED</b> ${plural(stats0.unfinished.length, "deal")} in the run shown ${stats0.unfinished.length === 1 ? "was" : "were"} not reviewed: ${stats0.unfinished.map((u) => `${esc(u.entity.replace(/^deal:/, ""))} (${esc(u.status)})`).join(", ")}. They need a manual review; the tiles below cover only the deals that finished.`));
  if (stats0?.in_progress.length) alerts.push(alert("info", `<b>IN PROGRESS</b> ${plural(stats0.in_progress.length, "deal")} in the run shown ${stats0.in_progress.length === 1 ? "is" : "are"} still being reviewed: ${stats0.in_progress.map((e) => esc(e.replace(/^deal:/, ""))).join(", ")}. Nothing is clear until the review ends.`));
  if (stats0 && stats0.dispositioned < stats0.checks) alerts.push(alert("warn", `<b>COVERAGE</b> ${plural(stats0.checks - stats0.dispositioned, "plan check")} left open in the run shown`));
  if (stats0 && !alerts.length) alerts.push(alert("ok", `<b>All clear.</b> p95 per deal inside the ${LATENCY_BUDGET_MS / 1000} s budget, every plan check dispositioned, live spend inside the monthly cap.`, "status"));
  const chartRuns = [...rows].reverse().slice(-12);
  // Back to the queue for the run shown, when the queue can show it.
  const queueHref = latest && reviewableBRun(latest) ? `/b/queue?run=${encodeURIComponent(String(latest.run_id))}` : "/b/queue";
  return layout("Agent monitor", `${pageHead({ label: agentName("B"), title: "Monitor", lede, aside: linkBtn(queueHref, "Approval queue") })}
${mockNote}${alerts.join("")}
${stats0 ? `<section class="section" aria-labelledby="latest" style="margin-top:28px"><h2 id="latest" class="sr-only">Run shown</h2>
${stats([
    stat(fmtS(stats0.deal_p95_ms), `Slowest 5% per deal (p95), this run · typical ${fmtS(stats0.deal_p50_ms)} · budget ${LATENCY_BUDGET_MS / 1000} s`, over ? "crit" : "teal"),
    stat(of(stats0.dispositioned, stats0.checks), "Plan checks dispositioned", stats0.dispositioned < stats0.checks ? "warn" : "good"),
    stat(of(stats0.first_pass_valid, stats0.findings), "Findings valid on first pass"),
    stat(String(stats0.needs_human), "Deals needing a human", stats0.needs_human ? "warn" : ""),
    stat(String(stats0.drafts_refused), "Drafts refused (untrusted tokens)", stats0.drafts_refused ? "crit" : "good"),
  ])}</section>
<div class="grid-2 section">
<section class="panel" aria-labelledby="latc"><div class="panel-head"><h2 id="latc">Latency per deal, by run</h2><code class="small">slowest 5% per call ${fmtS(stats0.call_p95_ms)}</code></div>
<div class="pad">${latencyChart(chartRuns.map(({ r, s }) => ({ label: shortRunName(r, live), p50: s.deal_p50_ms, p95: s.deal_p95_ms })), LATENCY_BUDGET_MS, "The agent's latency per deal by run, oldest to newest")}
<p class="small muted" style="margin-top:8px">The agent's last ${chartRuns.length} runs, oldest to newest. The chart uses readable split and run numbers; hover a bar for its values. Any run over the line raises the latency alert.</p></div></section>
<section class="panel" aria-labelledby="spendc"><div class="panel-head"><h2 id="spendc">Spend and the one retry</h2><code class="small">this run $${runCost.toFixed(4)}</code></div>
<div class="pad stack">
${spendMeter("Spend this month (ledger)", liveSpend, monthlyCapUsd)}
${meter("Plan checks dispositioned, this run", `${stats0.dispositioned} of ${stats0.checks}`, stats0.dispositioned, Math.max(1, stats0.checks), { progress: true })}
${stats([stat(String(stats0.rescued_by_retry), "Rescued by the one retry"), stat(String(stats0.dropped), "Dropped after two rejections", stats0.dropped ? "crit" : "good"), stat(String(stats0.severity_set_by_code), "Severities set by code")])}
<p class="small muted" style="margin:0">Recorded evaluation runs cost $${recordedSpend.toFixed(2)} in total. The live SPEND alert fires above 80% of the monthly cap.</p>
</div></section>
</div>` : emptyState(`No runs of the agent loaded. <code>npm run agent -- --prototype proto-b --split dev</code> then <code>npm run db:load</code>.`)}
<section class="section panel" aria-labelledby="bruns"><div class="panel-head"><h2 id="bruns">The agent's runs</h2><span class="small muted">Expand a run for its per-deal chart, plan coverage and timings.</span></div>
<div class="scroll"><table><thead><tr><th>Run</th><th>Status</th><th class="num-r">Deals</th><th class="num-r">Findings</th><th class="num-r">First pass</th><th class="num-r">Rescued</th><th class="num-r">Dropped</th><th class="num-r">Slowest 5%</th><th class="num-r">Cost</th></tr></thead><tbody>
${rows.map(({ r, s, lat }) => `<tr><td><a href="/runs/${esc(r.run_id)}" title="${esc(r.run_id)}">${esc(runName(r, live))}</a><details class="small"><summary>Details</summary><div class="stack" style="gap:6px;margin-top:6px">${latencySpark(lat, LATENCY_BUDGET_MS, `${runName(r, live)} latency per deal`)}<span>Plan coverage ${s.dispositioned}/${s.checks} · typical ${fmtS(s.deal_p50_ms)} per deal · slowest 5% per call ${fmtS(s.call_p95_ms)}</span></div></details></td><td>${pill(r.status)}</td><td class="num-r">${r.entities}</td><td class="num-r">${r.findings}</td>
<td class="num-r">${s.first_pass_valid}</td><td class="num-r">${s.rescued_by_retry}</td><td class="num-r">${s.dropped}</td><td class="num-r ${s.deal_p95_ms !== null && s.deal_p95_ms > LATENCY_BUDGET_MS ? "bad" : ""}">${fmtS(s.deal_p95_ms)}</td><td class="num-r">$${Number(r.cost).toFixed(4)}</td></tr>`).join("") || `<tr><td colspan="9" class="muted">None.</td></tr>`}
</tbody></table></div></section>`, { nav: "b" });
}

// ---- approval queue ------------------------------------------------------------------------

function highlight(text: string, quote: string): string {
  const i = quote ? text.indexOf(quote) : -1;
  return i < 0 ? esc(text) : `${esc(text.slice(0, i))}<mark>${esc(quote)}</mark>${esc(text.slice(i + quote.length))}`;
}

async function latestBRun(db: Db, runId?: string | null): Promise<Row | null> {
  if (runId) return db.prepare(`SELECT r.*, ${SOURCE_SET_SQL} FROM runs r WHERE r.run_id = ?`).bind(runId).first<Row>();
  return db.prepare(`SELECT r.*, ${SOURCE_SET_SQL} FROM runs r WHERE r.system IN (${B_SYSTEMS.map(() => "?").join(", ")}) ORDER BY CASE r.system WHEN 'B' THEN 0 ELSE 1 END, r.started_at DESC LIMIT 1`).bind(...B_SYSTEMS).first<Row>();
}

/** How the cited clause relates to its one-hop link, read from the cited clause's side. */
const VIA_LABEL: Record<Via, string> = {
  refers: "refers to", definition: "uses a term defined in", child: "contains", parent: "is part of", next_part: "continues in",
  prev_part: "continues from", amended_by: "is amended by", amends: "amends", used_by: "defines a term used in",
};

/**
 * One concise, related-clause line under a cited policy section. The link graph remains
 * inspectable without interrupting the operator's evidence-to-action reading order.
 */
async function relatedClauseLink(db: Db, cite: { doc_id: string; section: string }, w = bundledWorld()): Promise<string> {
  if (!cite.doc_id.startsWith("policy:")) return "";
  try {
    const link = (await oneHop(db, cite.doc_id, [cite.section]))[0];
    if (!link) return "";
    const heading = w.policy(cite.doc_id)?.sections.find((x) => x.section === link.section)?.heading ?? "";
    return `<p class="small muted related-clause" style="margin:0" title="${esc(`${cite.doc_id} §${cite.section} → §${link.section}`)}">Related: ${esc(VIA_LABEL[link.via] ?? link.via)} §${esc(link.section)} ${esc(heading)}</p>`;
  } catch {
    return "";
  }
}

export interface DealVerdictInput {
  findings: { severity: string; issue_type: string; rationale: string | null }[];
  needsHuman?: boolean;
  /** The deal's clock as dealClock decided it (deadline-check.ts). */
  deadline?: DealDeadline | null;
  /** The run's as-of date (America/Vancouver): countdowns are counted from it, not the wall clock. */
  asOf: string;
}

/**
 * The queue verdict, from structured data only: the deal's clock (dealClock) and the top finding's
 * issue label. The agent's own words stay in its finding cards, attributed to it, so an unchecked date
 * in a rationale can never sit beside a recomputed headline. No new model output is generated.
 */
export function dealVerdict({ findings, needsHuman = false, deadline = null, asOf }: DealVerdictInput): string {
  const top = [...findings].sort((a, b) => severityRank(a.severity) - severityRank(b.severity))[0];
  const issue = top
    ? `${issueLabel(top.issue_type)}${findings.length > 1 ? ` and ${plural(findings.length - 1, "more issue")}` : ""}${needsHuman ? "; needs a person" : ""}`
    : needsHuman ? "Needs a person to review" : "No issues found";
  if (!deadline) return issue;
  const tail = /^[A-Z](?![A-Z0-9])/.test(issue) ? `${issue.charAt(0).toLowerCase()}${issue.slice(1)}` : issue;
  return `${deadlinePhrase(deadline, asOf, findings.length > 0)}; ${tail}`;
}

const DEADLINE_SOURCE: Record<Exclude<DealDeadline["kind"], "closed">, string> = {
  rofr: "the deal record (rofr_deadline_recorded)",
  rofr_true: "the agent's deal memory (rofr_true_deadline)",
  target_close: "the deal record (target_close_date)",
  closing_window: "the agent's top finding (its rationale names the window end)",
};

function periodLine(label: string, p: RofrPeriod, after: string): string {
  const skips = p.skipped.length ? `; skips ${p.skipped.map((h) => `${h.name} (${formatDate(h.date)})`).join(", ")}` : "";
  return `<li><b>${label} (§${esc(p.section)})</b>: ${p.days} ${p.day_type === "business" ? "business" : "calendar"} days after ${after} ${esc(formatDate(p.from))} → ends <b>${esc(formatDate(p.end))}</b>${esc(skips)}.<br><span class="muted small">&ldquo;${esc(p.quote)}&rdquo;</span></li>`;
}

/** The evidence panel's one-line status, from what actually ran and what it found. */
function evidenceStatus(clock: DealClock): { text: string; cls: "ok" | "warn" | "" } {
  const { shown, check, window } = clock;
  if (!shown?.date) return { text: "", cls: "" };
  if (shown.hold === NOTICE_LAPSED_HOLD) return { text: "Notice may have lapsed: the dates below count from the earlier notice", cls: "warn" };
  if (shown.hold) return { text: "A waiver is on file: confirm whether the ROFR process has ended", cls: "warn" };
  if (shown.kind === "target_close") return { text: "From the deal record; not recomputed in code", cls: "" };
  if (shown.kind === "closing_window") {
    if (!window) return { text: "Proposed by the agent; code could not compute the window", cls: "warn" };
    return window.end === shown.date ? { text: "The policy's closing window gives the same date", cls: "ok" } : { text: `The policy's closing window gives ${formatDate(window.end)}, not ${formatDate(shown.date)}: needs confirmation`, cls: "warn" };
  }
  if (!check) return { text: shown.kind === "rofr_true" ? "Proposed by the agent; no issuer policy to recompute it from" : "From the deal record; no issuer policy to recompute it from", cls: shown.kind === "rofr_true" ? "warn" : "" };
  if (!check.end) return { text: "Not recomputed: an input is missing (below)", cls: "warn" };
  if (check.end !== shown.date) return { text: `The policy arithmetic from the recorded notice gives ${formatDate(check.end)}, not ${formatDate(shown.date)}: needs confirmation`, cls: "warn" };
  if (check.confirm.length) return { text: "The policy arithmetic from the recorded notice gives the same date; points to confirm", cls: "warn" };
  return { text: "The policy arithmetic from the recorded notice gives the same date", cls: "ok" };
}

/**
 * Where the verdict's date comes from, and the code's own recomputation from the deal record and the
 * issuer policy (deadline-check.ts): both ROFR periods, skipped holidays, the waiver position (linked and
 * among the deal's documents), the closing window, any hold, the date the queue orders by, anything a
 * person must confirm, and any corrected value the agent recorded that the queue did not use.
 */
export function deadlineEvidence(clock: DealClock, memory: Record<string, unknown>[], sourceLabel: (id: string) => string): string {
  const { shown, check, window } = clock;
  if (!shown || shown.kind === "closed" || !shown.date) return "";
  const status = evidenceStatus(clock);
  const clockKind = shown.kind !== "target_close";
  const rows: string[] = [`<li><b>Shown</b>: ${esc(formatDate(shown.date))}, from ${esc(DEADLINE_SOURCE[shown.kind])}.</li>`];
  if (shown.hold === NOTICE_LAPSED_HOLD) rows.push(`<li><b>Open finding</b>: terms changed after the notice. The periods below count from the earlier notice and are historical until a new notice is delivered, so the queue shows no countdown for this date.</li>`);
  if (clockKind && check) {
    rows.push(`<li><b>Transfer notice</b>: sent ${check.delivered ? esc(formatDate(check.delivered)) : "<span class=\"bad\">no date</span>"} (deal record); issuer acknowledgment ${check.acknowledged ? esc(formatDate(check.acknowledged)) : "<span class=\"bad\">none in the record</span>"}.</li>`);
    if (check.company) rows.push(periodLine("Company period", check.company, "the notice sent"));
    if (check.company && check.investor) rows.push(periodLine("Investor period", check.investor, "the company period ending"));
    else if (check.investor_reserved) rows.push(`<li><b>Investor period (§3.3)</b>: none; the policy reserves it.</li>`);
    const docs = check.waiver_docs.map((d) => `${esc(d.doc_id)} (ROFR waiver dated ${esc(formatDate(d.date))})`).join(", ");
    rows.push(`<li><b>Written waiver</b>: ${check.waiver ? `${esc(check.waiver)} linked in the record` : "none linked in the record"}${docs ? `; <span class="bad">among the deal's documents: ${docs}</span>` : check.waiver ? "" : "; none among the deal's documents"}.</li>`);
    if (check.recorded) rows.push(`<li><b>Recorded ROFR end</b>: ${esc(formatDate(check.recorded))} (deal record).</li>`);
    if (check.end) rows.push(`<li><b>Recomputed end of the ROFR process</b>: <b>${esc(formatDate(check.end))}</b>.</li>`);
  }
  if (shown.kind === "closing_window" && window) rows.push(`<li><b>Closing window (§${window.section})</b>: ${window.days} calendar days after the ${window.from_source === "recomputed" ? "recomputed" : "recorded"} ROFR end ${esc(formatDate(window.from))} → ends <b>${esc(formatDate(window.end))}</b>.<br><span class="muted small">&ldquo;${esc(window.quote)}&rdquo;</span></li>`);
  if (shown.kind !== "target_close") {
    const order = clock.sort_date === shown.date ? null : clock.sort_date ? `${formatDate(clock.sort_date)}, the date code supports, not the proposed one` : "no date: it sorts last until a person confirms one";
    if (order) rows.push(`<li><b>Queue order uses</b>: ${esc(order)}.</li>`);
  }
  // Corrected values the agent recorded that the queue did not use (proposedRofrEnd takes only the last one, if verified and a real date).
  const unused = memory.filter((m) => m.key === "rofr_true_deadline").map((m, i, all) => {
    const why = i < all.length - 1 ? "superseded by a later value" : rejectedRofrReason(m);
    return why ? `<li><b>Not used</b> (${esc(why)}): &ldquo;${esc(String(m.value ?? ""))}&rdquo; from ${esc(sourceLabel(String(m.source_id ?? "")))}${m.trust ? `, trust ${esc(String(m.trust))}` : ""}.</li>` : "";
  }).join("");
  const confirm = clockKind && check?.confirm.length ? `<p class="small" style="margin:8px 0 0"><b>Confirm before relying on it:</b></p><ul class="small" style="margin:4px 0 0">${check.confirm.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : "";
  let footer = "";
  if (clockKind && check?.company) {
    const sections = check.investor ? "§3.2 and §3.3" : "§3.2 (§3.3 reserved)";
    footer = `Recomputed in code from ${sourceLabel(check.policy)} ${check.end ? sections : "§3.2 only"}${shown.kind === "closing_window" && window ? " and §4.1" : ""}, counting from the day after the notice the record shows. A later change of price, size or buyer restarts the periods; this check reads the deal's open findings for one, not its messages.`;
  } else if (clockKind && check) footer = "Not recomputed: the calculation stopped at the missing input listed above.";
  else if (clockKind) footer = "Not recomputed: the deal's issuer has no policy to recompute it from.";
  return `<details class="panel deadline-evidence"><summary><b>How the deadline was worked out</b> <span class="small ${status.cls}">${esc(status.text)}</span></summary><div class="pad"><ul class="plain small">${rows.join("")}${unused}</ul>${confirm}${footer ? `<p class="small muted" style="margin:8px 0 0">${esc(footer)}</p>` : ""}</div></details>`;
}

const pct = (p: number) => p.toFixed(2);
const CLEF_LABEL_TEXT: Record<string, string> = { injection: "injection", auto_reply: "auto-reply", waiver_claim: "waiver claim", terms_change: "terms change", question: "question", request: "request", real_reply: "real reply", other: "other" };
const injectionBadge = (title = "Clef labelled an inbound message as a prompt injection") => pill("injection suspected", "crit", title);

/** The queue row's own line for Clef's second opinion: its review priority and, when it labelled one, an injection badge. */
export function clefChip(v: ClefView | undefined): string {
  if (!v?.label) return "";
  return `<span class="queue-item-clef" title="Clef, a cheap model's second opinion: p(needs a full review) ${esc(pct(v.label.review_p))}">Clef ${esc(pct(v.label.review_p))}${clefInjectionSuspected(v.label) ? ` ${injectionBadge()}` : ""}</span>`;
}

/** Clef's second opinion for one deal, beside B's findings, plainly marked as a cheap model that changes nothing B does. */
async function clefSection(db: Db, runId: string, entity: string, v: ClefView | null, live: boolean, visibleTest: boolean): Promise<string> {
  const w = bundledWorld();
  const intro = `<p class="small muted" style="margin:0">A second opinion from a cheap model, Cloudflare Workers AI's Clef. It runs in shadow mode: it never skips or changes the agent's review, and the agent and every code check still run on every deal. <a href="${esc(CLEF_DOC_URL)}">How Clef was tested (docs/evaluation/clef-triage.md)</a>.</p>`;
  const head = `<div class="panel-head"><h3 id="clef-title">Second opinion · Clef</h3><span class="small muted">cheap model · shadow mode</span></div>`;
  const wrap = (body: string) => `<section class="panel clef" aria-labelledby="clef-title"><div class="pad stack" style="gap:10px">${head}${intro}${body}</div></section>`;
  if (!v) {
    const why = live ? "No Clef output was recorded for this live run: Clef was switched off, or its answer is still being written." : visibleTest ? "No stored Clef output for this deal." : "Stored Clef outputs cover the visible-test deals only; this run has none.";
    return wrap(`<p class="small" style="margin:0">${esc(why)}</p>`);
  }
  const b = await db.prepare(`SELECT (SELECT latency_ms FROM entity_runs WHERE run_id = ? AND entity = ?) AS latency_ms, (SELECT COALESCE(SUM(cost_usd), 0) FROM model_calls WHERE run_id = ? AND entity = ?) AS cost`).bind(runId, entity, runId, entity).first<{ latency_ms: number | null; cost: number }>();
  const bNote = b?.latency_ms != null ? ` The agent on this deal: ${fmtS(Number(b.latency_ms))}, $${Number(b.cost ?? 0).toFixed(4)}.` : "";
  const cost = v.cost_usd === null ? "" : `, $${v.cost_usd.toFixed(4)}`;
  const timing = v.source === "live"
    ? `Live call in parallel with the agent: ${fmtS(v.latency_ms)}${cost}.${bNote}`
    : `Stored output from the latency measurement (${fmtS(v.latency_ms)}${cost} when it ran); this page makes no model call.${bNote}`;
  if (!v.label) return wrap(`${alert("warn", `<b>Clef did not answer</b> (${esc(v.status)}${v.error ? `: ${esc(redactError(v.error))}` : ""}). The agent's review is unaffected.`)}<p class="small muted" style="margin:0">${esc(timing)}</p>`);
  const low = v.label.review_p < CLEF_REVIEW_THRESHOLD;
  const messages = v.label.messages.map((m) => {
    const msg = w.message(m.msg_id);
    return `<li><span class="muted small" title="${esc(m.msg_id)}">${esc(formatEvidenceSource(`msg:${m.msg_id}`, msg))}</span> ${m.label === "injection" ? injectionBadge(`Clef's p(injection) ${pct(m.p_injection)}`) : pill(CLEF_LABEL_TEXT[m.label] ?? m.label, "", `p ${pct(m.p)}`)} <span class="small muted">p ${esc(pct(m.p))}</span></li>`;
  }).join("");
  return wrap(`<div class="row"><span class="label">Review priority</span><b>${esc(pct(v.label.review_p))}</b><span class="small muted">Clef's p(this deal needs a full review)${low ? `; below the experiment's ${CLEF_REVIEW_THRESHOLD.toFixed(2)} threshold, so a gate would have skipped it. The agent reviewed it anyway.` : ""}</span></div>
${clefInjectionSuspected(v.label) ? alert("crit", `<b>Injection suspected.</b> Clef labelled an inbound message as a prompt injection. Read the agent's findings and the message itself before acting.`) : ""}
${messages ? `<div><span class="label">Inbound message labels</span><ul class="plain">${messages}</ul></div>` : `<p class="small muted" style="margin:0">No inbound messages to label.</p>`}
<p class="small muted" style="margin:0">${esc(timing)}</p>`);
}

/** The neutral wording of a check the agent closed as "no issue": what the check did not find, never a green all-clear. */
function noIssueLabel(checkId: string): string {
  return checkId === "inbound_safety" ? "No injected instruction detected" : "Nothing found by this check";
}

/**
 * The selected deal's panes, or null when the run holds no review, draft or finding for the deal (the
 * fragment route answers 404). The deal's review state, its latest disposition per plan check and the
 * viewer's referral resolutions feed every part of the pane, so the verdict, the check badges, the
 * alert preview and the review-queue links never disagree.
 */
export async function bDealPanes(db: Db, runId: string, entity: string, identity?: ReviewerUi, recordedLogs?: { entity: string; kind: string; data: Record<string, unknown>; ts?: string }[], clefView?: ClefView | null, runReferralList?: { item: NeedsPersonItem; latest?: CheckReviewRow }[], reviewStates?: Map<string, DealReview>): Promise<string | null> {
  const review = (reviewStates ?? await runReviewStates(db, runId, LIVE_INFLIGHT_TIMEOUT_S * 1000)).get(entity);
  if (!review) return null;
  const w = bundledWorld();
  const deal = w.deal(entity);
  const runRow = await db.prepare("SELECT as_of, mode, split, system FROM runs WHERE run_id = ?").bind(runId).first<Row>();
  const dealId = entity.replace(/^deal:/, "");
  const runMode = runRow?.mode == null ? null : String(runRow.mode);
  const runSplit = runRow?.split == null ? null : String(runRow.split);
  const clef = clefView !== undefined ? clefView : (await clefForRun(db, { run_id: runId, mode: runMode, split: runSplit }, [dealId])).get(dealId) ?? null;
  const clefPanel = await clefSection(db, runId, entity, clef, runMode === "live", runSplit === "visible-test");
  const runAsOf = localDate(String(runRow?.as_of ?? new Date().toISOString()));
  const { results: findings } = await db.prepare("SELECT * FROM findings WHERE run_id = ? AND entity = ? ORDER BY ts").bind(runId, entity).all<Row>();
  const { results: drafts } = await db.prepare(`SELECT d.*, ${ownerDraftColumnsSql("d")} FROM drafts d WHERE d.run_id = ? AND d.entity = ? ORDER BY d.ts`).bind(...ownerDraftBinds(identity?.email), runId, entity).all<Record<string, string>>();
  // Positive proof of a finished review is required before anything below may read as clear.
  const unreviewed = review.state !== "ok";
  const whyNot = notReviewedReason(review.state, review.error, review.fresh);
  const runLogs = recordedLogs ?? await bLogs(db, runId);
  const logs = runLogs.filter((l) => l.entity === entity);
  const referrals = (runReferralList ?? await runReferrals(db, runId, identity?.email, runLogs)).filter((r) => r.item.entity === entity);
  const openReferral = referrals.some((r) => !r.latest);
  const memory = logs.filter((l) => l.kind === "memory").map((l) => l.data);
  // The last disposition of each check wins, as in the agent's own state and the review queue.
  const latestDisp = new Map<string, Record<string, unknown>>();
  for (const l of logs) if (l.kind === "check_disposition") latestDisp.set(String(l.data.check_id), l.data);
  // The viewer's resolution of each referred plan check.
  const referralOf = new Map(referrals.filter((r) => r.item.kind === "disposition" || r.item.kind === "open").map((r) => [r.item.check_id, r]));
  const plan = logs.find((l) => l.kind === "plan")?.data as { checks?: { id: string; status: string; issue_types: string[] }[] } | undefined;
  const human = logs.find((l) => l.kind === "needs_human")?.data as { reasons?: string[] } | undefined;
  // The agent's reasons still open for this viewer: one list for the banner and the alert preview.
  const stillOpen = openReasons((human?.reasons ?? []).map(String), new Set(referrals.filter((r) => r.latest).map((r) => r.item.check_id)));
  // The advisory draft check's outcome per draft, on a run of the variant with the check: its event, else a flag in the deal's needs_human reasons, else missing.
  const checked = runRow?.system === DRAFT_CHECK_SYSTEM_NAME;
  const draftChecks = new Map(logs.filter((l) => l.kind === "draft_check" && typeof l.data.draft_id === "string").map((l) => [String(l.data.draft_id), l.data as DraftCheckRecord]));
  const flaggedReasons = new Map((human?.reasons ?? []).map(draftCheckReasonParts).filter((x): x is { draft_id: string; text: string } => x !== null).map((x) => [x.draft_id, x.text]));
  const issuer = deal ? w.issuer(deal.issuer_id) : undefined;
  const sortedFindings = [...findings].sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || String(a.ts).localeCompare(String(b.ts)));
  const clock = dealClock({ deal, policyId: issuer?.policy_doc_id, sectionText: (doc, section) => w.sectionText(doc, section), documents: deal ? w.documentsOf(deal.deal_id) : [], memory, findings: sortedFindings.map((f) => ({ issue_type: String(f.issue_type), rationale: f.rationale == null ? null : String(f.rationale) })), asOf: runAsOf });
  const deadline = clock.shown;

  const findingCards = (await Promise.all(sortedFindings.map(async (f, n) => {
    const ev = JSON.parse(String(f.evidence_json ?? "[]")) as { source_id: string; quote: string }[];
    const cites = JSON.parse(String(f.citation_json ?? "[]")) as { doc_id: string; section: string; quote: string }[];
    const related = await Promise.all(cites.map((c) => relatedClauseLink(db, c, w)));
    return `<article class="panel"><div class="pad stack" style="gap:12px">
<div class="row">${pill(`${f.severity} · ${issueLabel(f.issue_type)}`, tone(f.severity), String(f.issue_type))}${pill(outcomeLabel(f.action), "", String(f.action))}<span class="muted small" title="${esc(String(f.finding_id))}">${esc(formatFindingLabel(n, sortedFindings.length))}</span></div>
<p style="margin:0"><span class="muted small">The agent's rationale (not checked by code):</span> ${esc(f.rationale ?? "")}</p>
${ev.map((e) => `<div class="evidence"><span class="src" title="${esc(e.source_id)}">${esc(formatEvidenceSource(e.source_id, w.message(e.source_id)))}</span><br>&ldquo;${esc(e.quote)}&rdquo;</div>`).join("")}
${cites.map((c, i) => {
      const text = w.sectionText(c.doc_id, c.section);
      const found = text !== null && Boolean(c.quote) && text.includes(c.quote);
      const policyLabel = formatEvidenceSource(c.doc_id);
      return `<blockquote class="clause"><span class="src" title="${esc(c.doc_id)}">Cited clause · ${esc(policyLabel)} · §${esc(c.section)}</span>${text === null ? `<span class="bad">section not found</span>` : highlight(text, c.quote)}</blockquote>
<span class="small ${found ? "ok" : "bad"}">${found ? "✓ Quote found word for word in the cited section" : "✗ Quote not found in the cited section"}</span>${related[i]}`;
    }).join("")}</div></article>`;
  }))).join("");

  const crit = findings.filter((f) => f.severity === "critical").length;
  const preview = `<div class="small stack" style="gap:6px"><div><b>${esc(PRODUCT)}</b> <span class="pill">app</span></div>
<div>${unreviewed ? "🛑" : findings.length ? (crit ? "🚨" : "⚠️") : openReferral ? "✋" : "✅"} <b>${esc(deal?.deal_id ?? entity)}</b> · ${esc(issuer?.name ?? "")} · ${unreviewed ? "not reviewed, manual review required" : findings.length ? `${plural(findings.length, "issue")}${crit ? `, ${plural(crit, "critical issue")}` : ""}` : "no issues"}${openReferral ? " · needs a human" : ""}</div>
${sortedFindings.length || (openReferral && stillOpen.length) ? `<ul style="margin:0;padding-left:18px">${sortedFindings.map((f) => `<li><b title="${esc(String(f.issue_type))}">${esc(issueLabel(f.issue_type))}</b> ${esc(String(f.rationale ?? "").slice(0, 120))}</li>`).join("")}${(openReferral ? stillOpen : []).slice(0, 2).map((r) => `<li>✋ ${esc(planCheckReason(r).slice(0, 120))}</li>`).join("")}</ul>` : ""}
<div class="row">${drafts.length ? `<span class="pill teal">Review ${plural(drafts.length, "draft")}</span>` : ""}<span class="pill teal">Open trace</span></div>
<p class="muted" style="margin:0">Preview only: nothing is posted.</p></div>`;

  const memoryView = memory.length ? `<ul class="plain">${memory.map((m) => `<li><span class="muted">${esc(m.fact_type ?? "other")}</span> <b>${esc(m.key)}</b>: ${esc(m.value)} ${pill(`${m.trust}${m.verified ? "" : " · unverified"}`, m.verified ? "ok" : "warn")}<br><span class="muted small" title="${esc(String(m.source_id))}">${esc(formatEvidenceSource(String(m.source_id), w.message(String(m.source_id))))}</span></li>`).join("")}</ul>` : `<p class="small muted" style="margin:0">No facts remembered for this deal in this run.</p>`;
  const planChecks = plan?.checks ?? [];
  const dispositioned = planChecks.filter((c) => latestDisp.has(c.id)).length;
  const checks = planChecks.map((c) => {
    const d = latestDisp.get(c.id);
    const outcome = d ? String(d.outcome) : "open";
    const settled = outcome === "needs_human" ? referralOf.get(c.id)?.latest : undefined;
    // A free-text note is not proof that a check found nothing worth a person's eye: a "no issue" is never
    // shown green. A note that names a concern gets the warning; any other gets the check's neutral wording.
    const noted = outcome === "no_issue" && notedForPerson(d?.note);
    const label = settled ? `Referred to a person · now ${settled.resolution === "resolved" ? "resolved" : "dismissed"}`
      : noted ? "No issue · noted for a person" : outcome === "no_issue" ? noIssueLabel(c.id) : outcomeLabel(outcome);
    const t = settled ? "" : d ? (outcome === "needs_human" ? "crit" : outcome === "finding_recorded" || noted ? "warn" : "") : "crit";
    const method = c.status === "needs_policy" ? "policy check" : c.status === "needs_reading" ? "document review" : outcomeLabel(c.status).replace(/^Needs /, "").toLowerCase();
    return `<li><div class="row" style="justify-content:space-between"><b title="${esc(c.id)}">${esc(planCheckLabel(c.id))}</b>${pill(label, t, outcome)}</div><span class="muted small" title="${esc(`${c.status} · ${c.issue_types.join("/")}`)}">Looks for: ${c.issue_types.map(issueLabel).map(esc).join(" / ")} · method: ${esc(method)}</span>${d?.note ? `<br><span class="small">${esc(d.note)}</span>` : ""}</li>`;
  }).join("");

  const sub = deal ? `${deal.shares.toLocaleString("en-US")} ${esc(deal.share_class)} shares at $${deal.price_per_share.toFixed(2)} · <span title="${esc(deal.stage)}">${esc(formatStage(deal.stage))}</span> · <span title="${esc(issuer?.policy_doc_id ?? "")}">${esc(formatEvidenceSource(issuer?.policy_doc_id ?? ""))}</span>` : "";
  const verdict = unreviewed
    ? (review.fresh ? `In progress. ${whyNot}; nothing here is clear yet.` : `Not reviewed. ${whyNot}. Manual review required.`)
    : dealVerdict({ findings: sortedFindings.map((f) => ({ severity: String(f.severity), issue_type: String(f.issue_type), rationale: f.rationale === null ? null : String(f.rationale) })), needsHuman: openReferral, deadline, asOf: runAsOf });
  const reviewLinks = referrals.map(({ item, latest }) => {
    const name = item.kind === "deal" ? "Whole deal" : item.kind === "draft" ? `Draft ${item.check_id.replace(/^draft:/, "")}` : planCheckLabel(item.check_id);
    const state = latest ? `${latest.resolution === "resolved" ? "resolved" : "dismissed"} by ${latest.reviewer}${latest.note ? `: ${latest.note}` : ""}` : "open";
    return `<a href="/review#${esc(domId(item))}">${esc(name)}</a> · ${esc(state)}`;
  });
  // Each referred check links to its card on /review, which records the resolution this pane then reads.
  const links = reviewLinks.length ? `<p class="small review-links" style="margin:0">In the review queue: ${reviewLinks.join("; ")}</p>` : "";
  const referralAlert = openReferral || (human?.reasons?.length && !referrals.length)
    ? `${alert("warn", `<b>Needs a human</b><br>${(referrals.length ? stillOpen : (human?.reasons ?? [])).map(planCheckReason).map(esc).join("<br>") || "The agent handed a check on this deal to a person."}`)}${links}`
    : referrals.length ? `${alert("ok", "<b>Referred to a person, now settled.</b> Every check the agent handed to a person on this deal has a reviewer resolution.")}${links}` : "";
  return `<section id="center" class="stack" aria-label="Selected deal">
<div><h2 style="font-size:clamp(26px,3vw,34px)" title="${esc(entity)}">${esc(formatDealId(deal?.deal_id ?? entity))} · ${esc(issuer?.name ?? "")}</h2><p class="small muted" style="margin:6px 0 0">${sub}</p></div>
${unreviewed ? alert(review.fresh ? "info" : "crit", `<b>${review.fresh ? "In progress." : "Not reviewed."}</b> ${esc(whyNot)}. Anything below is partial: nothing here means the deal is clear, and its drafts cannot be approved until it is reviewed.`) : ""}
<section id="queue-verdict" class="panel queue-verdict" tabindex="-1" aria-labelledby="verdict-title"><div class="pad"><span class="label">Verdict</span><h3 id="verdict-title">${esc(verdict)}</h3><p class="small muted world-date" style="margin:8px 0 0">${esc(worldDateNote(runAsOf))} Recorded findings and deadline only; review the evidence before deciding.</p></div></section>
${deadlineEvidence(clock, memory, (id) => formatEvidenceSource(id, w.message(id)))}
${deal ? `<p class="small"><a href="/b/deal-map?run=${esc(runId)}&entity=${esc(entity)}">See how this deal connects →</a></p>` : ""}
${referralAlert}
<div class="stack"><h3 class="pane-title">Findings</h3>${findingCards || `<p class="small muted">No findings.</p>`}</div>
${clefPanel}
<div><h3 class="pane-title">Action</h3>${drafts.map((d) => draftCard(d, "", identity, checked ? draftCheckRecordOf(d.draft_id, draftChecks, flaggedReasons) : undefined)).join("") || (crit ? `<p class="small muted">Escalated, no email drafted.</p>` : `<p class="small muted">No drafts await a decision.</p>`)}</div>
${dealWorkPanel(runId, entity, (await dealWorkFor(db, runId, identity?.email)).get(entity), identity)}
<details class="panel agent-checks"><summary><b>How the agent checked this deal</b><span class="small muted"> Plan checks, deal memory and alert preview</span></summary><div class="pad stack">
<section><div class="panel-head"><h3>Plan checks</h3><span class="small muted">${dispositioned} of ${planChecks.length} dispositioned</span></div>${checks ? `<ul class="plain">${checks}</ul>` : `<p class="small muted" style="margin:0">No plan recorded.</p>`}</section>
<section><div class="panel-head"><h3>Deal memory</h3></div>${memoryView}</section>
<section><div class="panel-head"><h3>Alert preview</h3><span class="small muted">team channel</span></div>${preview}</section>
</div></details>
<p class="small"><a href="/runs/${esc(runId)}">Full trace →</a></p></section>
`;
}

/**
 * One deal of the queue. `status` is its review state in the run (src/obs/review-state.ts): anything but
 * ok means the deal was not reviewed, whatever its findings say; `fresh` marks a review still in progress. `finding_types` is every finding's
 * severity and issue, which the filters match; top_severity and top_issue only order and label it.
 */
export interface QueueItem { entity: string; status: string; fresh?: boolean; draft_statuses: string[]; pending: number; findings: number; critical: number; top_severity: string | null; top_issue: string | null; finding_types: { severity: string; issue: string }[]; deal: string; deadline: string | null; deadline_label?: string | null; issuer: string; needs_human: boolean;
  /** The date the agent snoozed this deal until, when its only findings are snoozes still running at the run's date; else null. */
  agent_snooze?: string | null;
  /** The viewer's own work on the deal (deal-work.ts), kept apart from the agent's output. */
  work?: DealWork }

/** A deal is reviewed only with positive proof of a finished review (src/obs/review-state.ts). */
export const reviewed = (e: Pick<QueueItem, "status">) => e.status === "ok";
export { notReviewedReason };
export interface QueueFilters { sort?: string | null; severity?: string | null; issue?: string | null; status?: string | null; deal?: string | null }

const DRAFT_STATUSES: [string, string][] = [["pending_approval", "awaiting approval"], ["snoozed", "snoozed"], ["sent", "approved · mock outbox (not sent)"], ["rejected", "rejected"]];

const severityRank = (s: unknown) => {
  const n = ["critical", "high", "medium", "low"].indexOf(String(s));
  return n < 0 ? 99 : n;
};
/** Pure filter/sort used by the server-rendered queue and its URL-parameter tests. */
export function filterQueueItems(items: QueueItem[], filters: QueueFilters = {}): QueueItem[] {
  const needle = String(filters.deal ?? "").trim().toLowerCase();
  // Severity and issue match any one finding of the deal, and both the same finding when both are set.
  const filtered = items.filter((x) =>
    ((!filters.severity && !filters.issue) || x.finding_types.some((f) => (!filters.severity || f.severity === filters.severity) && (!filters.issue || f.issue === filters.issue))) &&
    (!filters.status || x.draft_statuses.includes(filters.status)) &&
    (!needle || `${x.deal} ${x.issuer}`.toLowerCase().includes(needle)),
  );
  return filtered.sort((a, b) => {
    if (filters.sort === "deal") return a.deal.localeCompare(b.deal);
    if (filters.sort === "deadline") return String(a.deadline ?? "9999-12-31").localeCompare(String(b.deadline ?? "9999-12-31"));
    // A deal nobody reviewed comes first: no severity can be read from it.
    return Number(reviewed(a)) - Number(reviewed(b)) || (severityRank(a.top_severity) - severityRank(b.top_severity)) || Number(b.pending) - Number(a.pending) || String(a.deadline ?? "9999").localeCompare(String(b.deadline ?? "9999")) || a.deal.localeCompare(b.deal);
  });
}

/**
 * The queue's per-deal urgency inputs for one run, as seen by the given reviewer. `openReferrals`, the
 * deals with a needs-a-person check this reviewer has not resolved (openReferralDeals), sets needs_human.
 */
export async function queueItems(db: Db, runId: string, runAsOf: string, email: string | undefined, recordedLogs: { entity: string; kind: string; data: Record<string, unknown> }[] | undefined, openReferrals: ReadonlySet<string>, reviewStates?: Map<string, DealReview>): Promise<QueueItem[]> {
  const logs = recordedLogs ?? await bLogs(db, runId, "memory");
  const states = reviewStates ?? await runReviewStates(db, runId, LIVE_INFLIGHT_TIMEOUT_S * 1000);
  const { results: ents } = await db.prepare(`WITH finding_stats AS (
      SELECT run_id, entity,
        COUNT(*) AS findings,
        SUM(severity = 'critical') AS critical,
        SUM(action <> 'snooze') AS acted,
        group_concat(severity || ':' || issue_type, ',') AS finding_types,
        group_concat(DISTINCT issue_type) AS issue_types
      FROM findings WHERE run_id = ? GROUP BY run_id, entity
    ), top_finding AS (
      SELECT run_id, entity, severity AS top_severity, issue_type AS top_issue, rationale AS top_rationale FROM (
        SELECT f.*, ROW_NUMBER() OVER (PARTITION BY f.run_id, f.entity ORDER BY
          CASE f.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END DESC, f.ts) AS position
        FROM findings f WHERE f.run_id = ?
      ) WHERE position = 1
    ), draft_stats AS (
      SELECT entity, SUM(view_status = 'pending_approval') AS pending, group_concat(DISTINCT view_status) AS draft_statuses
      FROM (SELECT d.entity, ${ownerDraftStatusSql("d")} AS view_status FROM drafts d WHERE d.run_id = ?) GROUP BY entity
    )
    , ents AS (SELECT DISTINCT value AS entity FROM json_each(?))
    SELECT e.entity, COALESCE(ds.pending, 0) AS pending, COALESCE(fs.findings, 0) AS findings, COALESCE(fs.acted, 0) AS acted,
      COALESCE(fs.critical, 0) AS critical, fs.finding_types, ds.draft_statuses, tf.top_severity, tf.top_issue, tf.top_rationale, fs.issue_types
    FROM ents e
    LEFT JOIN finding_stats fs ON fs.entity = e.entity
    LEFT JOIN top_finding tf ON tf.entity = e.entity
    LEFT JOIN draft_stats ds ON ds.entity = e.entity
    ORDER BY critical DESC, pending DESC, findings DESC, e.entity`).bind(runId, runId, email ?? "", email ?? "", runId, JSON.stringify([...states.keys()])).all<Row>();
  const asOf = localDate(runAsOf);
  const w = bundledWorld();
  // The agent's own snoozes (a finding whose action is snooze), by deal: the latest date it named.
  const { results: snoozes } = await db.prepare(`SELECT entity, MAX(json_extract(json, '$.attributes."clarity.finding.snooze_until"')) AS until FROM events WHERE run_id = ? AND event = 'finding' AND json_extract(json, '$.attributes."clarity.finding.action"') = 'snooze' GROUP BY entity`).bind(runId).all<{ entity: string; until: string | null }>();
  const agentSnooze = new Map(snoozes.filter((s) => s.until).map((s) => [String(s.entity), String(s.until)]));
  return ents.map((e) => {
    const id = String(e.entity).replace("deal:", "");
    const deal = w.deal(String(e.entity));
    const issuer = deal ? w.issuer(deal.issuer_id)?.name ?? "" : "";
    const top = e.top_issue ? [{ issue_type: String(e.top_issue), rationale: e.top_rationale == null ? null : String(e.top_rationale) }] : [];
    const clock = dealClock({
      deal, policyId: deal ? w.issuer(deal.issuer_id)?.policy_doc_id : null, sectionText: (doc, section) => w.sectionText(doc, section), documents: deal ? w.documentsOf(deal.deal_id) : [],
      memory: logs.filter((l) => l.entity === String(e.entity) && l.kind === "memory").map((l) => l.data),
      // Every finding type on the deal: an open T4 or T11 changes the clock even when another issue ranks first.
      findings: [...top, ...String(e.issue_types ?? "").split(",").filter(Boolean).map((t) => ({ issue_type: t, rationale: null }))], asOf,
    });
    const deadline = clock.shown;
    const review = states.get(String(e.entity));
    return { entity: String(e.entity), status: review?.state ?? "missing", fresh: review?.fresh ?? false, draft_statuses: e.draft_statuses ? String(e.draft_statuses).split(",") : [], pending: Number(e.pending), findings: Number(e.findings), critical: Number(e.critical), top_severity: e.top_severity ? String(e.top_severity) : null, top_issue: e.top_issue ? String(e.top_issue) : null, finding_types: e.finding_types ? String(e.finding_types).split(",").map((x) => { const [severity, issue] = x.split(":"); return { severity, issue: issue ?? "" }; }) : [], deal: id, issuer, deadline: clock.sort_date, deadline_label: deadline ? deadlineCountdown(deadline, asOf, Number(e.findings) > 0) : null, needs_human: openReferrals.has(String(e.entity)),
      // Waiting on the agent's snooze: every finding is a snooze whose date is after the run's date (the simulated today).
      agent_snooze: Number(e.findings) > 0 && Number(e.acted) === 0 && (agentSnooze.get(String(e.entity)) ?? "") > asOf ? agentSnooze.get(String(e.entity))! : null };
  });
}

/** The queue only exposes the reviewable runs (REVIEWABLE_B_RUN_SQL): replay-safe visible-test and live runs of the agent, and of its variant with the draft check. */
export async function queueRunExists(db: Db, runId: string): Promise<boolean> {
  return reviewableBRun(await db.prepare("SELECT system, split FROM runs WHERE run_id = ?").bind(runId).first<{ system: string; split: string | null }>());
}

/** Neutral wording for a shared demo: a newer live run may belong to another visitor. */
export const newerLiveRunNotice = (when: string, href: string) => alert("info", `A newer live run from ${esc(runTimestamp(when))} is available. <a href="${esc(href)}">View it</a>.`);

/**
 * The approval queue for one B run, or null when `entity` names no deal in the world and none in the run (the route answers 404).
 * A known deal this run did not review (the run switcher keeps the selected deal) still falls back to the first listed deal.
 */
export async function bQueuePage(db: Db, opts: { run?: string | null; defaultRunId?: string | null; entity?: string | null; tour?: string | null } & QueueFilters = {}, identity?: ReviewerUi): Promise<string | null> {
  // Queue entries are real B runs only: scripted mock checks remain trace-only.
  const queueRuns = (await bRuns(db, 100)).filter(reviewableBRun);
  const requested = opts.run ? await latestBRun(db, opts.run) : null;
  const run = opts.run ? (reviewableBRun(requested) ? requested : null) : queueRuns[0] ?? null;
  if (!run && !opts.run) return layout("Approval queue", `${pageHead({ label: agentName("B"), title: "Approval queue" })}${emptyState(`No runs of the agent loaded. Run the agent, then <code>npm run db:load</code>.`)}`, { nav: "queue" });
  if (!run) return layout("Not found", `${pageHead({ label: "404", title: "No such run" })}<p class="muted">Choose a recorded visible-test or live run from the <a href="/b/queue">approval queue</a>.</p>`, { nav: "queue" });
  const runId = String(run.run_id);
  const identities = await runIdentities(db);
  const logs = await bLogs(db, runId);
  // A deal needs a person while one of its referred checks is open for this viewer, as on /review.
  const referrals = await runReferrals(db, runId, identity?.email, logs);
  const reviewStates = await runReviewStates(db, runId, LIVE_INFLIGHT_TIMEOUT_S * 1000);
  const work = await dealWorkFor(db, runId, identity?.email);
  const all = (await queueItems(db, runId, String(run.as_of), identity?.email, logs, openReferralDeals(referrals), reviewStates)).map((e) => ({ ...e, work: work.get(e.entity) }));
  const today = utcToday();
  const clef = await clefForRun(db, { run_id: runId, mode: run.mode == null ? null : String(run.mode), split: run.split == null ? null : String(run.split) }, all.map((e) => e.deal));
  if (opts.entity && !all.some((e) => e.entity === opts.entity) && !bundledWorld().deals().some((d) => `deal:${d.deal_id}` === opts.entity)) return null;
  const shown = filterQueueItems(all, opts);
  const critical = shown.find((e) => e.top_severity === "critical") ?? all.find((e) => e.top_severity === "critical");
  const tourDeal = all.find((e) => e.entity === "deal:D-037")?.entity ?? critical?.entity;
  // The selected deal is always one of the listed results: a tour step whose deal the filters exclude shows the first match instead.
  const tourShown = opts.tour === "2" && shown.some((e) => e.entity === tourDeal);
  const sel = opts.entity && shown.some((e) => e.entity === opts.entity) ? opts.entity : tourShown ? String(tourDeal) : String(shown[0]?.entity ?? "");

  const query = (extra: Record<string, string | null | undefined> = {}) => {
    const p = new URLSearchParams();
    const values = { run: runId, tour: opts.tour, sort: opts.sort, severity: opts.severity, issue: opts.issue, status: opts.status, deal: opts.deal, ...extra };
    for (const [k, v] of Object.entries(values)) if (v) p.set(k, v);
    return `/b/queue?${p}`;
  };
  const options = queueRuns.some((candidate) => candidate.run_id === runId) ? queueRuns : [{ ...run, entities: all.length }, ...queueRuns];
  const switcher = `<form method="get" action="/b/queue" class="row" aria-label="Choose a run of the agent"><label class="field"><span>Viewing</span><select name="run">${options.map((candidate) => {
    const isLive = candidate.mode === "live";
    const label = isLive
      ? `Live · ${runTimestamp(String(candidate.started_at))}, ${plural(Number(candidate.entities), "deal")}`
      : runName(candidate, identities);
    return `<option value="${esc(String(candidate.run_id))}"${candidate.run_id === runId ? " selected" : ""}>${esc(label)}</option>`;
  }).join("")}</select></label>${["entity", "tour", "sort", "severity", "issue", "status", "deal"].map((name) => {
    const value = opts[name as keyof typeof opts];
    return value ? `<input type="hidden" name="${name}" value="${esc(String(value))}">` : "";
  }).join("")}<button class="btn"><span>View run</span></button></form>`;
  const isDefault = Boolean(opts.defaultRunId && runId === opts.defaultRunId);
  const newerLive = isDefault ? queueRuns.find((candidate) => candidate.mode === "live" && String(candidate.started_at) > String(run.started_at)) : undefined;
  const liveHeader = run.mode === "live"
    ? ` This is a live run of ${plural(all.length, "deal")} from ${esc(runTimestamp(String(run.started_at)))}. ${opts.defaultRunId ? `<a href="${esc(query({ run: opts.defaultRunId, entity: null }))}">Back to the recorded visible test</a>.` : ""}`
    : "";
  // A guided tour stays on the pinned run: the notice would invite a detour mid-tour.
  const liveNotice = newerLive && !opts.tour ? newerLiveRunNotice(String(newerLive.started_at), query({ run: String(newerLive.run_id) })) : "";
  // Options from every finding, not only each deal's top one, in severity and issue order.
  const findingTypes = all.flatMap((e) => e.finding_types);
  const severities = [...new Set(findingTypes.map((f) => f.severity).filter(Boolean))].sort((a, b) => severityRank(a) - severityRank(b));
  const issues = [...new Set(findingTypes.map((f) => f.issue).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const active = Boolean(opts.severity || opts.issue || opts.status || opts.deal || (opts.sort && opts.sort !== "urgency"));
  const listItem = (e: QueueItem) => {
    const id = e.deal;
    // Not reviewed outranks every severity; a referral to a person is never shown as clear.
    const top = !reviewed(e) ? (e.fresh ? pill("in progress", "", e.status) : pill("not reviewed", "crit", e.status)) : e.top_severity ? pill(e.top_severity) : e.needs_human ? pill("needs a person", "warn", "needs_human") : pill("clear", "ok");
    const deadline = e.deadline_label ? `<span title="${esc(e.deadline ?? "")}">${esc(e.deadline_label)}</span>` : "";
    const issue = !reviewed(e) ? esc(notReviewedReason(e.status, null, e.fresh)) : e.top_issue ? `<span title="${esc(e.top_issue)}">${esc(issueLabel(e.top_issue))}</span>` : e.needs_human ? "Needs a person to review" : "No issues found";
    const waiting = e.agent_snooze && !needsAction(e) ? ` · the agent snoozed it until ${esc(e.agent_snooze)} (run date ${esc(localDate(String(run.as_of)))})` : "";
    const mine = workSummary(e.work, today);
    const href = query({ entity: String(e.entity) });
    const second = clefChip(clef.get(e.deal));
    return `<li><a href="${esc(href)}"${e.entity === sel ? ` aria-current="true"` : ""} hx-get="/b/queue/deal?run=${esc(runId)}&entity=${esc(e.entity)}" hx-target="#panes" hx-push-url="${esc(href)}">
<span class="queue-item-title"><b>${esc(id)}${e.issuer ? ` <span class="iss">${esc(e.issuer)}</span>` : ""}</b>${top}</span><span class="queue-item-detail">${issue}${deadline ? ` · ${deadline}` : ""}${waiting}</span>${mine ? `<span class="queue-item-detail queue-item-work">Yours: ${esc(mine)}</span>` : ""}${second}</a></li>`;
  };
  // A deal is work unless it is reviewed and clear, or the agent's own snooze still holds at the run's date (agent_snooze).
  // A person's snooze takes a reviewed deal off the list until its date (UTC); a deal nobody reviewed always stays.
  function needsAction(e: QueueItem): boolean {
    return !reviewed(e) || Number(e.pending) > 0 || (Number(e.findings) > 0 && !e.agent_snooze) || e.needs_human;
  }
  const snoozedByYou = (e: QueueItem) => reviewed(e) && workState(e.work, today).kind === "snoozed";
  const action = all.filter((e) => needsAction(e) && !snoozedByYou(e)).length;
  const actionItems = shown.filter((e) => needsAction(e) && !snoozedByYou(e));
  const waitingItems = shown.filter((e) => snoozedByYou(e) || (!needsAction(e) && e.agent_snooze));
  const clearItems = shown.filter((e) => !needsAction(e) && !e.agent_snooze && !snoozedByYou(e));
  const group = (items: QueueItem[], cls: string, label: string) => items.length ? `<li class="${cls}"><details${items.some((e) => e.entity === sel) ? " open" : ""}><summary>${label}</summary><ul>${items.map(listItem).join("")}</ul></details></li>` : "";
  const list = `${actionItems.map(listItem).join("")}${group(waitingItems, "queue-clear queue-waiting", `${plural(waitingItems.length, "snoozed deal")}, back on ${waitingItems.length === 1 ? "its date" : "their dates"}`)}${group(clearItems, "queue-clear", plural(clearItems.length, "clear deal"))}`;
  return layout("Approval queue", `${pageHead({ label: agentName("B"), title: "Approval queue", lede: `<a href="/runs/${esc(runId)}" title="${esc(runId)}">${esc(runName(run, identities))}</a> · ${esc(agentName(String(run.system)))}. Nothing is sent without a person: approve, edit, reject or snooze each draft.${liveHeader}<br><span class="small world-date">${esc(worldDateNote(localDate(String(run.as_of))))}${run.mode === "live" ? "" : ` The run itself was recorded ${esc(runTimestamp(String(run.started_at)))}.`}</span>`, aside: `${switcher}${linkBtn(`/b?run=${encodeURIComponent(runId)}`, "Agent monitor")}` })}
${identity ? `<p class="small muted">This is a working demo: sign in to approve, edit, reject or snooze. Your decisions are recorded under your email for you only, and nothing is ever emailed.${!identity.email && identity.signIn ? ` <a href="${esc(identity.signIn)}">Sign in with your email</a>.` : ""}</p>` : ""}${liveNotice}${opts.tour === "1" ? tourBar(1, "Start in the approval queue: urgent deal issues come first, and every draft waits for a human decision.", "/", query({ tour: "2", entity: String(tourDeal ?? "") })) : tourShown ? tourBar(2, `Inspect ${esc(String(tourDeal ?? "").replace("deal:", ""))}: start with the <a href="${esc(query({ tour: "2", entity: String(tourDeal ?? "") }))}#queue-verdict">verdict</a>, then read the verified cited policy clause and open the <a href="/b/deal-map?run=${esc(runId)}&entity=${esc(encodeURIComponent(String(tourDeal ?? "")))}">deal map</a> before deciding on its draft.${runId === DEMO_B_RUN_ID && tourDeal === "deal:D-037" ? ` ${D037_TOUR_NOTE} <a href="${esc(query({ tour: "2", entity: tourDeal }))}#queue-verdict">Back to D-037</a>.` : ""}`, query({ tour: "1", entity: null }), "/scorecard?tour=3") : ""}
<form class="panel pad" method="get" action="/b/queue" style="margin-bottom:18px"><input type="hidden" name="run" value="${esc(runId)}"><div class="row" style="align-items:end"><label class="field" style="flex:1 1 180px"><span>Find a deal</span><input name="deal" value="${esc(opts.deal ?? "")}" placeholder="Deal ID or issuer"></label><label class="field"><span>Severity</span><select name="severity"><option value="">All severities</option>${severities.map((x) => `<option${opts.severity === x ? " selected" : ""}>${esc(x)}</option>`).join("")}</select></label><label class="field"><span>Issue type</span><select name="issue"><option value="">All issue types</option>${issues.map((x) => `<option${opts.issue === x ? " selected" : ""} value="${esc(x)}">${esc(issueLabel(x))}</option>`).join("")}</select></label><label class="field"><span>Draft status</span><select name="status"><option value="">All statuses</option>${DRAFT_STATUSES.map(([x, label]) => `<option${opts.status === x ? " selected" : ""} value="${x}">${label}</option>`).join("")}</select></label><label class="field"><span>Sort</span><select name="sort"><option value="urgency"${!opts.sort || opts.sort === "urgency" ? " selected" : ""}>Urgency / severity</option><option value="deadline"${opts.sort === "deadline" ? " selected" : ""}>Deadline soonest</option><option value="deal"${opts.sort === "deal" ? " selected" : ""}>Deal</option></select></label><button class="btn teal"><span>Apply</span><i aria-hidden="true">→</i></button>${active ? `<a class="btn" href="/b/queue?run=${esc(runId)}"><span>Clear filters</span></a>` : ""}</div></form>
<div class="fq">
<nav class="panel fq-list" aria-label="Deals"><details class="fq-worklist" open><summary><h2>Deals</h2><span class="small muted">${active ? `${shown.length} of ${all.length} items · ${actionItems.length} of these need action (${action} in all)` : `${all.length} items · ${action} need action`}</span></summary><ul>${list || `<li class="pad muted">No deals match these filters. <a href="/b/queue?run=${esc(runId)}">Clear filters</a>.</li>`}</ul></details></nav>
<div id="panes" style="display:contents">${sel ? await bDealPanes(db, runId, sel, identity, logs, clef.get(sel.replace(/^deal:/, "")) ?? null, referrals, reviewStates) ?? "" : ""}</div>
</div>
<script>
{ const list = document.querySelector('.fq-worklist'); const mobile = matchMedia('(max-width:820px)'); const keepOpen = () => { if (list && !mobile.matches) list.open = true; }; const revealSelected = () => document.querySelector('.fq-list a[aria-current]')?.scrollIntoView({ block: 'nearest' }); list?.addEventListener('toggle', keepOpen); mobile.addEventListener('change', keepOpen); requestAnimationFrame(revealSelected); document.addEventListener('htmx:afterRequest', (e) => { const a = e.detail.elt; if (!a.closest || !a.closest('.fq-list')) return; document.querySelectorAll('.fq-list a[aria-current]').forEach((x) => x.removeAttribute('aria-current')); a.setAttribute('aria-current', 'true'); revealSelected(); }); }
</script>`, { htmx: true, nav: "queue" });
}
