/**
 * Per-deal state for B (one per entity span) and B's own trace events. B's events
 * are ordinary `log` events in the shared event log (so every sink, the trace page
 * and replay carry them) with `clarity.b.kind` naming what they are and
 * `clarity.b.json` holding the payload:
 *
 *   plan               the code plan: checks, status hints, facts
 *   memory             a remembered fact with its trust and verified flag
 *   finding_meta       finding_id, issue_type, first_pass_valid, rescued_by_retry
 *   finding_dropped    a finding the verifier rejected twice (verifier.fail)
 *   check_disposition  the model's disposition of one plan check
 *   draft_rejected     a draft refused because a field came from untrusted text
 *   needs_human        the deal needs a person: reasons and checks
 *   coverage           checks dispositioned / required, missing ones, turns used
 *   draft_check        the advisory semantic draft check on one draft (only with the check on, draft-check.ts)
 *   ownership_route    the ownership route's plan step: the records read and the path detector's verdict
 *                      (logged only; the model never sees the verdict)
 *   ownership_check    the cross-check after the loop: the agent's view, the detector's, and any override
 *   precedents         reviewer precedents handed to each check, expired ones, and ones withheld on this deal (only when precedents are on)
 */
import { canonicalJson } from "../../obs/canonical.js";
import { A } from "../../obs/events.js";
import type { EntityRecorder } from "../../obs/recorder.js";
import type { DealPlan } from "./plan.js";
import type { Precedent, WithheldPrecedent } from "./precedents.js";

export const B_KIND = "clarity.b.kind";
export const B_JSON = "clarity.b.json";

export type BEventKind = "plan" | "memory" | "finding_meta" | "finding_dropped" | "check_disposition" | "draft_rejected" | "needs_human" | "coverage" | "none_check" | "draft_check" | "ownership_route" | "ownership_check" | "precedents";

export async function bEvent(span: EntityRecorder, kind: BEventKind, payload: unknown, level: "info" | "warn" = "info"): Promise<void> {
  await span.run.emit("log", span.run.recorder.ids.spanId(), span.span_id, span.entity, {
    [A.level]: level, [A.message]: `b.${kind}`, [B_KIND]: kind, [B_JSON]: canonicalJson(payload),
  });
}

export interface Disposition {
  check_id: string;
  outcome: "finding_recorded" | "no_issue" | "needs_human";
  note: string;
  finding_ids: string[];
  /** The reviewer precedent the disposition rests on (only when precedents are on). */
  precedent_id?: string;
  /** A precedent the agent cited for no_issue that code had withheld or expired on this deal: the check closed needs_human instead. */
  precedent_refused?: string;
}

export interface DealState {
  plan: DealPlan;
  boundary: string;
  /** Verifier rejections per issue type (after one, the next attempt is the one retry). */
  attempts: Map<string, number>;
  /** citations: "doc_id#section" of each citation; disposition: open or resolved (the ownership cross-check reads both). */
  recorded: { finding_id: string; issue_type: string; rescued_by_retry: boolean; citations?: string[]; disposition?: "open" | "resolved" }[];
  dispositions: Map<string, Disposition>;
  drafts: string[];
  /** Draft proposed for an issue code (propose_draft for_issue_type), linked by record_finding. */
  draftFor: Map<string, string>;
  /** Checks that already had the second look before a no-clause no_issue (none-check.ts); optional so older callers need not set it. */
  noneChecked?: Set<string>;
  /**
   * The ownership route only: the registry and list records get_ownership_records returned in the plan step. Set
   * only after that read succeeds; the verifier accepts registry evidence and a FIRM-KYC 3.1 citation only then.
   */
  registrySources?: Set<string>;
  /** Reviewer precedents the plan step handed to each check (only when precedents are on). */
  precedents?: Map<string, Precedent[]>;
  /** Precedents of a check and clause the plan step did not hand over on this deal (withheld or expired), and why. */
  precedentsWithheld?: WithheldPrecedent[];
}

const STATES = new WeakMap<EntityRecorder, DealState>();

export function setState(span: EntityRecorder, s: DealState): void {
  STATES.set(span, s);
}

export function stateOf(span: EntityRecorder): DealState {
  const s = STATES.get(span);
  if (!s) throw new Error("proto-b: no deal state for this span (the plan step did not run)");
  return s;
}
