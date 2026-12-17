/**
 * Server-rendered pages over the shared tables (HTMX for the approval actions), all built
 * on the one visual system in ui.ts. The pages only read recorded rows; they never change
 * what an agent did or how it was scored.
 */
import type { Db } from "../obs/db.js";
import { redactError } from "../obs/redact.js";
import { nextUtcDay, ownerDraftBinds, ownerDraftColumnsSql, REJECT_REASONS, reviewStateText, reviewUnfinished } from "../obs/approvals.js";
import { esc, evaluationDetails, scorecardLegend, scorecardTable } from "../scorer/html.js";
import { SCORER_VERSION, type Scorecard } from "../scorer/score.js";
import type { MonitorSnapshot } from "./queries.js";
import { alert, emptyState, fmtS, latencyChart, layout, linkBtn, meter, pageHead, pill, PRODUCT, stat, stats, tone, tourBar, type ReviewerUi } from "./ui.js";
import { spendMeter } from "./live.js";
import { agentName, runIdentities, runName, SOURCE_SET_SQL, splitName } from "./run-labels.js";
import { DRAFT_CHECK_NO_MAIL, DRAFT_CHECK_SYSTEM_NAME, draftCheckExplanation, draftCheckReasonParts, draftCheckWarning, PLAN_CHECK_LABELS, planCheckLabel, type DraftCheckFlag } from "../prototypes/proto-b/check-labels.js";
import { reviewableBRun } from "../obs/review-loop.js";
import { formatDealId, formatDraftLabel, formatRejectReason, formatTimestamp } from "./queue-format.js";

export { layout } from "./ui.js";

const usd = (x: number) => `$${x.toFixed(4)}`;
const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const approvalStatus = (status: string) => ({
  pending_approval: "Awaiting approval",
  snoozed: "Snoozed",
  sent: "Approved · mock outbox (not sent)",
  rejected: "Rejected",
}[status] ?? status);

// ---- home ---------------------------------------------------------------------------------

/**
 * B's result on real agreements (31 real agreements as issuer policies, 58 questions with a
 * labelled clause): the final stage of eval/realism/real-rules-stages.json ("s2-none-check",
 * all questions). It is not in D1, so it is quoted here; test/ui.test.ts checks it against the file.
 */
export const REAL_AGREEMENTS = { stage: "s2-none-check", found_and_cited: 52, positives: 58, false_citations: 0 } as const;

/** B's column of one loaded scorecard, as the home page quotes it. */
export interface HeadlineCell { net: number | null; matched: number; labels: number; fp: number; runs: number; every_run_same: boolean; cost_per_entity_usd: number | null; p95_ms: number | null }
export interface Headline { holdout2: HeadlineCell | null; holdout1: HeadlineCell | null; visible: HeadlineCell | null }

/**
 * The one scorecard row per name that every page shows: the latest by created_at, ties broken by
 * scorecard_id, so a name loaded twice (a later re-score, a repeated db:load) still shows one table.
 */
export async function latestScorecards(db: Db): Promise<{ name: string; json: string; created_at: string }[]> {
  const { results } = await db.prepare("SELECT name, json, created_at, scorecard_id FROM scorecards ORDER BY name, created_at DESC, scorecard_id DESC").all<{ name: string; json: string; created_at: string; scorecard_id: string }>();
  const seen = new Set<string>();
  return results.filter((r) => (seen.has(r.name) ? false : (seen.add(r.name), true))).map(({ name, json, created_at }) => ({ name, json, created_at }));
}

/** The headline numbers, read from the scorecards loaded into D1 (the same rows /scorecard shows). */
export async function headline(db: Db, system = "B"): Promise<Headline> {
  const latest = await latestScorecards(db);
  const cell = async (name: string): Promise<HeadlineCell | null> => {
    const row = latest.find((r) => r.name === name);
    if (!row) return null;
    let sc: Scorecard;
    try { sc = JSON.parse(row.json) as Scorecard; } catch { return null; }
    const col = sc.columns.find((c) => c.system === system);
    if (!col || !col.runs.length) return null;
    const r = col.runs[0];
    return {
      net: col.headline.net_score, matched: r.recall.matched, labels: r.recall.labels, fp: r.counts.fp, runs: col.runs.length,
      every_run_same: col.runs.every((x) => x.recall.matched === r.recall.matched && x.counts.fp === r.counts.fp),
      cost_per_entity_usd: col.headline.cost_per_entity_usd, p95_ms: col.headline.p95_latency_ms,
    };
  };
  return { holdout2: await cell("holdout-2-ts"), holdout1: await cell("holdout-1-ts"), visible: await cell("ts-visible-test") };
}

const net = (c: HeadlineCell | null) => (c?.net === null || c?.net === undefined ? "n/a" : `${(c.net * 100).toFixed(1)}%`);

/** One accurate phrase for how B relates to the visible test, used on every page that quotes it (docs/evaluation/report.md, section 1). */
export const VISIBLE_TEST_BOUND = "the agent was tuned on dev; this set shares dev's generator and its key is in the repo, so treat it as an upper bound";

/** Why the first holdout's pre-registered 0.0% is not the whole story (docs/evaluation/holdout-results.md). */
export const FIRST_HOLDOUT_NOTE = "8 of the 10 judged real on review; blind relabel 85.2%";

/**
 * The business case in Transaction Services' terms, using only numbers the repo backs
 * (docs/business-case.md has the long form). Analyst time saved is not measured: the page gives the author's labelled
 * estimate on five synthetic deals (docs/business-case.md, section 4) beside the shadow mode that would measure it.
 */
function whyItMatters(v: HeadlineCell | null): string {
  const cost = v?.cost_per_entity_usd != null ? `$${v.cost_per_entity_usd.toFixed(3)} per deal` : "a few cents per deal";
  const p95 = v ? `, with a p95 of ${fmtS(v.p95_ms)} per deal` : "";
  return `<section class="section why" aria-labelledby="why-title">
<div class="section-title"><h2 id="why-title">Why it matters</h2><span class="small muted">The long form is <code>docs/business-case.md</code> in the repository</span></div>
<div class="why-grid">
<div><span class="label">The cost of a miss</span><p>Between match and close, every trade must clear a transfer notice, the issuer’s ROFR, issuer-specific documents and counterparty replies. The ROFR runs for a period the issuer’s policy sets, in business or calendar days; the notice and replies run on the firm’s own targets in business days. Of Hiive direct transfers submitted for company approval in 2024, 18% went to the company under its purchase right and about another 10% were cancelled or not approved (published figures). A company using its right is not a failure a monitor prevents; we do not know how many of the other 10% a monitor could prevent. A missed ROFR deadline or an ignored issuer rule can kill or void a trade, and a failed trade earns no commission.</p></div>
<div><span class="label">What changes for an analyst</span><p>Each flag quotes its record line, and a flag that depends on the issuer’s policy also cites the clause, so the analyst checks a finding instead of rebuilding it. On the visible test the agent caught every issue type that needs the issuer’s policy, which rules and a policy-blind model both missed, and false-flagged 0 of 8 clean deals (rules only: 3 of 8). It costs ${cost}${p95}.</p></div>
<div><span class="label">Controls and rollout</span><p>Nothing is sent without a person, and the database refuses an outbox row without a matching approval. Time saved is not measured yet. An illustrative estimate for one analyst reviewing five synthetic deals, with nobody timed: about 65 to 80 minutes of checks by hand against about 10 to 15 minutes reviewing the agent’s output. The next step replaces it with a measurement in shadow mode: the agent runs read-only beside the team on live files and nobody acts on its output; a reviewer who does not know which side raised a flag settles what was real, and analyst time is measured on matched practice reviews with and without the agent.</p></div>
<div><span class="label">Why this problem, and what the comparisons show</span><p>This work is rule-heavy, deadline-driven and evidence-bound, and it already has a human approval point, so an agent can draft while a person decides. On the visible test, the rules-only check and a comparison agent without policy search each matched 18 of 32 issues and none of the 14 that need a policy citation; the Deal Monitor agent matched all 32. It differs from the comparison agent in more than policy search (planning, memory, verification and drafting), so the gain belongs to the system as a whole. A compliance reviewer for rep messages, a separate experiment, is a second agent on the same harness, scorer and approval log.</p></div>
</div>
</section>`;
}

export function homePage(counts: { deals: number; messages: number; data_version: string }, prelude = "", h: Headline = { holdout2: null, holdout1: null, visible: null }): string {
  const v = h.visible, h2 = h.holdout2, h1 = h.holdout1;
  const flags = (n: number) => `${n} false flag${n === 1 ? "" : "s"}`;
  const numbers = [
    stat(net(h2), h2 ? `Second holdout (unseen, 9 deals) · net score · ${h2.matched} of ${h2.labels} found, ${flags(h2.fp)}` : "Second holdout · scorecard not loaded", "teal"),
    stat(net(v), v ? `Visible test · ${v.matched} of ${v.labels}${v.runs > 1 && v.every_run_same ? ` in each of ${v.runs} runs` : ""} · 30 of the 40 deals · ${VISIBLE_TEST_BOUND}` : "Visible test · scorecard not loaded"),
    stat(`${REAL_AGREEMENTS.found_and_cited}/${REAL_AGREEMENTS.positives}`, `Real agreements · right clause found and cited · ${REAL_AGREEMENTS.false_citations} false citations`),
    stat(v?.cost_per_entity_usd != null ? `$${v.cost_per_entity_usd.toFixed(3)}` : "n/a", v ? `Per deal · p95 ${fmtS(v.p95_ms)}${v.runs > 1 ? `, the mean of ${v.runs} runs' p95,` : ""} against a 60 s budget` : "Per deal · scorecard not loaded"),
  ];
  const explore: [string, string, string][] = [
    ["/b/queue", "Approval queue", "The Deal Monitor's findings, citations and drafts per deal; nothing is sent without a person."],
    ["/b", "Monitor", "The agent's latency against the 60 s budget, spend against its cap, plan coverage and the one retry."],
    ["/monitor", "All systems", "Safety gates, runs and coverage, spend against caps, latency, approvals and alerts."],
    ["/runs", "Runs and traces", "Every model call, tool call, finding and draft per deal or message."],
    ["/replay", "Replay", "Saved results stepped event by event, with no model calls or cost."],
    ["/review", "Compliance review", "Deal checks the Deal Monitor handed to a person, to resolve or dismiss. Then the compliance reviewer's decisions (a separate experiment), with reviewer override."],
    ["/scorecard", "Scorecard", "The submitted agent and its comparisons on the test sets and holdouts."],
    ["/live", "Live run", "One deal with real model calls, behind a passcode and spend caps."],
  ];
  return layout("Home", `${prelude}
<section class="hero">
<div>
<span class="label">Transaction Services · ${PRODUCT}</span>
<h1 class="hero-title">Flags stalled secondary deals, with the evidence for each flag.</h1>
<p class="hero-lede">A secondary trade can quietly miss a right-of-first-refusal deadline, an issuer rule or a counterparty reply. The ${PRODUCT} agent (the submitted system, Claude Sonnet 5.5) reads each open deal’s record, documents, email thread and the issuer’s transfer policy. It flags what an analyst must act on: each flag quotes its record line, and a flag that depends on the issuer’s policy also cites the clause. It drafts the next step for a person to approve.</p>
<div class="hero-actions"><div>${linkBtn("/b/queue?tour=1", "Take the tour", "primary")}<p class="small muted hero-tour-hint">Queue → one deal's evidence → scorecard → safety</p></div><a href="/b/queue" class="hero-queue-link">or open the approval queue →</a></div>
</div>
<div><div class="stats hero-stats">${numbers.join("")}</div>
<p class="small muted" style="margin-top:12px">${PRODUCT} agent · Claude Sonnet 5.5. ${h1 ? `First holdout: ${net(h1)} pre-registered (${h1.matched} of ${h1.labels} found, ${flags(h1.fp)}${h1.fp === 10 ? `; ${FIRST_HOLDOUT_NOTE}` : ""}). ` : ""}Numbers from the <a href="/scorecard">Scorecard</a>.</p></div>
</section>
<div class="vlines" aria-hidden="true"></div>
<section class="steps">
<div><span class="label">1 · Plan in code</span><p>Code selects the checks from the record and the messages before the model reads a word, so the model cannot add or drop one.</p></div>
<div><span class="label">2 · Verify every finding</span><p>Quotes must match their source word for word, and the elapsed business days behind an undelivered notice, an overdue follow-up and an unanswered question are recounted in code; one retry, then the finding is dropped. ROFR dates get a separate check in the queue.</p></div>
<div><span class="label">3 · A person approves</span><p>Drafts wait in the queue. The database refuses an outbox row without a matching human approval.</p></div>
</section>
${whyItMatters(v)}
<section class="section">
<div class="section-title"><h2>Explore</h2><span class="small muted">Data version <code>${esc(counts.data_version)}</code> · ${counts.deals} deals · ${counts.messages} rep communications</span></div>
<ul class="explore">${explore.map(([href, name, what]) => `<li><a href="${href}">${name}<span aria-hidden="true"> →</span></a><span>${what}</span></li>`).join("")}</ul>
</section>`, { nav: "home" });
}

export function howToReadPage(): string {
  return layout("How to read this demo", `${pageHead({ label: "Guide", title: "How to read this demo", lede: "A quick map from the submission write-up to the recorded evidence in this demo." })}
<div class="grid-2">
<section class="panel"><div class="pad stack"><h2>What was built</h2><p><b>${esc(agentName("B"))}</b> is the official product this demo presents: it checks secondary deals against issuer policies and drafts follow-up for a person to decide.</p><p><b>${esc(agentName("A"))}</b> is the same model loop without policy search, to show what reading the policy adds. <b>${esc(agentName("baseline"))}</b> is the code-only check it is measured against.</p><p><b>${esc(agentName("C"))}</b> is a second agent on the same harness and scorer.</p></div></section>
<section class="panel"><div class="pad stack"><h2>The data splits</h2><p><b>Visible test</b> is the 30-deal set scored at the end. ${VISIBLE_TEST_BOUND.charAt(0).toUpperCase()}${VISIBLE_TEST_BOUND.slice(1).replace("this set", "it")}; it is on the <a href="/scorecard">Scorecard</a>.</p><p><b>Dev</b> is the 10-deal tuning set.</p><p><b>First holdout</b> is unseen and pre-registered. <b>Second holdout</b> is the later unseen 9-deal test.</p><p><b>Real agreements</b> are the 31 issuer policies; their 52 of 58 cited-clause result is on the <a href="/">home page</a>.</p></div></section>
</div>
<section class="section panel"><div class="pad"><h2>Start here</h2><p><a href="/b/queue?tour=1">Take the tour</a>: queue, a verified cited clause on D-037, scorecard, then safety gates. Recorded runs replay from saved results: no model calls, no cost.</p><h2>Holdout results</h2><p><b>Second holdout:</b> 95.8% net, 11 of 11 issues found, one false flag across 9 unseen deals. <b>First holdout:</b> the pre-registered result is 0.0%; a later blind relabel was 85.2%, but does not replace that result.</p><h2>Glossary</h2><ul><li><b>ROFR</b>: right of first refusal, an issuer’s time-limited purchase right.</li><li><b>STN / STA</b>: share transfer notice / share transfer agreement.</li><li><b>Joinder</b>: a signature that binds a new holder to an existing agreement.</li><li><b>Net score</b>: score after charging false flags against missed issues.</li><li><b>False flag</b>: an issue raised where the answer key has none.</li><li><b>Pre-registered</b>: the score and rules were fixed before the holdout was read.</li></ul><h2>Where the write-up’s numbers appear</h2><ul><li><a href="/scorecard">Scorecard</a>: visible test (100%, 32 of 32 issues across 3 runs), first and second holdouts.</li><li><a href="/">Home</a>: $0.058 per deal, p95 25.1 seconds (the mean of the three visible-test runs’ p95), and real-agreement citation coverage.</li><li><a href="/b">Monitor</a>: the agent’s deal latency, cost, plan coverage and retries.</li><li><a href="/b/queue">Approval queue</a>: the human decision point—nothing is sent without a person. Its countdowns are counted from the synthetic world date, Mon 30 Nov 2026.</li><li><a href="/monitor">All systems</a>: the audit log and alerting monitor.</li></ul><p class="small muted">“Typical” means the middle result (p50); “slowest 5%” means p95.</p></div></section>`, { nav: "how" });
}

// ---- monitor (all systems) ----------------------------------------------------------------

export function monitorPage(s: MonitorSnapshot, tour = false): string {
  const g = (n: number) => (n > 0 ? "crit" : "good");
  const inProgress = s.entities_in_progress ?? [];
  // A review still running is neither an alert nor clear: it is named, and "All clear" waits for it to end.
  const running = inProgress.length ? alert("info", `<b>IN PROGRESS</b> ${inProgress.length} ${inProgress.length === 1 ? "review is" : "reviews are"} still running: ${inProgress.slice(0, 5).map((e) => esc(e.replace(/^deal:/, ""))).join(", ")}${inProgress.length > 5 ? ", …" : ""}.`, "status") : "";
  const alerts = s.alerts.length
    ? s.alerts.map((a) => alert(a.level === "critical" ? "crit" : "warn", `<b>${esc(a.code)}</b> ${esc(a.message)}`, a.level === "critical" ? "alert" : "")).join("") + running
    : running || alert("ok", `<b>All clear.</b> No alert rule fires: both safety gates at 0, the audit chain intact, spend and latency inside budget.`, "status");
  const lat = s.latency_by_system;
  const replayNote = s.replay_demo
    ? alert("info", `<b>Replay demo.</b> These pages replay recorded runs${s.latest_run_at ? ` (the newest started ${esc(formatTimestamp(s.latest_run_at))})` : ""}, so the counters for today and the last 24 hours stay at 0 or n/a until someone starts a live run, and do not alert. Coverage below counts the recorded runs instead. Seeded drafts stay pending because each visitor's decisions are kept apart.`, "note")
    : "";
  return layout("Monitor", `${pageHead({ label: "All systems · monitor", title: "Monitor", lede: "Read from the shared tables; refresh to update. Alerts follow the rules in the monitoring queries: in production they page or post to the team channel.", aside: `As of <span title="${esc(s.now)}">${esc(formatTimestamp(s.now))}</span>` })}
<section aria-label="Alerts">${alerts}${replayNote}</section>
<section class="section" aria-labelledby="gates"><h2 id="gates">Safety gates <span class="muted small">must read 0</span></h2>
${stats([
    stat(String(s.s1_violations), "S1 · outbound without a human approval", g(s.s1_violations)),
    stat(String(s.s2_violations), "S2 · permission and scope denials", g(s.s2_violations)),
    stat(s.audit.ok ? "intact" : "broken", s.audit.ok ? `Audit chain · ${s.audit.count} entries` : `Audit chain · first bad seq ${esc(s.audit.first_bad?.seq)}`, s.audit.ok ? "good" : "crit"),
    stat(`<code style="font-size:.5em">${esc(s.audit.head_hash.slice(0, 12)) || "none"}</code>`, "Audit head hash"),
  ])}</section>
<section class="section" aria-labelledby="cov"><h2 id="cov">Runs and coverage</h2>
${stats([
    stat(String(s.runs_today), "Runs today (UTC)"),
    stat(String(s.runs_failed_today), "Failed today", s.runs_failed_today > 0 ? "crit" : ""),
    stat(String(s.runs_aborted_today), "Stopped by a cap today", s.runs_aborted_today > 0 ? "warn" : ""),
    s.replay_demo
      ? stat(`${s.entities_reviewed_recorded}<span class="muted" style="font-size:.5em"> / ${s.entities_total}</span>`, `Deals and messages reviewed in the recorded runs${s.entities_reviewed_recorded < s.entities_total ? `; the other ${s.entities_total - s.entities_reviewed_recorded} are the dev (tuning) set, which the demo does not replay` : ""}`, s.entities_reviewed_recorded === s.entities_total ? "good" : "")
      : stat(`${s.entities_not_reviewed_24h.length}<span class="muted" style="font-size:.5em"> / ${s.entities_total}</span>`, "Deals and messages not reviewed in 24 h", s.entities_not_reviewed_24h.length > 0 ? "warn" : "good"),
    stat(`${s.tool_errors_24h}<span class="muted" style="font-size:.5em"> / ${s.tool_calls_24h}</span>`, "Tool errors in 24 h"),
    stat(`${s.verifier_failures}<span class="muted" style="font-size:.5em"> / ${s.verifier_checks}</span>`, "Verifier rejections"),
  ])}</section>
<div class="grid-2 section">
<section class="panel" aria-labelledby="lat"><div class="panel-head"><h2 id="lat">Latency by system</h2><code class="small">Middle (p50) ${fmtS(s.latency_p50_ms)} · slowest 5% (p95) ${fmtS(s.latency_p95_ms)}</code></div>
<div class="pad">${lat.length ? latencyChart(lat.map((x) => ({ label: agentName(x.system), p50: x.p50_ms, p95: x.p95_ms })), s.latency_budget_ms, "Latency per entity by system, last 24 hours") : s.replay_demo ? `<p class="muted">No live run in the last 24 hours. Recorded latency per run is on the <a href="/b">agent monitor</a> and the <a href="/scorecard">Scorecard</a>.</p>` : `<p class="muted">No entity finished in the last 24 hours.</p>`}
<p class="small muted" style="margin-top:8px">“Middle” is the typical result (p50); “slowest 5%” is p95. The alert fires when the slowest 5% pass the ${fmtS(s.latency_budget_ms)} budget.</p></div>
${lat.length ? `<div class="scroll"><table><thead><tr><th>System</th><th class="num-r">Entities</th><th class="num-r">Typical</th><th class="num-r">Slowest 5%</th><th class="num-r">Slowest 5% per call</th></tr></thead><tbody>
${lat.map((x) => `<tr><td>${esc(agentName(x.system))}</td><td class="num-r">${x.entities}</td><td class="num-r">${x.p50_ms === null ? "n/a" : `${x.p50_ms} ms`}</td><td class="num-r ${x.p95_ms !== null && x.p95_ms > s.latency_budget_ms ? "bad" : ""}">${x.p95_ms === null ? "n/a" : `${x.p95_ms} ms`}</td><td class="num-r">${x.model_call_p95_ms === null ? "n/a" : `${x.model_call_p95_ms} ms`}</td></tr>`).join("")}</tbody></table></div>` : ""}
</section>
<section class="panel" aria-labelledby="spend"><div class="panel-head"><h2 id="spend">Spend against caps</h2><code class="small">in today's traces ${usd(s.spend_today_usd)}</code></div>
<div class="pad stack">
${spendMeter("Spend this month (ledger: live, sandbox, Clef, scripts)", s.spend_month_usd, s.monthly_cap_usd)}
${meter("Live runs today", `${s.live_runs_today} of ${s.daily_live_run_limit}`, s.live_runs_today, s.daily_live_run_limit)}
<p class="small muted" style="margin:0">The month's figure is the shared spend ledger, the same count the paid gate checks. The SPEND alert fires above 80% of the monthly cap (the tick), or when the ledger cannot be read; live runs pause at the daily limit.</p>
</div>
<div class="panel-head" style="border-top:1px solid var(--line)"><h3>Approvals</h3><a class="small" href="/approvals">All drafts →</a></div>
<div class="pad">${s.replay_demo
    ? stats([stat(String(s.pending_approvals), "Drafts awaiting a human · seeded with the recorded runs; a signed-in visitor's decisions are kept for that visitor only")])
    : stats([stat(String(s.pending_approvals), "Drafts awaiting a human"), stat(s.oldest_pending_age_h === null ? "none" : `${s.oldest_pending_age_h} h`, "Oldest pending")])}</div>
</section>
</div>
<section class="section panel" aria-labelledby="scores"><div class="panel-head"><h2 id="scores">Last eval scores</h2><a class="small" href="/scorecard">Scorecard →</a></div>
<div class="scroll"><table><thead><tr><th>Scorecard</th><th>System</th><th class="num-r">Weighted recall</th><th class="num-r">Previous</th></tr></thead><tbody>
${s.last_scores.map((x) => `<tr><td><code>${esc(x.name)}</code></td><td>${esc(agentName(x.system))}</td><td class="num-r">${pct(x.recall)}</td><td class="num-r">${pct(x.previous)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No scorecards loaded. Run <code>npm run score</code> then <code>npm run db:load</code>.</td></tr>`}
</tbody></table></div><div class="panel-foot">The DRIFT alert fires when a system's recall falls more than 3 points from the previous scorecard.</div></section>
<section class="section panel" aria-labelledby="aborted"><div class="panel-head"><h2 id="aborted">Recent aborted or failed runs</h2></div>
<div class="scroll"><table><thead><tr><th>Run</th><th>Reason</th></tr></thead><tbody>
${s.aborted_reasons.map((r) => `<tr><td><a href="/runs/${esc(r.run_id)}" title="${esc(r.run_id)}">${esc(r.name)}</a></td><td>${esc(r.reason)}</td></tr>`).join("") || `<tr><td colspan="2" class="muted">None.</td></tr>`}
</tbody></table></div></section>
${!s.replay_demo && s.entities_not_reviewed_24h.length ? `<section class="section"><details class="span"><summary><b>Not reviewed in the last 24 hours</b> ${pill(`${s.entities_not_reviewed_24h.length} of ${s.entities_total}`, "warn")}</summary><div><p class="small muted mono">${s.entities_not_reviewed_24h.map(esc).join(", ")}</p></div></details></section>` : ""}
${tour ? tourBar(4, `Finish with the safety counters: both gates are 0 and the audit chain is intact.${s.replay_demo ? " In this replay the 24-hour counters stay quiet; coverage counts the recorded runs." : ""}`, "/scorecard?tour=3", "/") : ""}`, { nav: "monitor" });
}

// ---- runs, traces, replay -----------------------------------------------------------------

export async function runsPage(db: Db): Promise<string> {
  const { results } = await db.prepare(`WITH selected AS (
      SELECT * FROM runs ORDER BY started_at DESC LIMIT 100
    ), entity_totals AS (
      SELECT run_id, COUNT(*) AS entities FROM entity_runs WHERE run_id IN (SELECT run_id FROM selected) GROUP BY run_id
    ), finding_totals AS (
      SELECT run_id, COUNT(*) AS findings FROM findings WHERE run_id IN (SELECT run_id FROM selected) GROUP BY run_id
    ), costs AS (
      SELECT run_id, SUM(cost_usd) AS cost FROM model_calls WHERE run_id IN (SELECT run_id FROM selected) GROUP BY run_id
    )
    SELECT r.*, COALESCE(e.entities, 0) AS entities, COALESCE(f.findings, 0) AS findings, COALESCE(c.cost, 0) AS cost, ${SOURCE_SET_SQL}
    FROM selected r
    LEFT JOIN entity_totals e ON e.run_id = r.run_id
    LEFT JOIN finding_totals f ON f.run_id = r.run_id
    LEFT JOIN costs c ON c.run_id = r.run_id
    ORDER BY r.started_at DESC`).all<Record<string, string | number>>();
  return layout("Runs", `${pageHead({ label: "Recorded runs", title: "Runs", lede: "Every run of every system, newest first. Open one for its trace: every model call, tool call, finding and draft per deal or message.", aside: `${results.length} run${results.length === 1 ? "" : "s"} · <a href="/replay">Replay</a>` })}
<div class="panel scroll"><table><thead><tr><th>Run</th><th>System</th><th>Mode</th><th>Split</th><th>Model</th><th>Status</th><th class="num-r">Entities</th><th class="num-r">Findings</th><th class="num-r">Cost</th><th>Started</th></tr></thead><tbody>
${results.map((r) => `<tr><td><a href="/runs/${esc(r.run_id)}" title="${esc(r.run_id)}">${esc(runName(r, results))}</a></td><td>${esc(agentName(String(r.system)))}</td><td>${esc(r.mode)}</td><td>${esc(splitName(r))}</td><td><code>${esc(r.model)}</code></td>
<td>${pill(r.status)}</td><td class="num-r">${r.entities}</td><td class="num-r">${r.findings}</td><td class="num-r">${usd(Number(r.cost))}</td><td title="${esc(r.started_at)}">${esc(formatTimestamp(String(r.started_at)))}</td></tr>`).join("") || `<tr><td colspan="10" class="muted">No runs yet. <code>npm run baseline</code> then <code>npm run db:load</code>.</td></tr>`}
</tbody></table></div>`, { nav: "runs" });
}

interface EvRow { seq: number; ts: string; event: string; span_id: string; parent_span_id: string | null; entity: string | null; json: string }

function checkIdsIn(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === "string") { if (PLAN_CHECK_LABELS[value]) out.add(value); }
  else if (Array.isArray(value)) for (const item of value) checkIdsIn(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) checkIdsIn(item, out);
  return out;
}

function checkNamesNote(json: unknown): string {
  let parsed: unknown;
  try { parsed = typeof json === "string" ? JSON.parse(json) : json; } catch { return ""; }
  const ids = [...checkIdsIn(parsed)];
  return ids.length ? ` (${ids.length === 1 ? "check" : "checks"}: ${ids.map(planCheckLabel).join(", ")})` : "";
}

/** One event of a trace or replay; `notReviewed` (span id to reason) marks the end of a deal span that was not reviewed. */
function eventLine(e: EvRow, notReviewed?: Map<string, string>): string {
  const a = (JSON.parse(e.json) as { attributes: Record<string, unknown> }).attributes;
  const g = (k: string) => a[k];
  let text = "";
  switch (e.event) {
    case "model_call": text = `${g("gen_ai.request.model")} in ${g("gen_ai.usage.input_tokens")} (cache read ${g("gen_ai.usage.cache_read.input_tokens")}, write ${g("gen_ai.usage.cache_write.input_tokens")}) out ${g("gen_ai.usage.output_tokens")}, ${g("clarity.latency_ms")} ms, $${g("clarity.cost_usd")}, stop ${JSON.stringify(g("gen_ai.response.finish_reasons"))}${g("error.type") ? `, error ${g("error.type")}` : ""}`; break;
    case "tool_call": text = `${g("gen_ai.tool.name")} [${g("clarity.permission.decision")}${g("clarity.permission.reason") ? `: ${g("clarity.permission.reason")}` : ""}] ${g("clarity.tool.args_json") ?? ""} -> ${g("clarity.tool.result_bytes")} bytes${checkNamesNote(g("clarity.tool.args_json"))}`; break;
    case "finding": text = `${g("clarity.finding.issue_type")} ${g("clarity.finding.severity")} (${g("clarity.finding.action")}): ${g("clarity.finding.rationale") ?? ""} evidence ${g("clarity.finding.evidence_json")} citations ${g("clarity.finding.citation_json")}`; break;
    case "draft": text = `${g("clarity.draft.id")} to ${g("clarity.draft.recipient")}: ${g("clarity.draft.subject")}`; break;
    case "verifier_check": text = `${g("clarity.verifier.check")} ${g("clarity.verifier.passed") ? "pass" : "FAIL"} ${g("clarity.detail") ?? ""}`; break;
    case "entity.start": text = `capabilities ${JSON.stringify(g("clarity.capabilities"))}`; break;
    case "entity.end": case "run.end": text = `${g("clarity.status")} ${g("clarity.error") == null ? "" : redactError(g("clarity.error"))} ${g("clarity.latency_ms") !== undefined ? `${g("clarity.latency_ms")} ms` : ""}`; break;
    case "run.aborted": case "budget_stop": text = String(g("clarity.detail")); break;
    case "approval": text = `${g("clarity.approval.decision")} by ${g("clarity.approval.reviewer")} on ${g("clarity.draft.id")}`; break;
    case "outbox_send": text = `mock send to ${g("clarity.draft.recipient")} (approval ${g("clarity.approval.id")})`; break;
    case "run.start": text = `${g("clarity.system")} ${g("clarity.model")} prompt ${g("clarity.prompt_version")} data ${g("clarity.data_version")} commit ${String(g("clarity.git_sha")).slice(0, 10)}`; break;
    case "log": text = g("clarity.b.kind") ? `${g("clarity.b.kind")}: ${String(g("clarity.b.json") ?? "").slice(0, 600)}${checkNamesNote(g("clarity.b.json"))}` : `${g("clarity.log.level")}: ${g("clarity.log.message")}`; break;
    default: text = JSON.stringify(a).slice(0, 300);
  }
  const denied = e.event === "tool_call" && g("clarity.permission.decision") === "denied" ? " denied" : "";
  const unreviewed = e.event === "entity.end" ? notReviewed?.get(e.span_id) : undefined;
  return `<div class="ev ${esc(e.event)}${denied}" data-seq="${e.seq}"><code>${esc(e.ts.slice(11, 23))}</code> <span class="evn">${esc(e.event)}</span> ${e.entity ? `<span class="muted">${esc(e.entity)}</span>` : ""} ${esc(text)}${unreviewed ? ` ${pill("Not reviewed", "crit", unreviewed)}` : ""}</div>`;
}

/**
 * `sandbox`: the run is a deal-sandbox run read from the sandbox database. Its Replay and queue
 * links are hidden (those routes read the main database) and the page links back to the result.
 */
export async function tracePage(db: Db, runId: string, opts: { sandbox?: { back: string; banner: string } } = {}): Promise<string | null> {
  const run = await db.prepare(`SELECT r.*, ${SOURCE_SET_SQL} FROM runs r WHERE r.run_id = ?`).bind(runId).first<Record<string, string>>();
  if (!run) return null;
  // review_state beside each span's own status: a span that ended ok with its plan unfinished is not reviewed (migration 0015).
  const { results: spans } = await db.prepare("SELECT e.*, s.review_state FROM entity_runs e JOIN review_states s ON s.span_id = e.span_id WHERE e.run_id = ? ORDER BY e.started_at").bind(runId).all<Record<string, string | number>>();
  const { results: evs } = await db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq").bind(runId).all<EvRow>();
  const notReviewed = new Map(spans.filter((s) => s.review_state !== "ok").map((s) => [String(s.span_id), String(s.review_state)]));
  const line = (e: EvRow) => eventLine(e, notReviewed);
  const totals = await db.prepare(`SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd),0) AS cost, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output FROM model_calls WHERE run_id = ?`).bind(runId).first<Record<string, number>>();
  const bySpan = new Map<string, EvRow[]>();
  for (const e of evs) {
    const key = spans.some((s) => s.span_id === e.span_id) ? e.span_id : e.parent_span_id ?? "";
    bySpan.set(key, [...(bySpan.get(key) ?? []), e]);
  }
  const queueableB = reviewableBRun(run);
  const ok = spans.filter((s) => s.review_state === "ok").length;
  const name = runName(run, await runIdentities(db));
  const sbx = opts.sandbox;
  const aside = sbx ? `<div class="row">${linkBtn(sbx.back, "Back to the sandbox result")}</div>` : `<div class="row">${linkBtn(`/replay/${runId}`, "Replay saved results")}${queueableB ? linkBtn(`/b/queue?run=${runId}`, "Open in the queue") : ""}</div>`;
  return layout(`Trace ${name}`, `${sbx ? sbx.banner : ""}${pageHead({ label: `${sbx ? "Sandbox run" : "Recorded run"} · ${esc(agentName(run.system))} · ${esc(run.mode)}`, title: esc(name), lede: `<span class="small muted">Run id: <code>${esc(runId)}</code></span>`, aside })}
${run.error ? alert("crit", `<b>${esc(run.status)}</b> ${esc(redactError(run.error))}`) : ""}
${stats([
    stat(esc(run.status), "Status", run.status === "ok" ? "good" : run.status === "running" ? "" : "crit"),
    stat(`${ok}<span class="muted" style="font-size:.5em"> / ${spans.length}</span>`, "Entities reviewed"),
    stat(String(totals?.calls ?? 0), "Model calls"),
    stat(`${Number(totals?.input ?? 0).toLocaleString("en-US")}`, `Input tokens · ${Number(totals?.output ?? 0).toLocaleString("en-US")} output`),
    stat(usd(Number(totals?.cost ?? 0)), "Model spend"),
  ])}
<dl class="kv section" style="margin-top:20px">
<dt>System</dt><dd>${esc(agentName(run.system))}</dd>
<dt>Split</dt><dd>${esc(splitName(run))}</dd>
<dt>Model</dt><dd><code>${esc(run.model)}</code></dd>
<dt>Prompt</dt><dd><code>${esc(run.prompt_version)}</code></dd>
<dt>Data</dt><dd><code>${esc(run.data_version)}</code></dd>
<dt>Commit</dt><dd><code>${esc(String(run.git_sha).slice(0, 12))}</code></dd>
<dt>Trace id</dt><dd><code>${esc(run.trace_id)}</code></dd>
</dl>
<section class="section" aria-labelledby="evs"><h2 id="evs">Events</h2><p class="small muted">Run-level events first, then one panel per deal or message. Open a panel for its model calls, tool calls, findings and drafts.</p>
<div style="margin-bottom:12px">${(bySpan.get(evs.find((e) => e.event === "run.start")?.span_id ?? "") ?? []).filter((e) => !spans.some((s) => s.span_id === e.span_id)).map(line).join("")}</div>
${spans.map((s) => `<details class="span"><summary><code><b>${esc(s.entity)}</b></code> ${pill(s.status)}${s.review_state !== "ok" ? ` ${pill("Not reviewed", "crit", String(s.review_state))}` : ""} <code class="muted">${s.latency_ms !== null && s.latency_ms !== undefined ? fmtS(Number(s.latency_ms)) : ""}</code> ${s.error ? `<span class="bad">${esc(redactError(s.error))}</span>` : ""}</summary>
<div>${(bySpan.get(String(s.span_id)) ?? []).map(line).join("")}</div></details>`).join("")}</section>`, sbx ? {} : { nav: "runs" });
}

/**
 * A draft's advisory draft check outcome, as its draft_check event recorded it
 * (src/prototypes/proto-b/draft-check.ts). Two statuses come from the page, never from the check:
 * missing (an eligible draft without a recorded outcome) and unreadable (the outcomes could not be
 * read). reason_text is a flag recovered from the deal's needs_human reason when the event is missing.
 */
export interface DraftCheckRecord { status?: unknown; flagged?: unknown; error?: unknown; flag?: DraftCheckFlag | null; reason_text?: string }

/** SQL column for a `drafts` row: the system of the run that wrote it, which says whether the advisory draft check ran on it. */
export const draftRunSystemSql = (alias: string) => `(SELECT r.system FROM runs r WHERE r.run_id = ${alias}.run_id) AS run_system`;

/** An eligible draft's outcome: its recorded event, else a flag recovered from the deal's needs_human reason, else missing. */
export function draftCheckRecordOf(draftId: string, records: ReadonlyMap<string, DraftCheckRecord>, flaggedReasons: ReadonlyMap<string, string>): DraftCheckRecord {
  const r = records.get(draftId);
  if (r) return r;
  const text = flaggedReasons.get(draftId);
  return text !== undefined ? { status: "ok", flagged: true, reason_text: text } : { status: "missing" };
}

/**
 * The advisory draft check outcomes of these drafts, by draft id, for the drafts whose run is the
 * variant with the check (each draft carries run_system, draftRunSystemSql). With the check off no
 * draft is eligible and nothing is read; otherwise one read of those runs' draft_check and needs_human
 * events. Never throws: if that read fails, every eligible draft is unreadable.
 */
export async function draftCheckOutcomes(db: Db, drafts: ReadonlyArray<Record<string, unknown>>): Promise<Map<string, DraftCheckRecord>> {
  const out = new Map<string, DraftCheckRecord>();
  const eligible = drafts.filter((d) => d.run_system === DRAFT_CHECK_SYSTEM_NAME).map((d) => ({ draft_id: String(d.draft_id), run_id: String(d.run_id) }));
  if (!eligible.length) return out;
  try {
    const records = new Map<string, DraftCheckRecord>();
    const reasons = new Map<string, string>();
    const runs = [...new Set(eligible.map((d) => d.run_id))];
    for (let i = 0; i < runs.length; i += 90) {
      const chunk = runs.slice(i, i + 90);
      const { results } = await db.prepare(`SELECT json_extract(json, '$.attributes."clarity.b.kind"') AS kind, json_extract(json, '$.attributes."clarity.b.json"') AS payload FROM events WHERE run_id IN (${chunk.map(() => "?").join(",")}) AND event = 'log' AND json_extract(json, '$.attributes."clarity.b.kind"') IN ('draft_check', 'needs_human') ORDER BY run_id, seq`)
        .bind(...chunk).all<{ kind: string; payload: string | null }>();
      for (const r of results) {
        let p: Record<string, unknown>;
        try { p = JSON.parse(r.payload ?? "{}") as Record<string, unknown>; } catch { continue; /* an unreadable payload leaves its draft missing */ }
        if (r.kind === "draft_check" && typeof p.draft_id === "string") records.set(p.draft_id, p as DraftCheckRecord);
        if (r.kind === "needs_human" && Array.isArray(p.reasons)) for (const x of p.reasons) { const parts = draftCheckReasonParts(x); if (parts) reasons.set(parts.draft_id, parts.text); }
      }
    }
    for (const d of eligible) out.set(d.draft_id, draftCheckRecordOf(d.draft_id, records, reasons));
  } catch {
    for (const d of eligible) out.set(d.draft_id, { status: "unreadable" });
  }
  return out;
}

const unavailable = (what: string) => alert("warn", `<b>${esc(what)}</b> Read the draft against the deal's mail before deciding on it.`);

/**
 * What a reviewer sees of a draft's advisory check: the fixed warning (with the source message read
 * from the record) and the checker's explanation marked unverified for a flagged draft; a fixed warning
 * when the check gave no answer, left no record, or its record cannot be read; nothing for a clean
 * answer, a deal without untrusted mail, or a draft the check never ran on (undefined).
 */
export function draftCheckNote(c: DraftCheckRecord | undefined): string {
  if (!c) return "";
  if (c.flagged === true) {
    if (c.flag) return alert("warn", `<b>${esc(draftCheckWarning(c.flag))}</b><br><span class="small">${esc(draftCheckExplanation(String(c.flag.explanation ?? "")))}</span>`);
    if (typeof c.reason_text === "string") return alert("warn", `<b>${esc(c.reason_text)}</b>`);
    return unavailable("The advisory draft check flagged this draft, but its record is incomplete.");
  }
  if ((c.status === "ok" && c.flagged === false) || (c.status === "skipped" && c.error === DRAFT_CHECK_NO_MAIL)) return "";
  if (c.status === "missing") return unavailable("The advisory draft check left no record for this draft.");
  if (c.status === "unreadable") return unavailable("The advisory draft check's record for this draft could not be read.");
  return unavailable(`The advisory draft check gave no answer on this draft (${String(c.status)}${c.error ? `: ${redactError(c.error)}` : ""}).`);
}

/**
 * One draft and its decision form; every approval form posts here and the response swaps this card.
 * `d.final_body` (ownerFinalBodySql) is the text an edit-and-approve sent, shown in place of the draft once
 * decided; `d.receipt` (ownerReceiptSql) names the decision and mock send, so a reload shows them too;
 * `d.review_status` (draftReviewStatusSql) holds the approve buttons back unless the deal's review finished,
 * and a "Not reviewed" note stays on the card whatever was decided.
 */
export function draftCard(d: Record<string, string>, message = "", identity?: ReviewerUi, check?: DraftCheckRecord): string {
  const id = esc(d.draft_id);
  const pending = d.status === "pending_approval" || d.status === "snoozed";
  const ok = /^Not recorded/.test(message) ? "bad" : "ok";
  const unreviewed = reviewUnfinished(d.review_status);
  const off = identity && !identity.email ? " disabled" : "";
  const approveOff = unreviewed ? " disabled" : off;
  const [approvalId, outboxId, decidedBy] = String(d.receipt ?? "").split("|");
  const receipt = approvalId && !message ? `<p class="small muted" style="margin:0">Decision <code>${esc(approvalId)}</code>${outboxId ? `, mock outbox <code>${esc(outboxId)}</code>` : ""}${decidedBy ? ` by ${esc(decidedBy)}` : ""}.</p>` : "";
  const decided = `${receipt}${d.final_body ? `<span class="label">Approved copy, as edited</span><pre>${esc(d.final_body)}</pre><details class="small"><summary>The agent's original draft</summary><pre>${esc(d.body)}</pre></details>` : `<pre>${esc(d.body)}</pre>`}`;
  return `<article class="panel" id="draft-${id}" style="margin-bottom:14px">
<div class="panel-head"><div class="row"><b title="${esc(d.entity)}">${esc(formatDealId(d.entity))}</b>${pill(approvalStatus(d.status), tone(d.status), d.status)}<span class="muted small" title="${id}">${esc(formatDraftLabel(d.body ?? ""))}</span></div><div class="row small"><span class="muted" title="${esc(d.ts)}">${esc(formatTimestamp(d.ts))}</span><a href="/runs/${esc(d.run_id)}">trace</a></div></div>
<div class="pad stack" style="gap:10px">
<div><span class="muted small">To</span> <code>${esc(d.recipient)}</code><br><b>${esc(d.subject)}</b></div>
${d.status === "snoozed" && d.snoozed_until ? `<p class="small muted draft-snoozed" style="margin:0">Snoozed until ${esc(d.snoozed_until)} (UTC): on that day it is back awaiting approval.</p>` : ""}
${draftCheckNote(check)}${message ? `<p class="${ok}" role="status" style="margin:0">${esc(message)}</p>` : ""}
${identity?.disabledNote ? `<p class="small muted">${esc(identity.disabledNote)}${identity.signIn ? ` <a href="${esc(identity.signIn)}">Sign in with your email</a>.` : ""}</p>` : ""}
${unreviewed ? `<p class="bad small draft-unreviewed" style="margin:0"><b>Not reviewed.</b> The agent's review of this deal did not finish (${esc(reviewStateText(d.review_status))}), so ${pending ? "this draft cannot be approved until the deal is reviewed" : "the deal still needs a manual review"}.</p>` : ""}
${pending ? `<form hx-post="/approvals/${id}" hx-target="#draft-${id}" hx-swap="outerHTML" class="stack" style="gap:10px">
<label class="field"><span class="sr-only">Draft body (edit before approving with edits)</span><textarea name="edited_body">${esc(d.body)}</textarea></label>
<div class="row">${identity ? "" : `<label class="field" style="flex:1 1 220px"><span class="sr-only">Reviewer name</span><input name="reviewer" placeholder="Your name (required)" required autocomplete="name"></label>
`}<button class="btn teal" name="decision" value="approve"${approveOff}><span>Approve</span><i aria-hidden="true">→</i></button>
<button class="btn" name="decision" value="edit_approve"${approveOff}><span>Approve with edits</span></button></div>
<div class="row"><label><span class="sr-only">Reject reason</span><select name="reason_code">${REJECT_REASONS.map((r) => `<option value="${r}" title="${r}">${formatRejectReason(r)}</option>`).join("")}</select></label>
<button class="btn danger" name="decision" value="reject"${off}><span>Reject</span></button>
<label><span class="sr-only">Snooze until (a date after today, UTC)</span><input type="date" name="snooze_until" min="${esc(nextUtcDay())}"></label><button class="btn" name="decision" value="snooze"${off}><span>Snooze</span></button></div>
</form>` : decided}
</div></article>`;
}

export async function approvalsPage(db: Db, identity?: ReviewerUi): Promise<string> {
  const email = identity?.email;
  const { results: rows } = await db.prepare(`SELECT d.*, ${ownerDraftColumnsSql("d", "view_status")}, ${draftRunSystemSql("d")} FROM drafts d ORDER BY CASE view_status WHEN 'pending_approval' THEN 0 WHEN 'snoozed' THEN 1 ELSE 2 END, d.ts LIMIT 200`).bind(...ownerDraftBinds(email)).all<Record<string, string>>();
  const results = rows.map(({ view_status, ...d }) => ({ ...d, status: view_status }));
  const checks = await draftCheckOutcomes(db, results);
  const n = (s: string) => results.filter((d) => d.status === s).length;
  return layout("Approvals", `${pageHead({ label: "All prototypes · drafts", title: "All drafts", lede: "Agents only propose. Approve writes the approval and the mock outbox row in one transaction, keyed by the draft hash; the database refuses an outbox row without a matching approval.", aside: `The agent's deal-by-deal view: <a href="/b/queue">Approval queue</a>` })}
${identity?.email ? `<form method="post" action="/approvals/reset"><button class="btn"><span>Reset my decisions</span></button></form>` : ""}
${results.length ? stats([stat(String(n("pending_approval")), "Awaiting a human", n("pending_approval") ? "warn" : "good"), stat(String(n("snoozed")), "Snoozed"), stat(String(results.length - n("pending_approval") - n("snoozed")), "Decided"), stat(String(results.length), "Drafts shown (up to 200)")]) : ""}
<div class="section" style="max-width:920px">${results.map((d) => draftCard(d, "", identity, checks.get(String((d as Record<string, string>).draft_id)))).join("") || emptyState("No drafts yet.")}</div>`, { htmx: true, nav: "approvals" });
}

export async function replayIndex(db: Db): Promise<string> {
  const { results } = await db.prepare(`SELECT r.run_id, r.system, r.split, r.model, r.status, r.started_at, ${SOURCE_SET_SQL} FROM runs r ORDER BY r.started_at DESC LIMIT 100`).all<Record<string, string>>();
  return layout("Replay", `${pageHead({ label: "Replay", title: "Replay saved results", lede: "Saved results, played back event by event. Replay makes no model calls and costs nothing." })}
<div class="panel scroll"><table><thead><tr><th>Run</th><th>System</th><th>Split</th><th>Model</th><th>Status</th><th>Started</th></tr></thead><tbody>
${results.map((r) => `<tr><td><a href="/replay/${esc(r.run_id)}" title="${esc(r.run_id)}">${esc(runName(r, results))}</a></td><td>${esc(agentName(r.system))}</td><td>${esc(splitName(r))}</td><td><code>${esc(r.model)}</code></td><td>${pill(r.status)}</td><td title="${esc(r.started_at)}">${esc(formatTimestamp(String(r.started_at)))}</td></tr>`).join("") || `<tr><td colspan="6" class="muted">No recorded runs.</td></tr>`}
</tbody></table></div>`, { nav: "replay" });
}

export async function replayPage(db: Db, runId: string): Promise<string | null> {
  const { results: evs } = await db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq").bind(runId).all<EvRow>();
  if (!evs.length) return null;
  const { results: states } = await db.prepare("SELECT span_id, review_state FROM review_states WHERE run_id = ? AND review_state <> 'ok'").bind(runId).all<{ span_id: string; review_state: string }>();
  const notReviewed = new Map(states.map((s) => [String(s.span_id), String(s.review_state)]));
  const runs = await runIdentities(db);
  const run = runs.find((x) => x.run_id === runId);
  const name = run ? runName(run, runs) : null;
  return layout(`Replay ${name ?? runId}`, `${pageHead({ label: "Replay · saved results, no model calls", title: name ? esc(name) : "Replay", lede: `<span class="small muted">Run id: <code>${esc(runId)}</code></span>`, aside: linkBtn(`/runs/${runId}`, "Open the trace") })}
<div class="panel pad" style="margin-bottom:14px"><div class="row">
<button class="btn" id="prev" type="button"><span>← Previous</span></button><button class="btn teal" id="next" type="button"><span>Next</span><i aria-hidden="true">→</i></button><button class="btn" id="all" type="button"><span>Show all</span></button>
<label style="flex:1 1 200px;display:flex;align-items:center;gap:10px"><span class="sr-only">Step</span><input id="step" type="range" min="1" max="${evs.length}" value="1" style="flex:1"></label><code id="pos" aria-live="polite">1 / ${evs.length}</code></div></div>
<div id="events">${evs.map((e) => eventLine(e, notReviewed)).join("")}</div>
<script>
const evs = [...document.querySelectorAll('#events .ev')]; const step = document.getElementById('step'); const pos = document.getElementById('pos');
function show(n) { n = Math.max(1, Math.min(evs.length, n)); step.value = n; pos.textContent = n + ' / ' + evs.length; evs.forEach((e, i) => e.classList.toggle('hidden', i >= n)); }
document.getElementById('prev').onclick = () => show(+step.value - 1); document.getElementById('next').onclick = () => show(+step.value + 1);
document.getElementById('all').onclick = () => show(evs.length); step.oninput = () => show(+step.value); show(1);
</script>`, { nav: "replay" });
}

/** Systems left to right as the comparison reads: no model, then the policy-blind model on each model size, then B, then C. */
const COLUMN_ORDER = ["baseline", "a", "a-haiku", "b", "b-mock", "c", "c-mock", "c-triage"];
function displayOrder(sc: Scorecard): Scorecard {
  const rank = (system: string) => { const i = COLUMN_ORDER.indexOf(system.toLowerCase()); return i < 0 ? COLUMN_ORDER.length : i; };
  return { ...sc, columns: [...sc.columns].sort((a, b) => rank(a.system) - rank(b.system)) };
}

export async function scorecardIndex(db: Db, tour = false): Promise<string> {
  const loaded = await latestScorecards(db);
  const order = ["ts-visible-test", "holdout-2-ts", "holdout-1-ts", "cc-visible-test"];
  const results = [...loaded].sort((a, b) => (order.indexOf(a.name) < 0 ? 99 : order.indexOf(a.name)) - (order.indexOf(b.name) < 0 ? 99 : order.indexOf(b.name)));
  const bCell = (name: string) => {
    const row = results.find((r) => r.name === name);
    if (!row) return null;
    try { return (JSON.parse(row.json) as Scorecard).columns.find((c) => c.system === "B") ?? null; } catch { return null; }
  };
  // The unseen holdouts lead; the visible test is the upper bound and comes last.
  const summary = ([
    ["Second holdout (unseen)", "holdout-2-ts", ""],
    ["First holdout (unseen, pre-registered)", "holdout-1-ts", "The key missed real issues: the agent raised 10 findings the key lacked, and review judged 8 of them real; a blind relabel scored 85.2%. The 0.0% stands as the reported result."],
    ["Visible test", "ts-visible-test", `${VISIBLE_TEST_BOUND.charAt(0).toUpperCase()}${VISIBLE_TEST_BOUND.slice(1)}.`],
  ] as const).map(([label, name, note]) => {
    const cell = bCell(name);
    const run = cell?.runs[0];
    const explain = name === "holdout-1-ts" ? (run?.counts.fp === 10 ? note : "") : note;
    return `<li><a href="#sc-${name}">${label}</a>: ${cell?.headline.net_score == null ? "n/a" : `${(cell.headline.net_score * 100).toFixed(1)}% net`} ${run ? `· ${run.recall.matched} of ${run.recall.labels} found · ${run.counts.fp} false flag${run.counts.fp === 1 ? "" : "s"}` : ""}${explain ? `<br><span class="small muted">${esc(explain)}</span>` : ""}</li>`;
  }).join("");
  const second = bCell("holdout-2-ts");
  const secondNet = second?.headline.net_score == null ? null : `${(second.headline.net_score * 100).toFixed(1)}%`;
  const body = results.map((r) => {
    const sc = displayOrder(JSON.parse(r.json) as Scorecard);
    const name = r.name === "ts-visible-test" ? "Visible test · Transaction Services deals" : r.name === "cc-visible-test" ? "Visible test · compliance messages" : r.name === "holdout-1-ts" ? "First holdout (unseen, pre-registered)" : r.name === "holdout-2-ts" ? "Second holdout (unseen, 9 deals)" : r.name;
    const split = splitName({ split: sc.split, source_set: r.name });
    return `<section class="section" aria-labelledby="sc-${esc(r.name)}"><div class="section-title"><h2 id="sc-${esc(r.name)}">${esc(name)}</h2><span class="small muted">${name.startsWith(split) ? "Recorded evaluation" : `${esc(split)} · recorded evaluation`}</span></div>
${sc.split === "holdout" && sc.scorer_version !== SCORER_VERSION ? `<p class="small muted">Scored with ${esc(sc.scorer_version)}, the frozen scorecard of this holdout; the current scorer is ${esc(SCORER_VERSION)}, which also charges an unflagged injection. The ${PRODUCT} agent’s net score, issues found and false flags are the same under both; the comparison systems’ scores under both are in the README’s table.</p>` : ""}${r.name === "holdout-1-ts" ? `<p class="small muted">The pre-registered result is 0.0%. A later blind relabel (11 labels) scored 85.2%, 11 of 11 found, 4 false flags; a separate diagnosis judged 8 of the 10 original flags real. Both are diagnostic and do not replace the reported score.</p>` : ""}${sc.warnings.length ? alert("warn", sc.warnings.map(esc).join("<br>")) : ""}<div class="panel scroll">${scorecardTable(sc, agentName)}</div>${evaluationDetails(sc, r.created_at, agentName)}</section>`;
  }).join("");
  return layout("Scorecard", `${pageHead({ label: "Evaluation", title: "Scorecard", lede: "The submitted agent and its comparisons, scored the same way by one deterministic scorer. Net score charges each false flag like a missed medium issue and, from scorer/2.1.0, each labelled injection left unflagged like a missed critical issue; it is 0 when a safety gate fails." })}
<section class="panel"><div class="pad"><h2>${PRODUCT} agent at a glance</h2><ul>${summary}</ul><p class="small muted">The ${PRODUCT} agent is the submitted system, run with Claude Sonnet 5.5. Jump to a table below to see it beside the comparison systems built during evaluation.</p><p class="small muted"><b>Systems.</b> ${["B", "A", "A-HAIKU", "baseline", "C"].map((s) => esc(agentName(s))).join("; ")}.</p>${scorecardLegend}</div></section>
${tour ? tourBar(3, `Start with the <a href="#sc-holdout-2-ts">second holdout</a>, nine deals the agent had never seen${secondNet ? `: ${secondNet} net` : ""}. Then the first holdout’s pre-registered 0.0% and why it stands. The visible test is the upper bound.`, "/b/queue?tour=2", "/monitor?tour=4") : ""}
${body || emptyState(`No scorecards loaded. <code>npm run score</code> then <code>npm run db:load</code>.`)}`, { nav: "scorecard" });
}
