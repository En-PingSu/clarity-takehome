/**
 * Reviewer precedents in the review queue (/review): the write side and the queue's panel.
 * Off unless the Worker's PRECEDENTS var is "on" (precedentsOn). With it off, /review is unchanged
 * and nothing here runs. The read side the agent's plan step uses is src/prototypes/proto-b/precedents.ts.
 *
 * A reviewer who resolves a needs-a-person check may record the resolution as a precedent for one
 * clause the check is read against: a trusted fact tied to the deal's issuer, that clause and the
 * check kind, with who settled it, when, and the version and sha256 of the issuer's policy text.
 * A precedent is recorded with its resolution, in one batch (resolveWithPrecedent): every check runs
 * first, against the policy text the card showed, so a refusal records neither. Every change is a new
 * row of the append-only check_precedents table (migrations/0012 and 0013) plus an audit entry: a
 * revocation withdraws a precedent from later plans, and an override records that a reviewer
 * corrected an answer the agent closed on a precedent, which the review-loop report counts.
 *
 * Precedents are recorded and changed only in the shared reviewer view of a Worker served on this
 * machine (precedentWriter: wrangler dev or tests, on localhost, with no sign-in): its reviewer is a
 * name typed into the form, which nothing verifies, so no deployment writes precedents until it has
 * a server-verified reviewer. A demo visitor's own resolutions stay in that visitor's view and never
 * reach the agent, and a signed-in deployment shows the panel read-only. Where precedents are not
 * written, a resolution that backs an active precedent is not changed either (backingPrecedents), so
 * a read-only deployment cannot withhold one indirectly. The panel is readable wherever /review is:
 * use synthetic names and rulings until reads are restricted.
 *
 * What the table proves is that a person resolved the check in the shared view; it cannot prove where
 * a pasted ruling came from. The check for tokens only the deal's inbound mail uses (untrustedTokens)
 * is a heuristic, not a source guarantee.
 */
import { appendAudit } from "../obs/audit.js";
import type { Db } from "../obs/db.js";
import { REVIEWABLE_B_RUN_SQL, reviewableBLogs } from "../obs/review-loop.js";
import { planCheckLabel, precedentAnswers, type PrecedentAnswer } from "../prototypes/proto-b/check-labels.js";
import { MAX_REVIEWER_CHARS, MAX_RULING_CHARS, appliesWhen, describeAppliesWhen, hasPrecedentTable, parseAppliesWhen, policySha256, settledOn, type AppliesWhen } from "../prototypes/proto-b/precedents.js";
import { untrustedTokens } from "../prototypes/proto-b/tools.js";
import { esc } from "../scorer/html.js";
import { bundledWorld } from "../world/bundled.js";
import type { World } from "../world/world.js";
import { itemKey, needsPersonItems, resolveCheck } from "./check-review.js";
import { formatDealId, formatTimestamp } from "./queue-format.js";
import { pill } from "./ui.js";

/** The switch: precedents are on only when the Worker's PRECEDENTS var is exactly "on". */
export const precedentsOn = (env: { PRECEDENTS?: string }): boolean => env.PRECEDENTS === "on";

/** Where precedents may be written: the shared reviewer view (no signed-in visitor) of a Worker served on this machine. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const precedentWriter = (req: Request, signedIn: boolean): boolean => !signedIn && LOOPBACK.has(new URL(req.url).hostname);
export const WRITES_LOCAL_ONLY = "precedents are recorded and changed only in the shared reviewer view of a Worker served on this machine (localhost), not on a deployment or from a demo visitor's own view";

const newId = (prefix: string, now: Date) => `${prefix}-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function person(name: string): string {
  const n = name.replace(/\s+/g, " ").trim();
  if (!n) throw new Error("reviewer name is required");
  if (n.length > MAX_REVIEWER_CHARS) throw new Error(`reviewer name is at most ${MAX_REVIEWER_CHARS} characters`);
  return n;
}
function bounded(text: string, what: string): string {
  const t = text.trim();
  if (t.length > MAX_RULING_CHARS) throw new Error(`${what} is at most ${MAX_RULING_CHARS} characters`);
  return t;
}

/**
 * Resolves a needs-a-person check and records the resolution as a precedent for one clause, with the
 * condition under which it applies, in one batch: both are recorded, or neither. Before anything is
 * written: the check is one the queue lists (not a whole-deal item), the clause is one it is read
 * against, the issuer's policy text has the hash the card showed (`shown_sha256`), the ruling (the
 * resolution's note) is bounded and carries no token only the deal's inbound mail uses, and the
 * condition is one code can check. Only the shared view records precedents; there is no way to promote
 * an earlier resolution, so a precedent is always settled against the text the reviewer was shown.
 */
export async function resolveWithPrecedent(db: Db, item: { run_id: string; entity: string; check_id: string }, section: string, opts: { reviewer: string; note: string; applies_when: { buyer_entity_type?: string | null; buyer_names_none_of?: string[] }; shown_sha256: string; now?: Date; world?: World }): Promise<{ review_id: string; precedent_id: string }> {
  const world = opts.world ?? bundledWorld();
  const reviewer = person(opts.reviewer);
  if (!(await hasPrecedentTable(db))) throw new Error("this database has no check_precedents table (migrations 0012 and 0013)");
  const listed = (await needsPersonItems(db, item.run_id)).find((x) => itemKey(x) === itemKey(item));
  if (!listed) throw new Error(`${item.check_id} on ${item.entity} is not a needs-a-person check of a run the queue shows`);
  if (listed.kind === "deal") throw new Error("a whole-deal item has no clause or check kind to tie a precedent to");
  if (!listed.plan_sections.includes(section)) throw new Error(`section ${section} is not a clause ${planCheckLabel(item.check_id)} is read against (${listed.plan_sections.join(", ") || "none"})`);
  const deal = world.deal(item.entity);
  const issuer = deal ? world.issuer(deal.issuer_id) : undefined;
  if (!deal || !issuer) throw new Error(`no issuer for ${item.entity}`);
  const doc = issuer.policy_doc_id;
  if (world.sectionText(doc, section) === null) throw new Error(`${doc} has no section ${section}`);
  const sha = policySha256(world, deal.issuer_id)!;
  if (opts.shown_sha256 !== sha) throw new Error(`the text of ${doc} is not the one this card showed (it changed, or the page is stale): reload the queue, read the clause and resolve again`);
  const ruling = opts.note.trim();
  if (!ruling) throw new Error("a precedent needs the reviewer's ruling: the resolution note");
  if (ruling.length > MAX_RULING_CHARS) throw new Error(`a precedent's ruling is the resolution note, at most ${MAX_RULING_CHARS} characters`);
  const copied = untrustedTokens(world, item.entity, ruling);
  if (copied.length) throw new Error(`the ruling carries text only inbound mail on ${item.entity} uses (${copied.join(", ")}); a precedent does not repeat inbound mail`);
  const cond = appliesWhen(opts.applies_when);
  const now = opts.now ?? new Date();
  const id = newId("PRE", now);
  const ts = now.toISOString();
  const version = world.policy(doc)?.effective_date ?? null;
  const review_id = await resolveCheck(db, item, reviewer, "resolved", ruling, now, {
    also: (reviewId) => ({
      statements: [db.prepare(`INSERT INTO check_precedents (row_id, kind, precedent_id, reviewer, at, note, review_id, issuer_id, policy_doc_id, policy_version, policy_sha256, section, check_id, applies_when)
        VALUES (?, 'record', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, id, reviewer, ts, ruling, reviewId, deal.issuer_id, doc, version, sha, section, item.check_id, JSON.stringify(cond))],
      audit: [{
        ts, actor_type: "human", actor_id: reviewer, action: "precedent.record", object_type: "precedent", object_id: id, run_id: item.run_id,
        payload: { precedent_id: id, review_id: reviewId, entity: item.entity, issuer_id: deal.issuer_id, policy_doc_id: doc, section, check_id: item.check_id, policy_version: version, policy_sha256: sha, applies_when: cond, ruling, settled_by: reviewer, settled_at: ts },
      }],
    }),
  });
  return { review_id, precedent_id: id };
}

/** The active (not revoked) precedents recorded from the latest shared-view resolution of a check: changing that resolution withholds them. */
export async function backingPrecedents(db: Db, item: { run_id: string; entity: string; check_id: string }): Promise<string[]> {
  if (!(await hasPrecedentTable(db))) return [];
  const { results } = await db.prepare(`SELECT p.row_id FROM check_precedents p
    WHERE p.kind = 'record' AND p.review_id = (SELECT review_id FROM check_reviews WHERE run_id = ? AND entity = ? AND check_id = ? AND owner_email IS NULL ORDER BY seq DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM check_precedents v WHERE v.kind = 'revoke' AND v.precedent_id = p.row_id)`).bind(item.run_id, item.entity, item.check_id).all<{ row_id: string }>();
  return results.map((r) => r.row_id);
}

async function recorded(db: Db, precedentId: string): Promise<{ row_id: string } | null> {
  if (!(await hasPrecedentTable(db))) return null;
  return db.prepare("SELECT row_id FROM check_precedents WHERE row_id = ? AND kind = 'record'").bind(precedentId).first<{ row_id: string }>();
}

/** Revokes a precedent: a new row, so no later plan is handed it. A precedent is revoked at most once. */
export async function revokePrecedent(db: Db, precedentId: string, reviewerName: string, reasonText: string, now = new Date()): Promise<string> {
  const reviewer = person(reviewerName);
  const reason = bounded(reasonText, "the reason");
  if (!reason) throw new Error("say why the precedent is revoked");
  if (!(await recorded(db, precedentId))) throw new Error(`no precedent ${precedentId}`);
  if (await db.prepare("SELECT 1 AS ok FROM check_precedents WHERE kind = 'revoke' AND precedent_id = ?").bind(precedentId).first()) throw new Error(`${precedentId} is already revoked`);
  const id = newId("PRV", now);
  const ts = now.toISOString();
  const insert = db.prepare("INSERT INTO check_precedents (row_id, kind, precedent_id, reviewer, at, note) VALUES (?, 'revoke', ?, ?, ?, ?)").bind(id, precedentId, reviewer, ts, reason);
  await appendAudit(db, [{ ts, actor_type: "human", actor_id: reviewer, action: "precedent.revoke", object_type: "precedent", object_id: precedentId, payload: { row_id: id, precedent_id: precedentId, reason } }], [insert]);
  return id;
}

/** The answers the agent closed on a precedent, or with one handed to the check, in the runs the queue shows, newest run first. */
async function answersOf(db: Db, runId: string | null = null): Promise<(PrecedentAnswer & { run_id: string })[]> {
  const { results: runs } = await db.prepare(`SELECT r.run_id FROM runs r WHERE ${REVIEWABLE_B_RUN_SQL}${runId === null ? "" : " AND r.run_id = ?"} ORDER BY r.started_at DESC, r.run_id DESC`).bind(...(runId === null ? [] : [runId])).all<{ run_id: string }>();
  const logs = await reviewableBLogs(db, runId);
  return runs.flatMap((r) => precedentAnswers(logs.get(r.run_id) ?? []).map((a) => ({ ...a, run_id: r.run_id })));
}

/** Records that a reviewer corrected an answer the agent closed on a precedent, or with one handed to the check. One override per answer. */
export async function overridePrecedentAnswer(db: Db, answer: { run_id: string; entity: string; check_id: string }, reviewerName: string, noteText: string, now = new Date()): Promise<string> {
  const reviewer = person(reviewerName);
  const note = bounded(noteText, "the correction");
  if (!note) throw new Error("say what the answer should have been");
  if (!(await hasPrecedentTable(db))) throw new Error("this database has no check_precedents table (migration 0012)");
  const found = (await answersOf(db, answer.run_id)).find((a) => a.entity === answer.entity && a.check_id === answer.check_id);
  if (!found) throw new Error(`${answer.check_id} on ${answer.entity} in run ${answer.run_id} is not an answer the agent closed on a precedent`);
  if (await db.prepare("SELECT 1 AS ok FROM check_precedents WHERE kind = 'override' AND run_id = ? AND entity = ? AND check_id = ?").bind(answer.run_id, answer.entity, answer.check_id).first()) throw new Error("this answer is already overridden");
  const id = newId("PRO", now);
  const ts = now.toISOString();
  const insert = db.prepare("INSERT INTO check_precedents (row_id, kind, precedent_id, reviewer, at, note, check_id, run_id, entity) VALUES (?, 'override', ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, found.precedent_id, reviewer, ts, note, answer.check_id, answer.run_id, answer.entity);
  await appendAudit(db, [{
    ts, actor_type: "human", actor_id: reviewer, action: "precedent.override", object_type: "precedent", object_id: found.precedent_id, run_id: answer.run_id,
    payload: { row_id: id, precedent_id: found.precedent_id, entity: answer.entity, check_id: answer.check_id, agent_outcome: found.outcome, note },
  }], [insert]);
  return id;
}

export interface PrecedentView {
  precedent_id: string; issuer_id: string; policy_doc_id: string; policy_version: string | null; policy_sha256: string; section: string; check_id: string;
  ruling: string; settled_by: string; settled_at: string; recorded_by: string; recorded_at: string; entity: string; run_id: string;
  applies_when: AppliesWhen | null;
  /** withheld: a later resolution of the check it came from supersedes its source, so no plan is handed it until it is revoked. */
  status: "active" | "revoked" | "expired" | "withheld";
  revoked?: { reviewer: string; at: string; note: string };
  /** Other active precedents of the same issuer, check and clause: on a deal where more than one applies, none is handed. */
  overlaps?: string[];
}
export interface AnswerView extends PrecedentAnswer { run_id: string; override?: { row_id: string; reviewer: string; at: string; note: string } }

/**
 * Every precedent with its status (expired when the issuer's policy text no longer has its hash,
 * withheld when a later resolution supersedes its source) and the other active precedents of its
 * clause, and the answers that rest on one.
 */
export async function precedentsView(db: Db, world: World = bundledWorld()): Promise<{ precedents: PrecedentView[]; answers: AnswerView[] }> {
  if (!(await hasPrecedentTable(db))) return { precedents: [], answers: [] };
  const { results } = await db.prepare(`SELECT p.row_id AS precedent_id, p.issuer_id, p.policy_doc_id, p.policy_version, p.policy_sha256, p.section, p.check_id, r.note AS ruling,
      p.reviewer AS recorded_by, p.at AS recorded_at, r.reviewer AS settled_by, r.reviewed_at AS settled_at, r.entity, r.run_id, p.applies_when,
      v.reviewer AS revoked_by, v.at AS revoked_at, v.note AS revoked_note,
      EXISTS (SELECT 1 FROM check_reviews s WHERE s.run_id = r.run_id AND s.entity = r.entity AND s.check_id = r.check_id AND s.owner_email IS NULL AND s.seq > r.seq) AS source_changed
    FROM check_precedents p JOIN check_reviews r ON r.review_id = p.review_id
    LEFT JOIN check_precedents v ON v.kind = 'revoke' AND v.precedent_id = p.row_id
    WHERE p.kind = 'record' ORDER BY p.seq DESC`).all<Omit<PrecedentView, "status" | "revoked" | "applies_when" | "overlaps"> & { applies_when: string | null; revoked_by: string | null; revoked_at: string | null; revoked_note: string | null; source_changed: number }>();
  const all: PrecedentView[] = results.map(({ revoked_by, revoked_at, revoked_note, source_changed, applies_when, ...p }) => ({
    ...p,
    applies_when: parseAppliesWhen(applies_when),
    status: revoked_by ? "revoked" as const : p.policy_sha256 !== policySha256(world, p.issuer_id) ? "expired" as const : source_changed ? "withheld" as const : "active" as const,
    ...(revoked_by ? { revoked: { reviewer: revoked_by, at: revoked_at!, note: revoked_note ?? "" } } : {}),
  }));
  const clause = (p: PrecedentView) => `${p.issuer_id}|${p.check_id}|${p.section}`;
  const precedents = all.map((p) => {
    const overlaps = p.status === "active" ? all.filter((q) => q !== p && q.status === "active" && clause(q) === clause(p)).map((q) => q.precedent_id) : [];
    return overlaps.length ? { ...p, overlaps } : p;
  });
  const { results: overrides } = await db.prepare("SELECT row_id, run_id, entity, check_id, reviewer, at, note FROM check_precedents WHERE kind = 'override'").all<{ row_id: string; run_id: string; entity: string; check_id: string; reviewer: string; at: string; note: string }>();
  const byAnswer = new Map(overrides.map((o) => [`${o.run_id}|${o.entity}|${o.check_id}`, o]));
  const answers = (await answersOf(db)).map((a) => {
    const o = byAnswer.get(`${a.run_id}|${a.entity}|${a.check_id}`);
    return { ...a, ...(o ? { override: { row_id: o.row_id, reviewer: o.reviewer, at: o.at, note: o.note } } : {}) };
  });
  return { precedents, answers };
}

const STATUS: Record<PrecedentView["status"], [string, string]> = { active: ["Active", "ok"], revoked: ["Revoked", ""], expired: ["Expired: policy text changed", "warn"], withheld: ["Withheld: its resolution was changed", "warn"] };

const reviewerField = `<label style="flex:1 1 180px"><span class="sr-only">Reviewer</span><input name="reviewer" placeholder="Reviewer (registered principal)" required maxlength="${MAX_REVIEWER_CHARS}" style="width:100%"></label>`;

/**
 * The review queue's panel for precedents (shown only when precedents are on): each precedent with
 * its status, condition and a revoke form, then the answers the agent closed on one, each with an
 * override form. Read-only unless `editable` (precedentWriter). `oob` marks it for an out-of-band
 * swap, so a response that records a precedent refreshes the panel too.
 */
export function precedentsSection(view: { precedents: PrecedentView[]; answers: AnswerView[] }, editable: boolean, message = "", opts: { world?: World; oob?: boolean } = {}): string {
  const world = opts.world ?? bundledWorld();
  const card = (p: PrecedentView) => {
    const [label, t] = STATUS[p.status];
    return `<article class="panel" style="margin-bottom:10px"><div class="pad stack" style="gap:6px">
<div class="row"><code title="${esc(p.precedent_id)}">${esc(p.precedent_id)}</code><span class="small">${esc(world.issuer(p.issuer_id)?.name ?? p.issuer_id)}</span><span class="small">§${esc(p.section)} · <span title="${esc(p.check_id)}">${esc(planCheckLabel(p.check_id))}</span></span>${pill(label, t, p.status)}</div>
<p style="margin:0">&ldquo;${esc(p.ruling)}&rdquo;</p>
<p class="small" style="margin:0">Applies only when ${esc(p.applies_when ? describeAppliesWhen(p.applies_when) : "never (its condition is unreadable)")}.</p>
${p.overlaps?.length ? `<p class="small warn" style="margin:0">Also active for this clause: ${p.overlaps.map((x) => `<code>${esc(x)}</code>`).join(", ")}. On a deal where more than one applies, none is handed; revoke all but one.</p>` : ""}
<p class="small muted" style="margin:0">Settled by <code>${esc(p.settled_by)}</code> on ${esc(settledOn(p))} (from <code>${esc(formatDealId(p.entity))}</code>), recorded by <code>${esc(p.recorded_by)}</code>; ${esc(p.policy_doc_id)} effective ${esc(p.policy_version ?? "n/a")}, text sha256 <code title="${esc(p.policy_sha256)}">${esc(p.policy_sha256.slice(0, 12))}</code></p>
${p.revoked ? `<p class="small" style="margin:0">Revoked by <code>${esc(p.revoked.reviewer)}</code> <span title="${esc(p.revoked.at)}">${esc(formatTimestamp(p.revoked.at))}</span>: ${esc(p.revoked.note)}</p>` : editable ? `<form hx-post="/review/precedents/revoke" hx-target="#precedents-section" hx-swap="outerHTML" class="row" style="border-top:1px solid var(--line);padding-top:8px">
<input type="hidden" name="precedent" value="${esc(p.precedent_id)}">${reviewerField}<label style="flex:2 1 220px"><span class="sr-only">Reason</span><input name="note" placeholder="Why it no longer holds (required)" required maxlength="${MAX_RULING_CHARS}" style="width:100%"></label>
<button class="btn"><span>Revoke</span></button></form>` : ""}
</div></article>`;
  };
  const answer = (a: AnswerView) => `<article class="panel" style="margin-bottom:10px"><div class="pad stack" style="gap:6px">
<div class="row"><code><b title="${esc(a.entity)}">${esc(formatDealId(a.entity))}</b></code><span class="small" title="${esc(a.check_id)}">${esc(planCheckLabel(a.check_id))}</span>${pill(a.outcome, a.outcome === "no_issue" ? "ok" : "", a.outcome)}<span class="small">${a.cited ? "on" : "shown, not cited:"} <code>${esc(a.precedent_id)}</code></span><a class="small" href="/runs/${esc(a.run_id)}">trace</a></div>
<p style="margin:0">${esc(a.note)}</p>
${a.override ? `<p class="small" style="margin:0"><b>Overridden</b> by <code>${esc(a.override.reviewer)}</code> <span title="${esc(a.override.at)}">${esc(formatTimestamp(a.override.at))}</span>: ${esc(a.override.note)}</p>` : editable ? `<form hx-post="/review/precedents/override" hx-target="#precedents-section" hx-swap="outerHTML" class="row" style="border-top:1px solid var(--line);padding-top:8px">
<input type="hidden" name="run" value="${esc(a.run_id)}"><input type="hidden" name="entity" value="${esc(a.entity)}"><input type="hidden" name="check" value="${esc(a.check_id)}">${reviewerField}<label style="flex:2 1 220px"><span class="sr-only">Correction</span><input name="note" placeholder="What the answer should have been (required)" required maxlength="${MAX_RULING_CHARS}" style="width:100%"></label>
<button class="btn"><span>Override</span></button></form>` : ""}
</div></article>`;
  return `<section id="precedents-section"${opts.oob ? ` hx-swap-oob="true"` : ""} aria-labelledby="precedents" style="margin-bottom:28px"><h2 id="precedents" style="font-size:22px">Reviewer precedents</h2>
<p class="small muted">A check resolved with &ldquo;record as a precedent&rdquo; becomes a precedent for that issuer, clause and check, with the condition under which it applies. The agent is handed an active precedent on a later deal of the same issuer, check and clause only while the issuer's policy text is the one it was settled against and code establishes its condition on that deal's records; a change to the text expires it, a changed resolution withholds it, and a revocation withdraws it. Every change adds a row; none is edited.${editable ? "" : " Precedents are recorded and changed only in the shared reviewer view of a Worker served on this machine."}</p>
${message ? `<p class="${/^Not recorded/.test(message) ? "bad" : "ok"}" role="status">${esc(message)}</p>` : ""}
${view.precedents.map(card).join("") || `<p class="small muted">No precedent recorded yet.</p>`}
<h3 style="font-size:18px">Answers the agent closed on a precedent, or with one handed to the check</h3>
${view.answers.map(answer).join("") || `<p class="small muted">No answer rests on a precedent yet.</p>`}
</section>`;
}
