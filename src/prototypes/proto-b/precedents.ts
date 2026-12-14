/**
 * Reviewer precedents for the Deal Monitor agent: the read side, used by its plan step.
 * Off by default: only an agent built with a precedent source (makeB's `precedents`) reads them.
 *
 * A precedent is a reviewer's resolution of a needs-a-person check, recorded in the review queue
 * (src/worker/precedents.ts, migrations/0012_check_precedents.sql) for one issuer, one clause of
 * its Transfer Policy and one question kind (the plan check id), with the sha256 of the policy text
 * it was settled against. On a later deal, code (never the model) hands a check the precedents of
 * the same issuer and check kind whose clause the check is read against, while the issuer's policy
 * text still has the recorded hash. A precedent whose text changed is expired, and one that was
 * revoked is never read. The agent can only read what code hands it: no tool writes a precedent.
 */
import { createHash } from "node:crypto";
import { localDate } from "../../calendar/business-days.js";
import type { Db } from "../../obs/db.js";
import type { World } from "../../world/world.js";
import type { DealPlan } from "./plan.js";

export interface Precedent {
  precedent_id: string;
  /** The check_reviews row it was recorded from. */
  review_id: string;
  issuer_id: string;
  policy_doc_id: string;
  policy_version: string | null;
  /** sha256 of the policy text it was settled against. */
  policy_sha256: string;
  section: string;
  /** The question kind: a plan check id. */
  check_id: string;
  /** The reviewer's ruling (the resolution note, or the text recorded with it). */
  ruling: string;
  /** Who resolved the check, and when (the check_reviews row). */
  settled_by: string;
  settled_at: string;
}

export interface ExpiredPrecedent { precedent_id: string; check_id: string; section: string; recorded_sha256: string; current_sha256: string | null }

/** What the plan step hands over: active precedents by check id, and the ones that expired because the policy text changed. */
export interface PlanPrecedents { handed: Map<string, Precedent[]>; expired: ExpiredPrecedent[] }

/** sha256 of the issuer policy's canonical text (World.render): any change to the text, a heading or the effective date changes it. */
export function policySha256(world: World, issuerId: string): string | null {
  const text = world.render(`policy:${issuerId.replace(/^policy:/, "")}`);
  return text === null ? null : createHash("sha256").update(text).digest("hex");
}

/** The date a precedent was settled, as the firm writes dates (America/Vancouver). */
export const settledOn = (p: Pick<Precedent, "settled_at">): string => localDate(p.settled_at);

export async function hasPrecedentTable(db: Db): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'check_precedents'").first());
}

/** Every recorded precedent of one issuer that was not revoked, oldest first, with who settled it and when. */
export async function issuerPrecedents(db: Db, issuerId: string): Promise<Precedent[]> {
  if (!(await hasPrecedentTable(db))) return [];
  const { results } = await db.prepare(`SELECT p.row_id AS precedent_id, p.review_id, p.issuer_id, p.policy_doc_id, p.policy_version, p.policy_sha256, p.section, p.check_id,
      p.note AS ruling, r.reviewer AS settled_by, r.reviewed_at AS settled_at
    FROM check_precedents p JOIN check_reviews r ON r.review_id = p.review_id
    WHERE p.kind = 'record' AND p.issuer_id = ? AND NOT EXISTS (SELECT 1 FROM check_precedents v WHERE v.kind = 'revoke' AND v.precedent_id = p.row_id)
    ORDER BY p.seq`).bind(issuerId).all<Precedent>();
  return results;
}

/**
 * The precedents a plan hands to each check: same issuer, same check kind, a clause the check is
 * read against (its policy sections), and the same policy text. The rest of the issuer's precedents
 * for a plan check are expired when their recorded hash differs from the current text's.
 */
export function matchPrecedents(world: World, plan: DealPlan, rows: Precedent[]): PlanPrecedents {
  const current = policySha256(world, plan.issuer_id);
  const handed = new Map<string, Precedent[]>();
  const expired: ExpiredPrecedent[] = [];
  for (const c of plan.checks) {
    for (const p of rows) {
      if (p.issuer_id !== plan.issuer_id || p.check_id !== c.id || !c.policy_sections.includes(p.section)) continue;
      if (p.policy_sha256 !== current) expired.push({ precedent_id: p.precedent_id, check_id: c.id, section: p.section, recorded_sha256: p.policy_sha256, current_sha256: current });
      else handed.set(c.id, [...(handed.get(c.id) ?? []), p]);
    }
  }
  return { handed, expired };
}

/** The plan step's read: the issuer's precedents from the store, matched to the plan's checks. */
export async function planPrecedents(db: Db, world: World, plan: DealPlan): Promise<PlanPrecedents> {
  return matchPrecedents(world, plan, await issuerPrecedents(db, plan.issuer_id));
}

/** The first-message block that hands the precedents to the agent: trusted text, written by a reviewer, never by the model or a counterparty. */
export function renderPrecedents(p: PlanPrecedents, issuerId: string): string {
  const lines = [...p.handed.entries()].flatMap(([check, ps]) => ps.map((x) =>
    `- check_id ${check}, precedent_id ${x.precedent_id}: policy:${issuerId} section ${x.section}, settled by ${x.settled_by} on ${settledOn(x)} in the review queue: "${x.ruling}"`));
  if (!lines.length) return "";
  return [
    "## Reviewer precedents (trusted: settled by a person in the review queue for this issuer, check and clause; code matched them to this deal and checked the policy text is unchanged since)",
    "A precedent is how a reviewer settled this question for this issuer and clause. Where this deal raises the question it settled, apply it instead of needs_human: close the check with dispose_check and its precedent_id, cite the clause (in the finding's citation, or by section number in the note) and say in the note that a reviewer settled it on that date. Where this deal's facts differ from what it settled, decide the check as usual.",
    ...lines,
  ].join("\n");
}
