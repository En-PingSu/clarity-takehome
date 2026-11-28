/**
 * Prototype C's review queue: the latest decision per rep communication, with the action,
 * rule cited, rationale and evidence, and a reviewer override. An override never edits a row:
 * it appends a human decision that names the decision it supersedes, and an audit entry.
 */
import { appendAudit } from "../obs/audit.js";
import type { Db } from "../obs/db.js";
import { esc } from "../scorer/html.js";
import { layout } from "./pages.js";

export const OVERRIDE_ACTIONS = ["pass", "flag", "escalate"] as const;
export type OverrideAction = (typeof OVERRIDE_ACTIONS)[number];

export interface DecisionRow {
  decision_id: string; run_id: string | null; entity: string; communication_sent_at: string | null; reviewed_at: string;
  reviewer_type: string; reviewer: string; action: string; issue_types: string; rules_cited: string; rationale: string;
  model: string; prompt_version: string; finding_ids: string; verifier_passed: number | null; supersedes: string | null;
}

/** Latest decision per communication (an override is later than what it supersedes). */
export async function latestDecisions(db: Db): Promise<DecisionRow[]> {
  const { results } = await db.prepare(`SELECT d.* FROM decisions d
    WHERE d.reviewed_at = (SELECT MAX(x.reviewed_at) FROM decisions x WHERE x.entity = d.entity)
    ORDER BY CASE d.action WHEN 'escalate' THEN 0 WHEN 'flag' THEN 1 ELSE 2 END, d.entity`).all<DecisionRow>();
  const seen = new Set<string>();
  return results.filter((r) => (seen.has(r.entity) ? false : (seen.add(r.entity), true)));
}

export async function overrideDecision(db: Db, decisionId: string, reviewer: string, action: string, rationale: string, now = new Date()): Promise<string> {
  if (!reviewer.trim()) throw new Error("reviewer name is required");
  if (!rationale.trim()) throw new Error("a rationale is required");
  if (!(OVERRIDE_ACTIONS as readonly string[]).includes(action)) throw new Error(`action must be one of ${OVERRIDE_ACTIONS.join(", ")}`);
  const prior = await db.prepare("SELECT * FROM decisions WHERE decision_id = ?").bind(decisionId).first<DecisionRow>();
  if (!prior) throw new Error(`no decision ${decisionId}`);
  const id = `DEC-H-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ts = now.toISOString();
  const issues = action === "pass" ? "[]" : prior.issue_types;
  const rules = action === "pass" ? "[]" : prior.rules_cited;
  const insert = db.prepare(`INSERT INTO decisions (decision_id, run_id, span_id, entity, communication_sent_at, reviewed_at, reviewer_type, reviewer, action, issue_types, rules_cited, rationale, model, prompt_version, finding_ids, verifier_passed, supersedes)
    VALUES (?, NULL, NULL, ?, ?, ?, 'human', ?, ?, ?, ?, ?, 'human', 'human', '[]', NULL, ?)`)
    .bind(id, prior.entity, prior.communication_sent_at, ts, reviewer.trim(), action, issues, rules, rationale.trim(), decisionId);
  await appendAudit(db, [{
    ts, actor_type: "human", actor_id: reviewer.trim(), action: `decision.override.${action}`, object_type: "decision", object_id: id,
    payload: { decision_id: id, supersedes: decisionId, entity: prior.entity, from_action: prior.action, to_action: action, rationale: rationale.trim() },
  }], [insert]);
  return id;
}

const list = (json: string) => { try { return JSON.parse(json) as unknown[]; } catch { return []; } };

export function decisionCard(d: DecisionRow, findings: Record<string, string>[], message = ""): string {
  const id = esc(d.decision_id);
  const rules = list(d.rules_cited).map((r) => { const x = r as { doc_id: string; section: string }; return `${x.doc_id} ${x.section}`; });
  const cls = d.action === "pass" ? "ok" : "bad";
  return `<div class="card" id="dec-${id}">
<div class="row"><b>${esc(d.entity)}</b><span class="${cls}"><b>${esc(d.action)}</b></span><span>${esc(list(d.issue_types).join(", ") || "no issue")}</span>
<span class="muted">sent ${esc(d.communication_sent_at ?? "?")}, reviewed ${esc(d.reviewed_at)} by ${esc(d.reviewer_type)} <code>${esc(d.reviewer)}</code></span>
${d.run_id ? `<a href="/runs/${esc(d.run_id)}">trace</a>` : ""}</div>
<p>Rule cited: ${rules.length ? rules.map((r) => `<code>${esc(r)}</code>`).join(" ") : `<span class="muted">none</span>`}</p>
<p>${esc(d.rationale)}</p>
${findings.map((f) => `<p class="muted">Evidence (${esc(f.issue_type)}): &ldquo;${esc(list(f.evidence_json).map((e) => (e as { quote: string }).quote).join(" / "))}&rdquo;</p>`).join("")}
<p class="muted">model <code>${esc(d.model)}</code>, prompt <code>${esc(d.prompt_version)}</code>${d.verifier_passed === 0 ? `, <span class="bad">verifier dropped a finding</span>` : ""}${d.supersedes ? `, supersedes <code>${esc(d.supersedes)}</code>` : ""}</p>
${message ? `<p class="ok">${esc(message)}</p>` : ""}
<form hx-post="/review/${id}" hx-target="#dec-${id}" hx-swap="outerHTML" class="row">
<input name="reviewer" placeholder="Reviewer (registered principal)" required>
<select name="action">${OVERRIDE_ACTIONS.map((a) => `<option${a === d.action ? " selected" : ""}>${a}</option>`).join("")}</select>
<input name="rationale" placeholder="Rationale (required)" required style="flex:1">
<button>Record override</button>
</form></div>`;
}

async function findingsFor(db: Db, d: DecisionRow): Promise<Record<string, string>[]> {
  const ids = list(d.finding_ids) as string[];
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT issue_type, evidence_json FROM findings WHERE finding_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<Record<string, string>>();
  return results;
}

export async function reviewPage(db: Db): Promise<string> {
  const rows = await latestDecisions(db);
  const cards = await Promise.all(rows.map(async (d) => decisionCard(d, await findingsFor(db, d))));
  const n = (a: string) => rows.filter((r) => r.action === a).length;
  return layout("Review queue", `<h1>Compliance review queue (prototype C)</h1>
<p class="muted">Latest decision per rep communication: ${rows.length} reviewed, ${n("escalate")} escalated, ${n("flag")} flagged, ${n("pass")} passed. Escalations first. The decision log is append-only: an override adds a human decision that supersedes the agent's, and an audit entry.</p>
${cards.join("") || `<p class="muted">No decisions yet. Run <code>npm run agent -- --prototype proto-c --split dev</code> and <code>npm run db:load</code>.</p>`}`, { htmx: true });
}

export async function reviewCardAfterOverride(db: Db, priorId: string, newId: string): Promise<string> {
  const d = await db.prepare("SELECT * FROM decisions WHERE decision_id = ?").bind(newId).first<DecisionRow>();
  return decisionCard(d!, [], `override ${newId} recorded (supersedes ${priorId})`);
}
