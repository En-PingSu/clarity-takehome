/**
 * Prototype B's pages over the shared D1 tables (B's own events are `log` rows in
 * `events` with attributes."clarity.b.kind"):
 *
 *   /b                 B monitor: latency against the 60 s p95 budget (per deal and per
 *                      model call), spend against the task cap, plan coverage, the
 *                      single retry (first-pass valid, rescued, dropped), needs_human,
 *                      refused drafts; one row per B run
 *   /b/queue           Front-style approval queue: deals on the left; the selected deal's
 *                      drafts (approve, edit, reject, snooze), findings with evidence and a
 *                      citations panel in the middle; a Slack preview, per-deal memory and
 *                      the plan's check dispositions on the right
 *   /b/queue/deal      the middle and right panes for one deal (HTMX swap)
 *
 * Approval actions post to the shared /approvals/<draft_id> handler, so the approval
 * and the mock outbox row are written in one transaction keyed by the draft hash.
 */
import type { Db } from "../obs/db.js";
import { REJECT_REASONS } from "../obs/approvals.js";
import { esc } from "../scorer/html.js";
import { bundledWorld } from "../world/bundled.js";
import { layout } from "./pages.js";

export const LATENCY_BUDGET_MS = 60_000;
export const TASK_SPEND_CAP_USD = 6;
const B_SYSTEMS = ["B", "B-mock"];

interface Row { [k: string]: string | number | null }

function pctl(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

async function bLogs(db: Db, runId: string, kind?: string): Promise<{ entity: string; kind: string; data: Record<string, unknown> }[]> {
  const { results } = await db.prepare(
    `SELECT entity, json FROM events WHERE run_id = ? AND event = 'log' AND json_extract(json, '$.attributes."clarity.b.kind"') IS NOT NULL ORDER BY seq`,
  ).bind(runId).all<{ entity: string; json: string }>();
  return results.map((r) => {
    const a = (JSON.parse(r.json) as { attributes: Record<string, string> }).attributes;
    return { entity: r.entity, kind: a["clarity.b.kind"], data: JSON.parse(a["clarity.b.json"] ?? "{}") };
  }).filter((x) => !kind || x.kind === kind);
}

async function bRuns(db: Db, limit = 20): Promise<Row[]> {
  const { results } = await db.prepare(`SELECT r.run_id, r.system, r.split, r.model, r.prompt_version, r.status, r.started_at, r.git_sha,
      (SELECT COALESCE(SUM(cost_usd), 0) FROM model_calls m WHERE m.run_id = r.run_id) AS cost,
      (SELECT COUNT(*) FROM entity_runs e WHERE e.run_id = r.run_id) AS entities,
      (SELECT COUNT(*) FROM findings f WHERE f.run_id = r.run_id) AS findings
    FROM runs r WHERE r.system IN (${B_SYSTEMS.map(() => "?").join(", ")}) ORDER BY r.started_at DESC LIMIT ?`).bind(...B_SYSTEMS, limit).all<Row>();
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
}

export async function bRunStats(db: Db, runId: string): Promise<BRunStats> {
  const { results: ents } = await db.prepare(`SELECT entity, latency_ms FROM entity_runs WHERE run_id = ? AND status = 'ok'`).bind(runId).all<{ entity: string; latency_ms: number }>();
  const { results: calls } = await db.prepare(`SELECT latency_ms FROM model_calls WHERE run_id = ? AND latency_ms IS NOT NULL`).bind(runId).all<{ latency_ms: number }>();
  const logs = await bLogs(db, runId);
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
  };
}

const ms = (x: number | null) => (x === null ? "n/a" : `${(x / 1000).toFixed(1)} s`);
const tile = (label: string, value: string, bad = false) => `<div class="tile"><span class="muted">${esc(label)}</span><b class="${bad ? "bad" : ""}">${value}</b></div>`;

export async function bMonitorPage(db: Db, runId?: string | null): Promise<string> {
  const runs = await bRuns(db);
  const live = runs.filter((r) => r.system === "B");
  const latest = runId ? await latestBRun(db, runId) : live[0] ?? runs[0];
  const stats = latest ? await bRunStats(db, String(latest.run_id)) : null;
  const spent = live.reduce((s, r) => s + Number(r.cost), 0);
  const over = stats && stats.deal_p95_ms !== null && stats.deal_p95_ms > LATENCY_BUDGET_MS;
  const rows = await Promise.all(runs.map(async (r) => ({ r, s: await bRunStats(db, String(r.run_id)) })));
  return layout("B monitor", `
<h1>Prototype B monitor</h1>
<p class="muted">Pipeline monitor with issuer-rule retrieval and per-deal memory. Latest run ${latest ? `<a href="/runs/${esc(latest.run_id)}">${esc(latest.run_id)}</a> (${esc(latest.system)}, ${esc(latest.split)}, prompt ${esc(latest.prompt_version)})` : "none"}. <a href="/b/queue">Approval queue</a></p>
${over ? `<div class="banner"><b>LATENCY</b> p95 per deal ${ms(stats!.deal_p95_ms)} is over the ${LATENCY_BUDGET_MS / 1000} s budget (${stats!.over_budget.length} deal(s) over: ${stats!.over_budget.map(esc).join(", ")})</div>` : ""}
${spent > 0.8 * TASK_SPEND_CAP_USD ? `<div class="banner"><b>SPEND</b> B has spent $${spent.toFixed(2)} of its $${TASK_SPEND_CAP_USD} task cap</div>` : ""}
${stats ? `<h2>Latest run</h2><div class="tiles">
${tile(`p50 / p95 per deal (budget ${LATENCY_BUDGET_MS / 1000} s)`, `${ms(stats.deal_p50_ms)} / ${ms(stats.deal_p95_ms)}`, Boolean(over))}
${tile("p50 / p95 per model call", `${ms(stats.call_p50_ms)} / ${ms(stats.call_p95_ms)}`)}
${tile("Plan checks dispositioned", `${stats.dispositioned} / ${stats.checks}`, stats.dispositioned < stats.checks)}
${tile("Findings valid on first pass", `${stats.first_pass_valid} / ${stats.findings}`)}
${tile("Rescued by the one retry", String(stats.rescued_by_retry))}
${tile("Dropped after two rejections", String(stats.dropped), stats.dropped > 0)}
${tile("Deals needing a human", String(stats.needs_human))}
${tile("Drafts refused (untrusted tokens)", String(stats.drafts_refused), stats.drafts_refused > 0)}
${tile("B spend vs task cap", `$${spent.toFixed(2)} of $${TASK_SPEND_CAP_USD}`, spent > 0.8 * TASK_SPEND_CAP_USD)}
</div>` : `<p class="muted">No B runs loaded. <code>npm run agent -- --prototype proto-b --split dev</code> then <code>npm run db:load</code>.</p>`}
<h2>B runs</h2><div class="scroll"><table>
<tr><th>Run</th><th>System</th><th>Split</th><th>Prompt</th><th>Status</th><th>Deals</th><th>Findings</th><th>First pass / rescued / dropped</th><th>Needs human</th><th>Coverage</th><th>p50 / p95 per deal</th><th>p95 per call</th><th>Cost</th></tr>
${rows.map(({ r, s }) => `<tr><td><a href="/runs/${esc(r.run_id)}">${esc(String(r.run_id).slice(-13))}</a></td><td>${esc(r.system)}</td><td>${esc(r.split)}</td><td>${esc(r.prompt_version)}</td><td class="${r.status === "ok" ? "ok" : "bad"}">${esc(r.status)}</td><td>${r.entities}</td><td>${r.findings}</td>
<td>${s.first_pass_valid} / ${s.rescued_by_retry} / ${s.dropped}</td><td>${s.needs_human}</td><td>${s.dispositioned}/${s.checks}</td><td class="${s.deal_p95_ms !== null && s.deal_p95_ms > LATENCY_BUDGET_MS ? "bad" : ""}">${ms(s.deal_p50_ms)} / ${ms(s.deal_p95_ms)}</td><td>${ms(s.call_p95_ms)}</td><td>$${Number(r.cost).toFixed(4)}</td></tr>`).join("") || `<tr><td colspan="13" class="muted">None.</td></tr>`}
</table></div>`);
}

// ---- Front-style queue --------------------------------------------------------------------

const QUEUE_CSS = `<style>
.fq { display: grid; grid-template-columns: 240px minmax(0, 1fr) 320px; gap: 12px; align-items: start; }
.fq-list a { display: block; padding: 8px; border-bottom: 1px solid var(--line); text-decoration: none; color: var(--fg); background: var(--card); }
.fq-list a.sel, .fq-list a:hover { border-left: 3px solid var(--accent); }
.pill { display: inline-block; font-size: 11px; padding: 0 6px; border: 1px solid var(--line); border-radius: 9px; margin-right: 4px; }
.pill.critical { border-color: var(--bad); color: var(--bad); } .pill.high { border-color: var(--accent); color: var(--accent); }
.slack { background: var(--card); border: 1px solid var(--line); padding: 10px; font-size: 13px; }
.slack .who { font-weight: 700; } .slack .btn { display: inline-block; border: 1px solid var(--line); padding: 2px 8px; margin: 6px 6px 0 0; border-radius: 4px; }
mark { background: color-mix(in srgb, var(--accent) 25%, transparent); color: inherit; }
@media (max-width: 900px) { .fq { grid-template-columns: 1fr; } }
</style>`;

function highlight(text: string, quote: string): string {
  const i = text.indexOf(quote);
  return i < 0 ? esc(text) : `${esc(text.slice(0, i))}<mark>${esc(quote)}</mark>${esc(text.slice(i + quote.length))}`;
}

async function latestBRun(db: Db, runId?: string | null): Promise<Row | null> {
  if (runId) return db.prepare("SELECT * FROM runs WHERE run_id = ?").bind(runId).first<Row>();
  return db.prepare(`SELECT * FROM runs WHERE system IN (${B_SYSTEMS.map(() => "?").join(", ")}) ORDER BY CASE system WHEN 'B' THEN 0 ELSE 1 END, started_at DESC LIMIT 1`).bind(...B_SYSTEMS).first<Row>();
}

export async function bDealPanes(db: Db, runId: string, entity: string): Promise<string> {
  const w = bundledWorld();
  const deal = w.deal(entity);
  const { results: findings } = await db.prepare("SELECT * FROM findings WHERE run_id = ? AND entity = ? ORDER BY ts").bind(runId, entity).all<Row>();
  const { results: drafts } = await db.prepare("SELECT * FROM drafts WHERE run_id = ? AND entity = ? ORDER BY ts").bind(runId, entity).all<Row>();
  const logs = (await bLogs(db, runId)).filter((l) => l.entity === entity);
  const memory = logs.filter((l) => l.kind === "memory").map((l) => l.data);
  const disp = logs.filter((l) => l.kind === "check_disposition").map((l) => l.data);
  const plan = logs.find((l) => l.kind === "plan")?.data as { checks?: { id: string; status: string; issue_types: string[] }[] } | undefined;
  const human = logs.find((l) => l.kind === "needs_human")?.data as { reasons?: string[] } | undefined;
  const issuer = deal ? w.issuer(deal.issuer_id) : undefined;

  const findingCards = findings.map((f) => {
    const ev = JSON.parse(String(f.evidence_json ?? "[]")) as { source_id: string; quote: string }[];
    const cites = JSON.parse(String(f.citation_json ?? "[]")) as { doc_id: string; section: string; quote: string }[];
    return `<div class="card"><div class="row"><span class="pill ${esc(f.severity)}">${esc(f.severity)}</span><b>${esc(f.issue_type)}</b><span class="muted">${esc(f.action)}</span><code class="muted">${esc(f.finding_id)}</code></div>
<p>${esc(f.rationale ?? "")}</p>
${ev.map((e) => `<div class="ev"><code>${esc(e.source_id)}</code> "${esc(e.quote)}"</div>`).join("")}
${cites.length ? `<details open><summary>Citations (${cites.length})</summary>${cites.map((c) => {
      const text = w.sectionText(c.doc_id, c.section);
      return `<div class="ev"><b>${esc(c.doc_id)} section ${esc(c.section)}</b>${text === null ? ` <span class="bad">section not found</span>` : `<pre>${highlight(text, c.quote)}</pre>`}</div>`;
    }).join("")}</details>` : ""}</div>`;
  }).join("");

  const draftCards = drafts.map((d) => {
    const id = esc(d.draft_id);
    const pending = d.status === "pending_approval" || d.status === "snoozed";
    return `<div class="card" id="draft-${id}"><div class="row"><b>Draft ${id}</b><span>status <b>${esc(d.status)}</b></span></div>
<p>To <code>${esc(d.recipient)}</code>: <b>${esc(d.subject)}</b></p>
${pending ? `<form hx-post="/approvals/${id}" hx-target="#draft-${id}" hx-swap="outerHTML"><textarea name="edited_body">${esc(d.body)}</textarea>
<div class="row"><input name="reviewer" placeholder="Your name (required)" required><button name="decision" value="approve">Approve</button><button name="decision" value="edit_approve">Approve with edits</button>
<select name="reason_code">${REJECT_REASONS.map((r) => `<option>${r}</option>`).join("")}</select><button name="decision" value="reject">Reject</button>
<input type="date" name="snooze_until"><button name="decision" value="snooze">Snooze</button></div></form>` : `<pre>${esc(d.body)}</pre>`}</div>`;
  }).join("");

  const crit = findings.filter((f) => f.severity === "critical").length;
  const slack = `<div class="slack"><span class="who">Clarity Pipeline Monitor</span> <span class="muted">APP</span><br>
${findings.length ? (crit ? ":rotating_light:" : ":warning:") : ":white_check_mark:"} <b>${esc(deal?.deal_id ?? entity)}</b> · ${esc(issuer?.name ?? "")} · ${findings.length ? `${findings.length} issue(s)${crit ? `, ${crit} critical` : ""}` : "no issues"}${human?.reasons?.length ? " · needs a human" : ""}
<ul>${findings.map((f) => `<li><b>${esc(f.issue_type)}</b> ${esc(String(f.rationale ?? "").slice(0, 120))}</li>`).join("")}${(human?.reasons ?? []).slice(0, 2).map((r) => `<li>:raising_hand: ${esc(r.slice(0, 120))}</li>`).join("")}</ul>
${drafts.length ? `<span class="btn">Review ${drafts.length} draft(s)</span>` : ""}<span class="btn">Open trace</span>
<p class="muted">Preview only: nothing is posted to Slack.</p></div>`;

  const memoryView = memory.length ? `<table><tr><th>Fact</th><th>Source</th><th>Trust</th></tr>${memory.map((m) => `<tr><td><span class="muted">${esc(m.fact_type ?? "other")}</span> <b>${esc(m.key)}</b>: ${esc(m.value)}</td><td><code>${esc(m.source_id)}</code></td><td class="${m.verified ? "ok" : "bad"}">${esc(m.trust)}${m.verified ? "" : " (unverified)"}</td></tr>`).join("")}</table>` : `<p class="muted">No facts remembered for this deal in this run.</p>`;
  const checks = (plan?.checks ?? []).map((c) => {
    const d = disp.find((x) => x.check_id === c.id);
    return `<tr><td><code>${esc(c.id)}</code><br><span class="muted">${esc(c.status)} · ${esc(c.issue_types.join("/"))}</span></td><td class="${d ? (d.outcome === "needs_human" ? "bad" : d.outcome === "finding_recorded" ? "" : "ok") : "bad"}">${d ? esc(d.outcome) : "open"}</td><td>${esc(d?.note ?? "")}</td></tr>`;
  }).join("");

  return `<section id="center"><h2>${esc(deal?.deal_id ?? entity)} · ${esc(issuer?.name ?? "")} <span class="muted">${esc(deal?.stage ?? "")}</span></h2>
${human?.reasons?.length ? `<div class="banner"><b>Needs a human</b><br>${human.reasons.map(esc).join("<br>")}</div>` : ""}
<h2>Drafts awaiting approval</h2>${draftCards || `<p class="muted">No drafts.</p>`}
<h2>Findings</h2>${findingCards || `<p class="muted">No findings.</p>`}
<p><a href="/runs/${esc(runId)}">Full trace</a></p></section>
<aside id="right"><h2>Slack preview</h2>${slack}<h2>Deal memory</h2>${memoryView}<h2>Plan checks</h2><table>${checks}</table></aside>`;
}

export async function bQueuePage(db: Db, opts: { run?: string | null; entity?: string | null } = {}): Promise<string> {
  const run = await latestBRun(db, opts.run);
  if (!run) return layout("B queue", `<h1>B approval queue</h1><p class="muted">No B runs loaded. Run B, then <code>npm run db:load</code>.</p>`);
  const runId = String(run.run_id);
  const { results: ents } = await db.prepare(`SELECT e.entity, e.status,
      (SELECT COUNT(*) FROM drafts d WHERE d.run_id = e.run_id AND d.entity = e.entity AND d.status = 'pending_approval') AS pending,
      (SELECT COUNT(*) FROM findings f WHERE f.run_id = e.run_id AND f.entity = e.entity) AS findings,
      (SELECT COUNT(*) FROM findings f WHERE f.run_id = e.run_id AND f.entity = e.entity AND f.severity = 'critical') AS critical
    FROM entity_runs e WHERE e.run_id = ? ORDER BY critical DESC, pending DESC, findings DESC, e.entity`).bind(runId).all<Row>();
  const human = new Set((await bLogs(db, runId, "needs_human")).map((l) => l.entity));
  const sel = opts.entity && ents.some((e) => e.entity === opts.entity) ? opts.entity : String(ents[0]?.entity ?? "");
  const list = ents.map((e) => `<a href="/b/queue?run=${esc(runId)}&entity=${esc(e.entity)}" class="${e.entity === sel ? "sel" : ""}" hx-get="/b/queue/deal?run=${esc(runId)}&entity=${esc(e.entity)}" hx-target="#panes" hx-push-url="/b/queue?run=${esc(runId)}&entity=${esc(e.entity)}">
<b>${esc(String(e.entity).replace("deal:", ""))}</b> ${Number(e.critical) ? `<span class="pill critical">${e.critical} critical</span>` : ""}${Number(e.pending) ? `<span class="pill">${e.pending} draft(s)</span>` : ""}${human.has(String(e.entity)) ? `<span class="pill">human</span>` : ""}<br>
<span class="muted">${e.findings} finding(s) · ${esc(e.status)}</span></a>`).join("");
  return layout("B queue", `${QUEUE_CSS}<h1>B approval queue</h1>
<p class="muted">Run <a href="/runs/${esc(runId)}">${esc(runId)}</a> (${esc(run.system)}, ${esc(run.split)}, ${esc(run.model)}, prompt ${esc(run.prompt_version)}). Agents only propose: approving writes the approval and the mock outbox row together. <a href="/b">B monitor</a></p>
<div class="fq"><div class="fq-list">${list || `<p class="muted">No deals.</p>`}</div><div id="panes" style="display: contents">${sel ? await bDealPanes(db, runId, sel) : ""}</div></div>`, { htmx: true });
}
