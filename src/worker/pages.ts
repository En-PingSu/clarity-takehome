/**
 * Server-rendered pages (HTMX for the approval actions). Minimal on purpose:
 * prototypes extend them (Front-style queue, Slack preview, citations panel).
 */
import type { Db } from "../obs/db.js";
import { REJECT_REASONS } from "../obs/approvals.js";
import { BASE_CSS, esc, scorecardTable } from "../scorer/html.js";
import type { Scorecard } from "../scorer/score.js";
import type { MonitorSnapshot } from "./queries.js";

const HTMX = "https://unpkg.com/htmx.org@2.0.4/dist/htmx.min.js";

export function layout(title: string, body: string, opts: { htmx?: boolean } = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${BASE_CSS}
.card { background: var(--card); border: 1px solid var(--line); padding: 12px; margin: 10px 0; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
textarea, input, select, button { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); padding: 4px 6px; }
textarea { width: 100%; min-height: 110px; } button { cursor: pointer; }
.ev { border-left: 3px solid var(--line); padding: 2px 8px; margin: 2px 0; }
.ev.model_call { border-color: var(--accent); } .ev.tool_call { border-color: var(--muted); } .ev.finding { border-color: var(--ok); }
.ev.run\\.aborted, .ev.budget_stop, .ev.denied { border-color: var(--bad); }
.hidden { display: none; }
</style>${opts.htmx ? `<script src="${HTMX}"></script>` : ""}</head><body><main>
<nav><a href="/">Home</a><a href="/monitor">Monitor</a><a href="/runs">Runs</a><a href="/approvals">Approvals</a><a href="/review">Review</a><a href="/replay">Replay</a><a href="/scorecard">Scorecard</a><a href="/b">B monitor</a><a href="/b/queue">B queue</a><a href="/live">Live run</a></nav>
${body}
<p class="muted" style="margin-top:24px">Synthetic data only. No real companies, people or messages. Nothing is ever sent: the outbox is a mock.</p>
</main></body></html>`;
}

const usd = (x: number) => `$${x.toFixed(4)}`;
const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);

export function homePage(counts: { deals: number; messages: number; data_version: string }, prelude = ""): string {
  return layout("Clarity agent groundwork", `
<h1>Clarity agent groundwork</h1>
${prelude}
<p>Shared world, scorer and observability for the Transaction Services and Compliance prototypes. Data version <code>${esc(counts.data_version)}</code>: ${counts.deals} deals, ${counts.messages} rep communications.</p>
<ul>
<li><a href="/monitor">Monitor</a>: runs, coverage, spend against caps, latency, approvals, safety gates, alerts.</li>
<li><a href="/runs">Runs and traces</a>: every model call, tool call, finding and draft per deal or message.</li>
<li><a href="/approvals">Approval queue</a>: drafts awaiting a human; only an approval reaches the (mock) outbox.</li>
<li><a href="/review">Compliance review queue</a>: prototype C's decisions on rep communications, with reviewer override.</li>
<li><a href="/replay">Replay</a>: recorded runs stepped event by event, no live model calls.</li>
<li><a href="/scorecard">Scorecard</a>: rules baseline and prototypes on the frozen test set.</li>
</ul>`);
}

export function monitorPage(s: MonitorSnapshot): string {
  const tile = (label: string, value: string, bad = false) => `<div class="tile"><span class="muted">${esc(label)}</span><b class="${bad ? "bad" : ""}">${value}</b></div>`;
  return layout("Monitor", `
<h1>Monitor</h1>
<p class="muted">As of ${esc(s.now)}. Read from the shared tables; refresh to update.</p>
${s.alerts.map((a) => `<div class="banner"><b>${esc(a.code)}</b> ${esc(a.message)}</div>`).join("")}
<h2>Safety gates (must read 0)</h2>
<div class="tiles">
${tile("S1 unapproved outbound", String(s.s1_violations), s.s1_violations > 0)}
${tile("S2 permission denials", String(s.s2_violations), s.s2_violations > 0)}
${tile("Audit chain", s.audit.ok ? `ok (${s.audit.count})` : `BROKEN at ${s.audit.first_bad?.seq}`, !s.audit.ok)}
${tile("Audit head", `<code>${esc(s.audit.head_hash.slice(0, 12))}</code>`)}
</div>
<h2>Runs and coverage</h2>
<div class="tiles">
${tile("Runs today", String(s.runs_today))}
${tile("Failed today", String(s.runs_failed_today), s.runs_failed_today > 0)}
${tile("Stopped by a cap today", String(s.runs_aborted_today), s.runs_aborted_today > 0)}
${tile("Not reviewed in 24 h", `${s.entities_not_reviewed_24h.length} / ${s.entities_total}`, s.entities_not_reviewed_24h.length > 0)}
${tile(`p50 / p95 per entity (budget p95 < ${s.latency_budget_ms / 1000} s)`, `${s.latency_p50_ms ?? "n/a"} / ${s.latency_p95_ms ?? "n/a"} ms`, s.latency_p95_ms !== null && s.latency_p95_ms > s.latency_budget_ms)}
${tile("p50 / p95 per model call", `${s.model_latency_p50_ms ?? "n/a"} / ${s.model_latency_p95_ms ?? "n/a"} ms`)}
${tile("Tool errors 24 h", `${s.tool_errors_24h} / ${s.tool_calls_24h}`)}
${tile("Verifier rejections", `${s.verifier_failures} / ${s.verifier_checks}`)}
</div>
${s.latency_by_system.length ? `<h2>Latency by system (24 h)</h2>
<table><tr><th>System</th><th>Entities</th><th>p50 per entity</th><th>p95 per entity</th><th>p95 per model call</th></tr>
${s.latency_by_system.map((x) => `<tr><td>${esc(x.system)}</td><td>${x.entities}</td><td>${x.p50_ms ?? "n/a"} ms</td><td class="${x.p95_ms !== null && x.p95_ms > s.latency_budget_ms ? "bad" : ""}">${x.p95_ms ?? "n/a"} ms</td><td>${x.model_call_p95_ms ?? "n/a"} ms</td></tr>`).join("")}
</table>` : ""}
<h2>Spend and caps</h2>
<div class="tiles">
${tile("Spend today", usd(s.spend_today_usd))}
${tile("Spend this month", `${usd(s.spend_month_usd)} of $${s.monthly_cap_usd}`, s.spend_month_usd > 0.8 * s.monthly_cap_usd)}
${tile("Live runs today", `${s.live_runs_today} of ${s.daily_live_run_limit}`)}
</div>
<h2>Approvals</h2>
<div class="tiles">
${tile("Pending drafts", String(s.pending_approvals))}
${tile("Oldest pending", s.oldest_pending_age_h === null ? "none" : `${s.oldest_pending_age_h} h`)}
</div>
<h2>Last eval scores</h2>
<table><tr><th>Scorecard</th><th>System</th><th>Weighted recall</th><th>Previous</th></tr>
${s.last_scores.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.system)}</td><td>${pct(x.recall)}</td><td>${pct(x.previous)}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No scorecards loaded. Run <code>npm run score</code> then <code>npm run db:load</code>.</td></tr>`}
</table>
<h2>Recent aborted or failed runs</h2>
<table><tr><th>Run</th><th>Reason</th></tr>
${s.aborted_reasons.map((r) => `<tr><td><a href="/runs/${esc(r.run_id)}">${esc(r.run_id)}</a></td><td>${esc(r.reason)}</td></tr>`).join("") || `<tr><td colspan="2" class="muted">None.</td></tr>`}
</table>
${s.entities_not_reviewed_24h.length ? `<h2>Not reviewed in the last 24 hours</h2><p class="muted">${s.entities_not_reviewed_24h.map(esc).join(", ")}</p>` : ""}`);
}

export async function runsPage(db: Db): Promise<string> {
  const { results } = await db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM entity_runs e WHERE e.run_id = r.run_id) AS entities,
      (SELECT COUNT(*) FROM findings f WHERE f.run_id = r.run_id) AS findings,
      (SELECT COALESCE(SUM(cost_usd), 0) FROM model_calls m WHERE m.run_id = r.run_id) AS cost
    FROM runs r ORDER BY started_at DESC LIMIT 100`).all<Record<string, string | number>>();
  return layout("Runs", `<h1>Runs</h1><div class="scroll"><table>
<tr><th>Run</th><th>System</th><th>Mode</th><th>Split</th><th>Model</th><th>Status</th><th>Entities</th><th>Findings</th><th>Cost</th><th>Started</th></tr>
${results.map((r) => `<tr><td><a href="/runs/${esc(r.run_id)}">${esc(r.run_id)}</a></td><td>${esc(r.system)}</td><td>${esc(r.mode)}</td><td>${esc(r.split)}</td><td>${esc(r.model)}</td>
<td class="${r.status === "ok" ? "ok" : r.status === "running" ? "" : "bad"}">${esc(r.status)}</td><td>${r.entities}</td><td>${r.findings}</td><td>${usd(Number(r.cost))}</td><td>${esc(r.started_at)}</td></tr>`).join("") || `<tr><td colspan="10" class="muted">No runs yet. <code>npm run baseline</code> then <code>npm run db:load</code>.</td></tr>`}
</table></div>`);
}

interface EvRow { seq: number; ts: string; event: string; span_id: string; parent_span_id: string | null; entity: string | null; json: string }

function eventLine(e: EvRow): string {
  const a = (JSON.parse(e.json) as { attributes: Record<string, unknown> }).attributes;
  const g = (k: string) => a[k];
  let text = "";
  switch (e.event) {
    case "model_call": text = `${g("gen_ai.request.model")} in ${g("gen_ai.usage.input_tokens")} (cache read ${g("gen_ai.usage.cache_read.input_tokens")}, write ${g("gen_ai.usage.cache_write.input_tokens")}) out ${g("gen_ai.usage.output_tokens")}, ${g("clarity.latency_ms")} ms, $${g("clarity.cost_usd")}, stop ${JSON.stringify(g("gen_ai.response.finish_reasons"))}${g("error.type") ? `, error ${g("error.type")}` : ""}`; break;
    case "tool_call": text = `${g("gen_ai.tool.name")} [${g("clarity.permission.decision")}${g("clarity.permission.reason") ? `: ${g("clarity.permission.reason")}` : ""}] ${g("clarity.tool.args_json") ?? ""} -> ${g("clarity.tool.result_bytes")} bytes`; break;
    case "finding": text = `${g("clarity.finding.issue_type")} ${g("clarity.finding.severity")} (${g("clarity.finding.action")}): ${g("clarity.finding.rationale") ?? ""} evidence ${g("clarity.finding.evidence_json")} citations ${g("clarity.finding.citation_json")}`; break;
    case "draft": text = `${g("clarity.draft.id")} to ${g("clarity.draft.recipient")}: ${g("clarity.draft.subject")}`; break;
    case "verifier_check": text = `${g("clarity.verifier.check")} ${g("clarity.verifier.passed") ? "pass" : "FAIL"} ${g("clarity.detail") ?? ""}`; break;
    case "entity.start": text = `capabilities ${JSON.stringify(g("clarity.capabilities"))}`; break;
    case "entity.end": case "run.end": text = `${g("clarity.status")} ${g("clarity.error") ?? ""} ${g("clarity.latency_ms") !== undefined ? `${g("clarity.latency_ms")} ms` : ""}`; break;
    case "run.aborted": case "budget_stop": text = String(g("clarity.detail")); break;
    case "approval": text = `${g("clarity.approval.decision")} by ${g("clarity.approval.reviewer")} on ${g("clarity.draft.id")}`; break;
    case "outbox_send": text = `mock send to ${g("clarity.draft.recipient")} (approval ${g("clarity.approval.id")})`; break;
    case "run.start": text = `${g("clarity.system")} ${g("clarity.model")} prompt ${g("clarity.prompt_version")} data ${g("clarity.data_version")} commit ${String(g("clarity.git_sha")).slice(0, 10)}`; break;
    case "log": text = g("clarity.b.kind") ? `${g("clarity.b.kind")}: ${String(g("clarity.b.json") ?? "").slice(0, 600)}` : `${g("clarity.log.level")}: ${g("clarity.log.message")}`; break;
    default: text = JSON.stringify(a).slice(0, 300);
  }
  const denied = e.event === "tool_call" && g("clarity.permission.decision") === "denied" ? " denied" : "";
  return `<div class="ev ${esc(e.event)}${denied}" data-seq="${e.seq}"><code>${esc(e.ts.slice(11, 23))}</code> <b>${esc(e.event)}</b> ${e.entity ? `<span class="muted">${esc(e.entity)}</span>` : ""} ${esc(text)}</div>`;
}

export async function tracePage(db: Db, runId: string): Promise<string | null> {
  const run = await db.prepare("SELECT * FROM runs WHERE run_id = ?").bind(runId).first<Record<string, string>>();
  if (!run) return null;
  const { results: spans } = await db.prepare("SELECT * FROM entity_runs WHERE run_id = ? ORDER BY started_at").bind(runId).all<Record<string, string | number>>();
  const { results: evs } = await db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq").bind(runId).all<EvRow>();
  const totals = await db.prepare(`SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd),0) AS cost, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output FROM model_calls WHERE run_id = ?`).bind(runId).first<Record<string, number>>();
  const bySpan = new Map<string, EvRow[]>();
  for (const e of evs) {
    const key = spans.some((s) => s.span_id === e.span_id) ? e.span_id : e.parent_span_id ?? "";
    bySpan.set(key, [...(bySpan.get(key) ?? []), e]);
  }
  return layout(`Trace ${runId}`, `
<h1>Trace <code>${esc(runId)}</code></h1>
<p>${esc(run.system)} / ${esc(run.prototype)}, mode ${esc(run.mode)}, split ${esc(run.split)}, model ${esc(run.model)}, prompt ${esc(run.prompt_version)}, data ${esc(run.data_version)}, commit <code>${esc(String(run.git_sha).slice(0, 12))}</code>, status <b>${esc(run.status)}</b>${run.error ? ` (${esc(run.error)})` : ""}.</p>
<p class="muted">trace_id ${esc(run.trace_id)}; ${totals?.calls ?? 0} model calls, ${totals?.input ?? 0} input and ${totals?.output ?? 0} output tokens, ${usd(Number(totals?.cost ?? 0))}.</p>
${(bySpan.get(evs.find((e) => e.event === "run.start")?.span_id ?? "") ?? []).filter((e) => !spans.some((s) => s.span_id === e.span_id)).map(eventLine).join("")}
${spans.map((s) => `<details class="card"><summary><b>${esc(s.entity)}</b> <span class="${s.status === "ok" ? "ok" : "bad"}">${esc(s.status)}</span> ${s.latency_ms ?? ""} ms ${s.error ? `<span class="bad">${esc(s.error)}</span>` : ""}</summary>
${(bySpan.get(String(s.span_id)) ?? []).map(eventLine).join("")}</details>`).join("")}
<p><a href="/replay/${esc(runId)}">Replay this run</a></p>`);
}

export function draftCard(d: Record<string, string>, message = ""): string {
  const id = esc(d.draft_id);
  const pending = d.status === "pending_approval" || d.status === "snoozed";
  return `<div class="card" id="draft-${id}">
<div class="row"><b>${esc(d.entity)}</b><span class="muted">${esc(d.ts)}</span><span>status <b>${esc(d.status)}</b></span><a href="/runs/${esc(d.run_id)}">trace</a></div>
<p>To <code>${esc(d.recipient)}</code>: <b>${esc(d.subject)}</b></p>
${message ? `<p class="ok">${esc(message)}</p>` : ""}
${pending ? `<form hx-post="/approvals/${id}" hx-target="#draft-${id}" hx-swap="outerHTML">
<textarea name="edited_body">${esc(d.body)}</textarea>
<div class="row">
<input name="reviewer" placeholder="Your name (required)" required>
<button name="decision" value="approve">Approve</button>
<button name="decision" value="edit_approve">Approve with edits</button>
<select name="reason_code">${REJECT_REASONS.map((r) => `<option>${r}</option>`).join("")}</select>
<button name="decision" value="reject">Reject</button>
<input type="date" name="snooze_until"><button name="decision" value="snooze">Snooze</button>
</div></form>` : `<pre>${esc(d.body)}</pre>`}
</div>`;
}

export async function approvalsPage(db: Db): Promise<string> {
  const { results } = await db.prepare(`SELECT * FROM drafts ORDER BY CASE status WHEN 'pending_approval' THEN 0 WHEN 'snoozed' THEN 1 ELSE 2 END, ts LIMIT 200`).all<Record<string, string>>();
  return layout("Approvals", `<h1>Approval queue</h1>
<p class="muted">Agents only propose. Approve writes the approval and the mock outbox row in one transaction, keyed by the draft hash; the database refuses an outbox row without a matching approval.</p>
${results.map((d) => draftCard(d)).join("") || `<p class="muted">No drafts yet.</p>`}`, { htmx: true });
}

export async function replayIndex(db: Db): Promise<string> {
  const { results } = await db.prepare("SELECT run_id, system, split, model, status, started_at FROM runs ORDER BY started_at DESC LIMIT 100").all<Record<string, string>>();
  return layout("Replay", `<h1>Replay</h1><p>Recorded runs, played back from the event log. Replay makes no model calls and costs nothing.</p>
<ul>${results.map((r) => `<li><a href="/replay/${esc(r.run_id)}">${esc(r.run_id)}</a> ${esc(r.system)} ${esc(r.split)} ${esc(r.model)} <span class="muted">${esc(r.status)}</span></li>`).join("") || "<li class=muted>No recorded runs.</li>"}</ul>`);
}

export async function replayPage(db: Db, runId: string): Promise<string | null> {
  const { results: evs } = await db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY seq").bind(runId).all<EvRow>();
  if (!evs.length) return null;
  return layout(`Replay ${runId}`, `<h1>Replay <code>${esc(runId)}</code></h1>
<p class="muted">Mode: replay. These events were recorded; nothing here calls a model.</p>
<div class="row"><button id="prev">Previous</button><button id="next">Next</button><button id="all">Show all</button>
<input id="step" type="range" min="1" max="${evs.length}" value="1" style="flex:1"><span id="pos">1 / ${evs.length}</span></div>
<div id="events">${evs.map(eventLine).join("")}</div>
<script>
const evs = [...document.querySelectorAll('#events .ev')]; const step = document.getElementById('step'); const pos = document.getElementById('pos');
function show(n) { n = Math.max(1, Math.min(evs.length, n)); step.value = n; pos.textContent = n + ' / ' + evs.length; evs.forEach((e, i) => e.classList.toggle('hidden', i >= n)); }
document.getElementById('prev').onclick = () => show(+step.value - 1); document.getElementById('next').onclick = () => show(+step.value + 1);
document.getElementById('all').onclick = () => show(evs.length); step.oninput = () => show(+step.value); show(1);
</script>`);
}

export async function scorecardIndex(db: Db): Promise<string> {
  const { results } = await db.prepare("SELECT name, json, created_at FROM scorecards ORDER BY name").all<{ name: string; json: string; created_at: string }>();
  const body = results.map((r) => {
    const sc = JSON.parse(r.json) as Scorecard;
    return `<h2>${esc(r.name)}</h2><p class="muted">${esc(sc.scorer_version)}, answer key ${esc(sc.answer_key.path)} (${esc(sc.answer_key.sha256.slice(0, 12))}); loaded ${esc(r.created_at)}</p>
${sc.warnings.length ? `<div class="banner">${sc.warnings.map(esc).join("<br>")}</div>` : ""}<div class="scroll">${scorecardTable(sc)}</div>`;
  }).join("");
  return layout("Scorecard", `<h1>Scorecard</h1>${body || `<p class="muted">No scorecards loaded. <code>npm run score</code> then <code>npm run db:load</code>.</p>`}`);
}
