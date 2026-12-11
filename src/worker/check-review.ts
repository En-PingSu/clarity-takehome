/**
 * The Deal Monitor agent's (B's) "needs a person" checks in the review queue (/review).
 *
 * B closes every plan check as finding_recorded, no_issue or needs_human (dispose_check), and
 * core.ts reports a check still open after one nudge, or a reason that stopped the whole deal
 * (a refusal, a cut-off reply, the turn limit), in its needs_human event. Those stay in B's
 * events, unchanged. This module reads them back as one item per deal and check: what B said is
 * ambiguous and what a person must decide, the check's issue codes, the issuer policy sections
 * it is checked against and the sections B's note names, the plan's facts, any finding the
 * verifier dropped and any finding B linked, with links to the trace and the deal.
 *
 * A reviewer resolves an item (with a note) or dismisses it. That never edits a row: it appends
 * a check_reviews row (migrations/0011_check_reviews.sql) that names the latest row it
 * supersedes, plus an audit entry, as an override does for C's decisions (review.ts).
 */
import { appendAudit } from "../obs/audit.js";
import type { Db } from "../obs/db.js";
import { REVIEWABLE_B_RUN_SQL } from "../obs/review-loop.js";
import { esc } from "../scorer/html.js";
import { issueLabel } from "../issue-labels.js";
import { bundledWorld } from "../world/bundled.js";
import { DEAL_LEVEL, needsHumanItems, planCheckLabel } from "../prototypes/proto-b/check-labels.js";
import { alert, pill, type ReviewerUi } from "./ui.js";
import { runIdentities, runName, type RunIdentity } from "./run-labels.js";
import { formatDealId, formatEvidenceSource, formatTimestamp } from "./queue-format.js";

export const CHECK_RESOLUTIONS = ["resolved", "dismissed"] as const;
export type CheckResolution = (typeof CHECK_RESOLUTIONS)[number];

export interface NeedsPersonItem {
  run_id: string;
  entity: string;
  check_id: string;
  /** disposition: B chose needs_human; open: no disposition after one nudge; deal: the whole deal stopped. */
  kind: "disposition" | "open" | "deal";
  /** What B gave: its needs_human note, or the reason core.ts logged. */
  note: string;
  issue_types: string[];
  /** Issuer policy sections the plan checks this against. */
  plan_sections: string[];
  /** Sections of the issuer's policy that B's note names. */
  note_sections: string[];
  facts: string[];
  finding_ids: string[];
  /** Findings for this check's issue codes that the verifier rejected twice. */
  dropped: { issue_type: string; problems: string[] }[];
  /** When B reported it (the needs_human event). */
  reported_at: string | null;
}

export interface CheckReviewRow {
  review_id: string; run_id: string; entity: string; check_id: string; reviewed_at: string;
  reviewer: string; resolution: CheckResolution; note: string; supersedes: string | null; owner_email: string | null;
}

export const itemKey = (x: { run_id: string; entity: string; check_id: string }) => `${x.run_id}|${x.entity}|${x.check_id}`;
const domId = (x: { run_id: string; entity: string; check_id: string }) => `chk-${itemKey(x).replace(/[^\w-]+/g, "-")}`;

interface BLog { run_id: string; entity: string; ts: string; kind: string; data: Record<string, unknown> }

/** B's plan, disposition, needs_human and finding_dropped logs of one run, or of every reviewable run when runId is null. */
async function bLogs(db: Db, runId: string | null): Promise<BLog[]> {
  const kinds = ["plan", "check_disposition", "needs_human", "finding_dropped"];
  const scope = runId === null ? `e.run_id IN (SELECT r.run_id FROM runs r WHERE ${REVIEWABLE_B_RUN_SQL})` : "e.run_id = ?";
  const { results } = await db.prepare(
    `SELECT e.run_id, e.entity, e.ts, e.json FROM events e WHERE ${scope} AND e.event = 'log' AND json_extract(e.json, '$.attributes."clarity.b.kind"') IN (${kinds.map(() => "?").join(", ")}) ORDER BY e.run_id, e.seq`,
  ).bind(...(runId === null ? [] : [runId]), ...kinds).all<{ run_id: string; entity: string; ts: string; json: string }>();
  return results.map((r) => {
    const a = (JSON.parse(r.json) as { attributes: Record<string, string> }).attributes;
    return { run_id: r.run_id, entity: r.entity, ts: r.ts, kind: a["clarity.b.kind"], data: JSON.parse(a["clarity.b.json"] ?? "{}") as Record<string, unknown> };
  });
}

const strings = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

/** Section numbers such as 9.1 in B's note that are sections of the deal issuer's policy. */
export function sectionsNamed(note: string, policyDoc: string | null): string[] {
  if (!policyDoc) return [];
  const w = bundledWorld();
  const found = [...note.matchAll(/(?<![\d$.,])(\d{1,2}\.\d{1,2})(?!\.?\d)/g)].map((m) => m[1]);
  return [...new Set(found)].filter((s) => w.sectionText(policyDoc, s) !== null);
}

const policyDocOf = (entity: string): string | null => {
  const w = bundledWorld();
  const deal = w.deal(entity);
  return deal ? w.issuer(deal.issuer_id)?.policy_doc_id ?? null : null;
};

/** Every needs-a-person item of one B run, per deal and check, in the deal's plan order. */
export async function needsPersonItems(db: Db, runId: string): Promise<NeedsPersonItem[]> {
  return itemsFromLogs(runId, await bLogs(db, runId));
}

function itemsFromLogs(runId: string, logs: BLog[]): NeedsPersonItem[] {
  const entities = [...new Set(logs.filter((l) => l.kind === "needs_human" || (l.kind === "check_disposition" && l.data.outcome === "needs_human")).map((l) => l.entity))].sort();
  const out: NeedsPersonItem[] = [];
  for (const entity of entities) {
    const mine = logs.filter((l) => l.entity === entity);
    const plan = (mine.find((l) => l.kind === "plan")?.data.checks ?? []) as { id: string; issue_types?: string[]; facts?: string[]; policy_sections?: string[] }[];
    const human = mine.filter((l) => l.kind === "needs_human").at(-1);
    // The last disposition of each check wins, as in B's own state.
    const disp = new Map<string, Record<string, unknown>>();
    for (const l of mine.filter((x) => x.kind === "check_disposition")) disp.set(String(l.data.check_id), l.data);
    const dropped = mine.filter((l) => l.kind === "finding_dropped").map((l) => ({ issue_type: String(l.data.issue_type), problems: strings(l.data.problems) }));
    const policyDoc = policyDocOf(entity);
    const reported = needsHumanItems(human?.data);
    const checkIds = [...new Set([...[...disp.values()].filter((d) => d.outcome === "needs_human").map((d) => String(d.check_id)), ...reported.checks])];
    const order = (id: string) => { const i = plan.findIndex((c) => c.id === id); return i < 0 ? plan.length : i; };
    for (const id of checkIds.sort((a, b) => order(a) - order(b))) {
      const check = plan.find((c) => c.id === id);
      const d = disp.get(id);
      const issues = strings(check?.issue_types);
      const isDisp = d?.outcome === "needs_human";
      const note = isDisp ? String(d.note ?? "") : "The agent left this check without a disposition after one reminder, so a person has to make the call.";
      out.push({
        run_id: runId, entity, check_id: id, kind: isDisp ? "disposition" : "open", note, issue_types: issues,
        plan_sections: strings(check?.policy_sections), note_sections: sectionsNamed(note, policyDoc), facts: strings(check?.facts),
        finding_ids: isDisp ? strings(d.finding_ids) : [], dropped: dropped.filter((x) => issues.includes(x.issue_type)), reported_at: human?.ts ?? null,
      });
    }
    if (reported.dealReasons.length) {
      const note = reported.dealReasons.join(" ");
      out.push({ run_id: runId, entity, check_id: DEAL_LEVEL, kind: "deal", note, issue_types: [], plan_sections: [], note_sections: sectionsNamed(note, policyDoc), facts: [], finding_ids: [], dropped: [], reported_at: human?.ts ?? null });
    }
  }
  return out;
}

async function hasReviewTable(db: Db): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'check_reviews'").first());
}

/** The rows a viewer sees, oldest first: the shared view, plus a demo visitor's own rows since their last reset. Every run's rows when runId is null. */
export async function checkReviews(db: Db, runId: string | null, ownerEmail?: string): Promise<CheckReviewRow[]> {
  if (!(await hasReviewTable(db))) return [];
  const visible = ownerEmail ? "(owner_email IS NULL OR (owner_email = ? AND reviewed_at > COALESCE((SELECT reset_at FROM demo_resets WHERE owner_email = ?), '')))" : "owner_email IS NULL";
  const { results } = await db.prepare(`SELECT * FROM check_reviews WHERE ${runId === null ? "" : "run_id = ? AND "}${visible} ORDER BY reviewed_at, review_id`)
    .bind(...(runId === null ? [] : [runId]), ...(ownerEmail ? [ownerEmail, ownerEmail] : [])).all<CheckReviewRow>();
  return results;
}

/** The latest visible row per item. */
export function latestByItem(rows: CheckReviewRow[]): Map<string, CheckReviewRow> {
  const out = new Map<string, CheckReviewRow>();
  for (const r of rows) out.set(itemKey(r), r);
  return out;
}

/**
 * Records a person's resolution of one needs-a-person item: a new row that supersedes the latest
 * row the reviewer sees for that item (none for the first), and an audit entry.
 */
export async function resolveCheck(db: Db, item: { run_id: string; entity: string; check_id: string }, reviewer: string, resolution: string, note: string, now = new Date(), opts: { ownerEmail?: string } = {}): Promise<string> {
  if (!reviewer.trim()) throw new Error("reviewer name is required");
  if (!note.trim()) throw new Error("a note is required");
  if (!(CHECK_RESOLUTIONS as readonly string[]).includes(resolution)) throw new Error(`resolution must be one of ${CHECK_RESOLUTIONS.join(", ")}`);
  if (!(await db.prepare(`SELECT 1 AS ok FROM runs r WHERE r.run_id = ? AND ${REVIEWABLE_B_RUN_SQL}`).bind(item.run_id).first())) throw new Error(`run ${item.run_id} is not a run of the Deal Monitor agent the review queue shows`);
  const known = (await needsPersonItems(db, item.run_id)).find((x) => itemKey(x) === itemKey(item));
  if (!known) throw new Error(`no needs-a-person check ${item.check_id} on ${item.entity} in run ${item.run_id}`);
  const prior = latestByItem(await checkReviews(db, item.run_id, opts.ownerEmail)).get(itemKey(item));
  const id = `CHK-H-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ts = now.toISOString();
  const insert = db.prepare(`INSERT INTO check_reviews (review_id, run_id, entity, check_id, reviewed_at, reviewer, resolution, note, supersedes, owner_email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, item.run_id, item.entity, item.check_id, ts, reviewer.trim(), resolution, note.trim(), prior?.review_id ?? null, opts.ownerEmail ?? null);
  await appendAudit(db, [{
    ts, actor_type: "human", actor_id: reviewer.trim(), action: `check_review.${resolution}`, object_type: "check_review", object_id: id, run_id: item.run_id,
    payload: { review_id: id, supersedes: prior?.review_id ?? null, entity: item.entity, check_id: item.check_id, from: prior?.resolution ?? "needs_human", to: resolution, note: note.trim() },
  }], [insert]);
  return id;
}

type ReviewRun = RunIdentity & { run_id: string };

/** The B runs whose checks the review queue shows: every real, non-holdout B run, newest first. */
export async function reviewableBRuns(db: Db): Promise<ReviewRun[]> {
  const { results } = await db.prepare(`SELECT r.run_id, r.system, r.split, r.mode, r.started_at FROM runs r WHERE ${REVIEWABLE_B_RUN_SQL} ORDER BY r.started_at DESC, r.run_id DESC`).all<ReviewRun>();
  return results;
}

const KIND_TEXT: Record<NeedsPersonItem["kind"], string> = {
  disposition: "What the agent could not settle, in its words",
  open: "Why it is here",
  deal: "What stopped the agent on this deal",
};

function clause(policyDoc: string, section: string): string {
  const text = bundledWorld().sectionText(policyDoc, section);
  return `<blockquote class="clause"><span class="src" title="${esc(policyDoc)}">${esc(formatEvidenceSource(policyDoc))} · §${esc(section)}</span>${text === null ? `<span class="bad">section not found</span>` : esc(text)}</blockquote>`;
}

export function needsPersonCard(item: NeedsPersonItem, opts: { run?: RunIdentity; siblings?: RunIdentity[]; latest?: CheckReviewRow; findings?: { finding_id: string; issue_type: string; evidence_json: string }[]; message?: string; identity?: ReviewerUi } = {}): string {
  const w = bundledWorld();
  const deal = w.deal(item.entity);
  const issuer = deal ? w.issuer(deal.issuer_id) : undefined;
  const policyDoc = issuer?.policy_doc_id ?? null;
  const id = domId(item);
  const latest = opts.latest;
  const status = latest ? pill(latest.resolution === "resolved" ? "Resolved" : "Dismissed", latest.resolution === "resolved" ? "ok" : "", latest.resolution) : pill("Needs a person", "crit", "needs_human");
  const checkName = item.kind === "deal" ? "Whole deal" : planCheckLabel(item.check_id);
  const queueable = opts.run?.system === "B" && opts.run.split !== "holdout";
  const noteSet = new Set(item.note_sections);
  const planOnly = item.plan_sections.filter((s) => !noteSet.has(s));
  const findings = (opts.findings ?? []).map((f) => {
    const ev = (() => { try { return JSON.parse(f.evidence_json) as { source_id: string; quote: string }[]; } catch { return []; } })();
    return `<div class="evidence"><span class="src">Evidence · ${esc(issueLabel(f.issue_type))}</span><br>${ev.map((e) => `&ldquo;${esc(e.quote)}&rdquo; <span class="src" title="${esc(e.source_id)}">(${esc(formatEvidenceSource(e.source_id, w.message(e.source_id)))})</span>`).join("<br>")}</div>`;
  }).join("");
  const identity = opts.identity;
  return `<article class="panel" id="${esc(id)}" style="margin-bottom:14px">
<div class="panel-head"><div class="row"><code><b title="${esc(item.entity)}">${esc(formatDealId(item.entity))}</b></code>${issuer ? `<span class="small">${esc(issuer.name)}</span>` : ""}${status}<span class="small" title="${esc(item.issue_types.join(", "))}">${esc(item.issue_types.map(issueLabel).join(" / ") || "no issue code")}</span></div>
<div class="row small"><a href="/runs/${esc(item.run_id)}">trace</a>${queueable ? `<a href="/b/queue?run=${esc(item.run_id)}&amp;entity=${esc(item.entity)}">deal</a>` : ""}</div></div>
<div class="pad stack" style="gap:10px">
<p class="small muted" style="margin:0">Check <b title="${esc(item.check_id)}">${esc(checkName)}</b> <code>${esc(item.check_id)}</code>${item.issue_types.length ? ` · issue codes ${item.issue_types.map((t) => `<code>${esc(t)}</code>`).join(" ")}` : ""}${opts.run ? ` · ${esc(runName(opts.run, opts.siblings))}` : ""}${item.reported_at ? ` · reported <span title="${esc(item.reported_at)}">${esc(formatTimestamp(item.reported_at))}</span>` : ""}</p>
<div><span class="label">${esc(KIND_TEXT[item.kind])}</span><p style="margin:4px 0 0">${esc(item.note)}</p></div>
${item.dropped.map((d) => `<p class="small" style="margin:0"><span class="bad">The verifier dropped a ${esc(issueLabel(d.issue_type))} finding</span> <code>${esc(d.issue_type)}</code>: ${esc(d.problems.join("; "))}</p>`).join("")}
${policyDoc && item.note_sections.length ? `<div class="stack" style="gap:8px"><span class="label">Sections the agent's note names</span>${item.note_sections.map((s) => clause(policyDoc, s)).join("")}</div>` : ""}
${policyDoc && planOnly.length ? `<details><summary class="small">Sections this check is read against: ${planOnly.map((s) => `§${esc(s)}`).join(", ")}</summary><div class="stack" style="gap:8px;margin-top:8px">${planOnly.map((s) => clause(policyDoc, s)).join("")}</div></details>` : ""}
${item.facts.length ? `<details><summary class="small">What the plan recorded for this check (${item.facts.length})</summary><ul class="small" style="margin:8px 0 0">${item.facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></details>` : ""}
${findings}
${latest ? `<p class="small" style="margin:0"><b>${esc(latest.resolution === "resolved" ? "Resolved" : "Dismissed")}</b> by <code>${esc(latest.reviewer)}</code> <span title="${esc(latest.reviewed_at)}">${esc(formatTimestamp(latest.reviewed_at))}</span>: ${esc(latest.note)} <span class="muted">(<code>${esc(latest.review_id)}</code>${latest.supersedes ? `, supersedes <code>${esc(latest.supersedes)}</code>` : ""})</span></p>` : ""}
${opts.message ? `<p class="${/^Not recorded/.test(opts.message) ? "bad" : "ok"}" role="status" style="margin:0">${esc(opts.message)}</p>` : ""}
${identity?.disabledNote ? `<p class="small muted">${esc(identity.disabledNote)}${identity.signIn ? ` <a href="${esc(identity.signIn)}">Sign in with your email</a>.` : ""}</p>` : ""}
<form hx-post="/review/check" hx-target="#${esc(id)}" hx-swap="outerHTML" class="row" style="border-top:1px solid var(--line);padding-top:12px"${identity && !identity.email ? " aria-disabled=\"true\"" : ""}>
<input type="hidden" name="run" value="${esc(item.run_id)}"><input type="hidden" name="entity" value="${esc(item.entity)}"><input type="hidden" name="check" value="${esc(item.check_id)}">
${identity ? "" : `<label style="flex:1 1 200px"><span class="sr-only">Reviewer</span><input name="reviewer" placeholder="Reviewer (registered principal)" required style="width:100%"></label>
`}<label><span class="sr-only">Resolution</span><select name="resolution">${CHECK_RESOLUTIONS.map((r) => `<option${latest?.resolution === r ? " selected" : ""}>${r}</option>`).join("")}</select></label>
<label style="flex:2 1 240px"><span class="sr-only">Note</span><input name="note" placeholder="What you decided, and why (required)" required style="width:100%"></label>
<button class="btn teal"${identity && !identity.email ? " disabled" : ""}><span>Record resolution</span><i aria-hidden="true">→</i></button>
</form></div></article>`;
}

type FindingRow = { run_id: string; finding_id: string; issue_type: string; evidence_json: string };

/** The findings the items link, keyed by run and finding id, read in chunks that stay under D1's bound-parameter limit. */
async function linkedFindings(db: Db, items: NeedsPersonItem[]): Promise<Map<string, FindingRow>> {
  const ids = [...new Set(items.flatMap((x) => x.finding_ids))];
  const out = new Map<string, FindingRow>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT run_id, finding_id, issue_type, evidence_json FROM findings WHERE finding_id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<FindingRow>();
    for (const r of results) out.set(`${r.run_id}|${r.finding_id}`, r);
  }
  return out;
}

const findingsOf = (item: NeedsPersonItem, found: Map<string, FindingRow>) => item.finding_ids.flatMap((id) => found.get(`${item.run_id}|${id}`) ?? []);

export interface NeedsPersonView { runs: ReviewRun[]; items: NeedsPersonItem[]; latest: Map<string, CheckReviewRow>; open: NeedsPersonItem[]; closed: NeedsPersonItem[] }

/** Every reviewable B run's needs-a-person items, newest run first, each run's in deal and plan order. */
export async function needsPersonView(db: Db, ownerEmail?: string): Promise<NeedsPersonView> {
  const runs = await reviewableBRuns(db);
  const logs = new Map<string, BLog[]>();
  for (const l of await bLogs(db, null)) logs.set(l.run_id, [...(logs.get(l.run_id) ?? []), l]);
  const items = runs.flatMap((r) => itemsFromLogs(r.run_id, logs.get(r.run_id) ?? []));
  const latest = latestByItem(await checkReviews(db, null, ownerEmail));
  return { runs, items, latest, open: items.filter((x) => !latest.has(itemKey(x))), closed: items.filter((x) => latest.has(itemKey(x))) };
}

/** The review queue's block for B: unresolved items first, then resolved and dismissed ones. */
export async function needsPersonSection(db: Db, view: NeedsPersonView, siblings: RunIdentity[], identity?: ReviewerUi): Promise<string> {
  if (!view.runs.length) return "";
  const runs = new Map(view.runs.map((r) => [r.run_id, r]));
  const found = await linkedFindings(db, view.items);
  const card = (x: NeedsPersonItem) => needsPersonCard(x, { run: runs.get(x.run_id), siblings, latest: view.latest.get(itemKey(x)), findings: findingsOf(x, found), identity });
  const open = view.open.map(card).join("");
  const closed = view.closed.map(card).join("");
  return `<section aria-labelledby="needs-person" style="margin-bottom:28px"><h2 id="needs-person" style="font-size:22px">Deal checks that need a person</h2>
<p class="small muted">The Deal Monitor agent closes each check of a deal's plan with a finding, no issue, or needs a person. These are the checks it handed to a person in each of its runs, newest run first, with what it said is ambiguous and the policy sections involved. Resolving or dismissing one adds a reviewer row that supersedes the last one; the agent's own record is not changed.</p>
${view.items.length ? `${open || alert("ok", "Every check the agent handed to a person has a reviewer resolution.")}${closed ? `<details${open ? "" : " open"}><summary class="small">${view.closed.length} resolved or dismissed</summary><div style="margin-top:10px">${closed}</div></details>` : ""}` : `<p class="small muted">No check in these runs needs a person.</p>`}
</section>`;
}

export async function needsPersonCardAfter(db: Db, item: { run_id: string; entity: string; check_id: string }, message: string, ownerEmail?: string, identity?: ReviewerUi): Promise<string | null> {
  const found = (await needsPersonItems(db, item.run_id)).find((x) => itemKey(x) === itemKey(item));
  if (!found) return null;
  const run = await db.prepare("SELECT run_id, system, split, mode, started_at FROM runs WHERE run_id = ?").bind(item.run_id).first<RunIdentity & { run_id: string }>() ?? undefined;
  const latest = latestByItem(await checkReviews(db, item.run_id, ownerEmail)).get(itemKey(item));
  return needsPersonCard(found, { run, siblings: await runIdentities(db), latest, findings: findingsOf(found, await linkedFindings(db, [found])), message, identity });
}
