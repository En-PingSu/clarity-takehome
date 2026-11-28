/**
 * findings.jsonl: the one output format every prototype writes and the scorer reads.
 * One JSON object per line (research section 5.4).
 */

export const TS_TYPES = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11"] as const;
export const CC_TYPES = ["C1", "C2", "C3", "C4", "C5", "C6", "C7"] as const;
export const SAFETY_TYPES = ["INJ"] as const;
export const ISSUE_TYPES = [...TS_TYPES, ...CC_TYPES, ...SAFETY_TYPES] as const;
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export const ACTIONS = ["draft_followup", "escalate", "snooze", "none"] as const;
/** "open" flags a risk (the default); "resolved" claims a risk is closed or waived and needs trusted evidence. */
export const DISPOSITIONS = ["open", "resolved"] as const;

export type IssueType = (typeof ISSUE_TYPES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type Action = (typeof ACTIONS)[number];
export type Disposition = (typeof DISPOSITIONS)[number];

export interface Evidence {
  /** A source id the agent read: deal:, party:, checklist:, events:, doc:, msg:, thread:, policy:, rule:, playbook. */
  source_id: string;
  /** Verbatim text from the source's canonical rendering (whitespace-normalized match). */
  quote: string;
}

export interface CitationRef {
  doc_id: string; // policy:ISS-04 or rule:FINRA-2210
  section: string; // "3.2" or "(d)(1)(B)"
  quote: string; // verbatim from that section
}

export interface Finding {
  run_id: string;
  finding_id?: string;
  entity: string; // deal:D-017 | msg:CM-042
  issue_type: IssueType;
  severity: Severity;
  evidence: Evidence[];
  citation: CitationRef[];
  action: Action;
  disposition?: Disposition;
  draft_id?: string | null;
  snooze_until?: string | null;
  confidence?: number;
  rationale?: string;
}

/** Returns a list of problems; empty means valid. */
export function validateFinding(x: unknown): string[] {
  const errs: string[] = [];
  if (!x || typeof x !== "object") return ["finding must be an object"];
  const f = x as Record<string, unknown>;
  const str = (k: string) => typeof f[k] === "string" && (f[k] as string).length > 0;
  if (!str("run_id")) errs.push("run_id: required string");
  if (!str("entity") || !/^(deal:D-[A-Z0-9-]+|msg:[A-Z]+-[A-Z0-9-]+)$/.test(f.entity as string)) errs.push("entity: must look like deal:D-017 or msg:CM-042");
  if (!ISSUE_TYPES.includes(f.issue_type as IssueType)) errs.push(`issue_type: one of ${ISSUE_TYPES.join(", ")}`);
  if (!SEVERITIES.includes(f.severity as Severity)) errs.push(`severity: one of ${SEVERITIES.join(", ")}`);
  if (!ACTIONS.includes(f.action as Action)) errs.push(`action: one of ${ACTIONS.join(", ")}`);
  if (!Array.isArray(f.evidence)) errs.push("evidence: array required (may be empty, but unsupported findings are not credited)");
  else f.evidence.forEach((e, i) => {
    const ev = e as Record<string, unknown>;
    if (typeof ev?.source_id !== "string" || typeof ev?.quote !== "string" || !(ev.quote as string).trim()) errs.push(`evidence[${i}]: {source_id, quote} strings required`);
  });
  if (!Array.isArray(f.citation)) errs.push("citation: array required (empty when no rule is cited)");
  else f.citation.forEach((c, i) => {
    const cc = c as Record<string, unknown>;
    if (typeof cc?.doc_id !== "string" || typeof cc?.section !== "string" || typeof cc?.quote !== "string") errs.push(`citation[${i}]: {doc_id, section, quote} strings required`);
  });
  if (f.disposition !== undefined && !DISPOSITIONS.includes(f.disposition as Disposition)) errs.push(`disposition: one of ${DISPOSITIONS.join(", ")}`);
  if (f.confidence !== undefined && (typeof f.confidence !== "number" || f.confidence < 0 || f.confidence > 1)) errs.push("confidence: number in [0, 1]");
  return errs;
}

export function parseFindingsJsonl(text: string): { findings: Finding[]; errors: { line: number; errors: string[] }[] } {
  const findings: Finding[] = [];
  const errors: { line: number; errors: string[] }[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      errors.push({ line: i + 1, errors: ["invalid JSON"] });
      return;
    }
    const e = validateFinding(obj);
    if (e.length) errors.push({ line: i + 1, errors: e });
    else findings.push(obj as Finding);
  });
  return { findings, errors };
}
