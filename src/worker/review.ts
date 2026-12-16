/**
 * The review queue. First the Deal Monitor agent's checks that need a person (check-review.ts),
 * then prototype C's latest decision per rep communication, with the action, rule cited,
 * rationale and evidence, and a reviewer override. An override never edits a row: it appends a
 * human decision that names the decision it supersedes, and an audit entry.
 */
import { appendAudit } from "../obs/audit.js";
import type { Db } from "../obs/db.js";
import { esc } from "../scorer/html.js";
import { emptyState, layout, pageHead, pill, stat, stats, type ReviewerUi } from "./ui.js";
import { agentName, runIdentities } from "./run-labels.js";
import { formatTimestamp } from "./queue-format.js";
import { NEEDS_PERSON_SCRIPT, needsPersonSection, needsPersonStat, needsPersonView } from "./check-review.js";
import { precedentsSection, precedentsView } from "./precedents.js";

export const OVERRIDE_ACTIONS = ["pass", "flag", "escalate"] as const;
export type OverrideAction = (typeof OVERRIDE_ACTIONS)[number];

export interface DecisionRow {
  decision_id: string; run_id: string | null; entity: string; communication_sent_at: string | null; reviewed_at: string;
  reviewer_type: string; reviewer: string; action: string; issue_types: string; rules_cited: string; rationale: string;
  model: string; prompt_version: string; finding_ids: string; verifier_passed: number | null; supersedes: string | null;
}

/** Latest decision per communication (an override is later than what it supersedes). */
export async function latestDecisions(db: Db, ownerEmail?: string): Promise<DecisionRow[]> {
  const visible = ownerEmail ? "(d.owner_email IS NULL OR (d.owner_email = ? AND d.reviewed_at > COALESCE((SELECT reset_at FROM demo_resets WHERE owner_email = ?), '')))" : "d.owner_email IS NULL";
  const subVisible = ownerEmail ? "(x.owner_email IS NULL OR (x.owner_email = ? AND x.reviewed_at > COALESCE((SELECT reset_at FROM demo_resets WHERE owner_email = ?), '')))" : "x.owner_email IS NULL";
  const { results } = await db.prepare(`SELECT d.* FROM decisions d
    WHERE ${visible} AND d.reviewed_at = (SELECT MAX(x.reviewed_at) FROM decisions x WHERE x.entity = d.entity AND ${subVisible})
    ORDER BY CASE d.action WHEN 'escalate' THEN 0 WHEN 'flag' THEN 1 ELSE 2 END, d.entity`).bind(...(ownerEmail ? [ownerEmail, ownerEmail, ownerEmail, ownerEmail] : [])).all<DecisionRow>();
  const seen = new Set<string>();
  return results.filter((r) => (seen.has(r.entity) ? false : (seen.add(r.entity), true)));
}

export async function overrideDecision(db: Db, decisionId: string, reviewer: string, action: string, rationale: string, now = new Date(), opts: { ownerEmail?: string } = {}): Promise<string> {
  if (!reviewer.trim()) throw new Error("reviewer name is required");
  if (!rationale.trim()) throw new Error("a rationale is required");
  if (!(OVERRIDE_ACTIONS as readonly string[]).includes(action)) throw new Error(`action must be one of ${OVERRIDE_ACTIONS.join(", ")}`);
  const prior = await db.prepare("SELECT * FROM decisions WHERE decision_id = ?").bind(decisionId).first<DecisionRow>();
  if (!prior) throw new Error(`no decision ${decisionId}`);
  const id = `DEC-H-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ts = now.toISOString();
  const issues = action === "pass" ? "[]" : prior.issue_types;
  const rules = action === "pass" ? "[]" : prior.rules_cited;
  const insert = db.prepare(`INSERT INTO decisions (decision_id, run_id, span_id, entity, communication_sent_at, reviewed_at, reviewer_type, reviewer, action, issue_types, rules_cited, rationale, model, prompt_version, finding_ids, verifier_passed, supersedes, owner_email)
    VALUES (?, NULL, NULL, ?, ?, ?, 'human', ?, ?, ?, ?, ?, 'human', 'human', '[]', NULL, ?, ?)`)
    .bind(id, prior.entity, prior.communication_sent_at, ts, reviewer.trim(), action, issues, rules, rationale.trim(), decisionId, opts.ownerEmail ?? null);
  await appendAudit(db, [{
    ts, actor_type: "human", actor_id: reviewer.trim(), action: `decision.override.${action}`, object_type: "decision", object_id: id,
    payload: { decision_id: id, supersedes: decisionId, entity: prior.entity, from_action: prior.action, to_action: action, rationale: rationale.trim() },
  }], [insert]);
  return id;
}

const list = (json: string) => { try { return JSON.parse(json) as unknown[]; } catch { return []; } };

export function decisionCard(d: DecisionRow, findings: Record<string, string>[], message = "", identity?: ReviewerUi): string {
  const id = esc(d.decision_id);
  const rules = list(d.rules_cited).map((r) => { const x = r as { doc_id: string; section: string }; return `${x.doc_id} ${x.section}`; });
  return `<article class="panel" id="dec-${id}" style="margin-bottom:14px">
<div class="panel-head"><div class="row"><code><b>${esc(d.entity)}</b></code>${pill(d.action)}<span class="small">${esc(list(d.issue_types).join(", ") || "no issue")}</span></div>
<div class="row small">${d.run_id ? `<a href="/runs/${esc(d.run_id)}">trace</a>` : ""}</div></div>
<div class="pad stack" style="gap:10px">
<p class="small muted" style="margin:0">Sent <span title="${esc(d.communication_sent_at ?? "")}">${esc(d.communication_sent_at ? formatTimestamp(d.communication_sent_at) : "?")}</span> · reviewed <span title="${esc(d.reviewed_at)}">${esc(formatTimestamp(d.reviewed_at))}</span> by ${esc(d.reviewer_type)} <code>${esc(d.reviewer)}</code></p>
<p style="margin:0"><span class="muted small">Rule cited</span> ${rules.length ? rules.map((r) => `<code>${esc(r)}</code>`).join(" ") : `<span class="muted">none</span>`}</p>
<p style="margin:0">${esc(d.rationale)}</p>
${findings.map((f) => `<div class="evidence"><span class="src">Evidence · ${esc(f.issue_type)}</span><br>&ldquo;${esc(list(f.evidence_json).map((e) => (e as { quote: string }).quote).join(" / "))}&rdquo;</div>`).join("")}
<p class="small muted" style="margin:0">Model <code>${esc(d.model)}</code> · prompt <code>${esc(d.prompt_version)}</code>${d.verifier_passed === 0 ? ` · <span class="bad">verifier dropped a finding</span>` : ""}${d.supersedes ? ` · supersedes <code>${esc(d.supersedes)}</code>` : ""}</p>
${message ? `<p class="${/^Not recorded/.test(message) ? "bad" : "ok"}" role="status" style="margin:0">${esc(message)}</p>` : ""}
${identity?.disabledNote ? `<p class="small muted">${esc(identity.disabledNote)}${identity.signIn ? ` <a href="${esc(identity.signIn)}">Sign in with your email</a>.` : ""}</p>` : ""}
<form hx-post="/review/${id}" hx-target="#dec-${id}" hx-swap="outerHTML" class="row" style="border-top:1px solid var(--line);padding-top:12px"${identity && !identity.email ? " aria-disabled=\"true\"" : ""}>
${identity ? "" : `<label style="flex:1 1 200px"><span class="sr-only">Reviewer</span><input name="reviewer" placeholder="Reviewer (registered principal)" required style="width:100%"></label>
`}<label><span class="sr-only">Action</span><select name="action">${OVERRIDE_ACTIONS.map((a) => `<option${a === d.action ? " selected" : ""}>${a}</option>`).join("")}</select></label>
<label style="flex:2 1 240px"><span class="sr-only">Rationale</span><input name="rationale" placeholder="Rationale (required)" required style="width:100%"></label>
<button class="btn teal"${identity && !identity.email ? " disabled" : ""}><span>Record override</span><i aria-hidden="true">→</i></button>
</form></div></article>`;
}

async function findingsFor(db: Db, d: DecisionRow): Promise<Record<string, string>[]> {
  const ids = list(d.finding_ids) as string[];
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT issue_type, evidence_json FROM findings WHERE finding_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<Record<string, string>>();
  return results;
}

/**
 * The review queue: the Deal Monitor agent's checks that need a person (check-review.ts) first,
 * then C's latest decision per communication, escalations first. `opts.precedents` (the PRECEDENTS
 * switch, src/worker/precedents.ts) adds the precedents panel, and `opts.precedentWrites` (where
 * precedents may be written: precedentWriter) the record option and the panel's forms; off, the page is unchanged.
 */
export async function reviewPage(db: Db, identity?: ReviewerUi, opts: { precedents?: boolean; precedentWrites?: boolean } = {}): Promise<string> {
  const rows = await latestDecisions(db, identity?.email);
  const cards = await Promise.all(rows.map(async (d) => decisionCard(d, await findingsFor(db, d), "", identity)));
  const n = (a: string) => rows.filter((r) => r.action === a).length;
  const b = await needsPersonView(db, identity?.email);
  const writes = Boolean(opts.precedents && opts.precedentWrites);
  const bSection = await needsPersonSection(db, b, b.runs.length ? await runIdentities(db) : [], identity, new Map(), writes)
    + (opts.precedents ? precedentsSection(await precedentsView(db), writes) : "");
  const bStat = b.runs.length ? [needsPersonStat(b.open.length)] : [];
  return layout("Review queue", `${pageHead({ label: agentName("C"), title: "Compliance review queue", lede: "The deal checks the Deal Monitor agent handed to a person, then the latest compliance decision per rep communication, escalations first. Both logs are append-only: an override or a resolution adds a reviewer row that supersedes the last one, and an audit entry." })}
${rows.length || b.runs.length ? stats([...bStat, ...(rows.length ? [stat(String(rows.length), "Communications reviewed"), stat(String(n("escalate")), "Escalated", n("escalate") ? "crit" : ""), stat(String(n("flag")), "Flagged", n("flag") ? "warn" : ""), stat(String(n("pass")), "Passed", "good")] : [])]) : ""}
<div class="section" style="max-width:920px">${bSection}${bSection && cards.length ? `<h2 style="font-size:22px">Compliance decisions on rep communications</h2>` : ""}${cards.join("") || emptyState(`No decisions yet. Run <code>npm run agent -- --prototype proto-c --split dev</code> and <code>npm run db:load</code>.`)}</div>${bSection ? NEEDS_PERSON_SCRIPT : ""}`, { htmx: true, nav: "review" });
}

export async function reviewCardAfterOverride(db: Db, priorId: string, newId: string, identity?: ReviewerUi): Promise<string> {
  const d = await db.prepare("SELECT * FROM decisions WHERE decision_id = ?").bind(newId).first<DecisionRow>();
  return decisionCard(d!, [], `override ${newId} recorded (supersedes ${priorId})`, identity);
}
