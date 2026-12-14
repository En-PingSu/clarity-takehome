/**
 * The held-out key correction (docs/evaluation/heldout-fix-prereg.md, section 3): the corrected facts (rubric
 * v2) and the corrected citation key (key v2), parsed from one hand-written source file,
 * eval/realism/heldout/fix/facts.src. The frozen key.json and rubric.json are never edited.
 *
 * A fact is atomic: one actor, one trigger, one consequence, and, for a deadline, its duration, unit,
 * direction, start event and clock time (or "redacted" / "unstated"). Every frozen graded term of a corrected
 * row is either mapped onto a fact (`<from ids>`) or dropped with a reason, so nothing is lost silently.
 *
 * Source format, one block per question:
 *
 *   # HO-C01-change_of_control
 *   verdict: positive                          (positive | none | scope_disputed)
 *   reread: yes                                (yes: the whole agreement was searched; no: the cited sections only)
 *   parties: the Company = Ashworth, Inc.; Nantz Communications = Nantz Communications, Inc.
 *   groups: 23/p2 ; 15, 15/p2                  (required groups: ';' between groups, ',' between interchangeable sections; omitted = the frozen required, one group)
 *   accept: 24, 25                             (accepted sections beyond the frozen accepted set and the groups)
 *   F <id> G|O <sec,sec> <frozen-id,frozen-id|-> | actor | trigger | consequence [| deadline] [|| why optional]
 *   drop <frozen-id>: reason
 *   change: free text, repeatable
 *
 * A deadline is "60 day; within; after X receives notice of Y" (optionally "; clock 11:59 p.m. Eastern"),
 * "redacted; within; after the closing", or "unstated". Units: day, business day, trading day, week, month,
 * year, hour. A trigger of "-" means the fact has no trigger beyond the question's.
 *
 * Square brackets inside an actor, trigger or consequence ("[by written notice]", "[defined in 5.1(d): ...]")
 * mark context for the reader: an answer need not state it, but must not contradict it. "[*]" inside a quoted
 * passage is the filing's own redaction mark, not context.
 */
import type { HeldoutRow } from "./corpus.js";

export const FIX_FACTS_SCHEMA = "clarity-heldout-facts/v2";
export const FIX_KEY_SCHEMA = "clarity-heldout-key/v2";
export const FIX_VERSION = "heldout-fix-v1";

export const UNITS = ["day", "business day", "trading day", "week", "month", "year", "hour"] as const;
export type Deadline =
  | { kind: "period"; n: number; unit: (typeof UNITS)[number]; direction: string; start: string; clock: string | null }
  | { kind: "redacted"; direction: string; start: string }
  | { kind: "unstated" };

export type Fact = {
  id: string;
  graded: boolean;
  sections: string[];
  /** Frozen rubric term ids this fact replaces (none for a new fact). */
  from: string[];
  actor: string;
  /** null: no trigger beyond the question's own event. */
  trigger: string | null;
  consequence: string;
  deadline: Deadline | null;
  why_optional: string | null;
  /** The fact in one sentence, built from its elements (what the readers see beside the elements). */
  statement: string;
};

export type FixRow = {
  qid: string;
  verdict: "positive" | "none" | "scope_disputed";
  reread: boolean;
  parties: { label: string; name: string }[];
  /** null: the frozen required sections, as one group. */
  groups: string[][] | null;
  accept: string[];
  facts: Fact[];
  drops: { id: string; why: string }[];
  changes: string[];
};

export function deadlineText(d: Deadline): string {
  if (d.kind === "unstated") return "the agreement states no period";
  if (d.kind === "redacted") return `${d.direction} a period the filing redacts, ${d.start}`;
  const unit = d.n === 1 ? d.unit : `${d.unit}s`;
  return `${d.direction} ${d.n} ${unit} ${d.start}${d.clock ? `, by ${d.clock}` : ""}`;
}

/** A trigger that is already a time or condition phrase ("during the Term", "before the assignment takes effect") takes no "When". */
const PHRASE_TRIGGER = /^(during|throughout|before|until|after|starting|as|in)\b/i;
/** A consequence that is its own clause ("the transaction is deemed an assignment", "ISO may terminate") follows the actor after a colon. */
const OWN_SUBJECT = /^(the|it|its|this|that|these|those|a|an|no|nothing)\b|^[A-Z]/;

/** The fact as one sentence: "When <trigger>, <actor> <consequence>[ (<deadline>)]." */
export function statementOf(f: Pick<Fact, "actor" | "trigger" | "consequence" | "deadline">): string {
  const core = `${f.actor}${OWN_SUBJECT.test(f.consequence) ? ":" : ""} ${f.consequence}${f.deadline ? ` (${deadlineText(f.deadline)})` : ""}`;
  const s = f.trigger ? `${PHRASE_TRIGGER.test(f.trigger) ? f.trigger : `When ${f.trigger}`}, ${core}` : core;
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.?!]$/.test(s) ? "" : "."}`;
}

export function parseDeadline(raw: string, where: string): Deadline {
  const t = raw.trim();
  if (t === "unstated") return { kind: "unstated" };
  const parts = t.split(";").map((x) => x.trim());
  if (parts[0] === "redacted") {
    if (parts.length !== 3 || !parts[1] || !parts[2]) throw new Error(`${where}: a redacted deadline is "redacted; <direction>; <start>"`);
    return { kind: "redacted", direction: parts[1], start: parts[2] };
  }
  const m = /^(\d+(?:\.\d+)?)\s+(.+)$/.exec(parts[0] ?? "");
  if (!m || parts.length < 3 || parts.length > 4 || !parts[1] || !parts[2]) throw new Error(`${where}: a deadline is "<n> <unit>; <direction>; <start>[; clock <time>]", got ${JSON.stringify(raw)}`);
  const unit = m[2].trim() as (typeof UNITS)[number];
  if (!UNITS.includes(unit)) throw new Error(`${where}: unknown unit ${JSON.stringify(m[2])}`);
  let clock: string | null = null;
  if (parts[3] !== undefined) {
    if (!parts[3].startsWith("clock ")) throw new Error(`${where}: the fourth deadline part must be "clock <time>"`);
    clock = parts[3].slice(6).trim();
  }
  return { kind: "period", n: Number(m[1]), unit, direction: parts[1], start: parts[2], clock };
}

const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Parses facts.src. Throws on any malformed line, with its line number. */
export function parseFactsSource(text: string): FixRow[] {
  const rows: FixRow[] = [];
  let cur: FixRow | null = null;
  text.split("\n").forEach((line, i) => {
    const where = `facts.src line ${i + 1}`;
    const l = line.trimEnd();
    if (!l.trim() || l.startsWith("//")) return;
    const head = /^# (HO-C\d{2}-(?:rofr|assignment|change_of_control))$/.exec(l);
    if (head) {
      if (rows.some((r) => r.qid === head[1])) throw new Error(`${where}: ${head[1]} appears twice`);
      cur = { qid: head[1], verdict: "positive", reread: false, parties: [], groups: null, accept: [], facts: [], drops: [], changes: [] };
      rows.push(cur);
      return;
    }
    if (!cur) throw new Error(`${where}: text before the first "# <qid>" line`);
    const row: FixRow = cur;
    const kv = /^(verdict|reread|parties|groups|accept|change):\s*(.*)$/.exec(l);
    if (kv) {
      const [, k, v] = kv;
      if (k === "verdict") {
        if (!["positive", "none", "scope_disputed"].includes(v)) throw new Error(`${where}: verdict ${v}`);
        row.verdict = v as FixRow["verdict"];
      } else if (k === "reread") {
        if (v !== "yes" && v !== "no") throw new Error(`${where}: reread is yes or no`);
        row.reread = v === "yes";
      } else if (k === "parties") {
        row.parties = v.split(";").map((p) => p.trim()).filter(Boolean).map((p) => {
          const m = /^(.+?)\s*=\s*(.+)$/.exec(p);
          if (!m) throw new Error(`${where}: a party is "<label> = <name>"`);
          return { label: m[1], name: m[2] };
        });
      } else if (k === "groups") {
        row.groups = v.split(";").map(splitList).filter((g) => g.length);
        if (!row.groups.length) throw new Error(`${where}: empty groups`);
      } else if (k === "accept") row.accept.push(...splitList(v));
      else row.changes.push(v);
      return;
    }
    const drop = /^drop\s+(\S+):\s*(.+)$/.exec(l);
    if (drop) { row.drops.push({ id: drop[1], why: drop[2] }); return; }
    const f = /^F\s+([a-z0-9-]+)\s+([GO])\s+<([^>]*)>\s+<([^>]*)>\s*\|(.*)$/.exec(l);
    if (!f) throw new Error(`${where}: not a recognised line: ${l.slice(0, 80)}`);
    const [, id, g, secs, from, rest] = f;
    const [main, why] = rest.split("||").map((x) => x.trim());
    const parts = main.split("|").map((x) => x.trim());
    if (parts.length < 3 || parts.length > 4 || parts.slice(0, 3).some((x) => !x)) throw new Error(`${where}: a fact is "| actor | trigger | consequence [| deadline]"`);
    const graded = g === "G";
    if (graded && why) throw new Error(`${where}: a graded fact has no "why optional"`);
    if (!graded && !why) throw new Error(`${where}: an optional fact needs "|| why optional"`);
    if (row.facts.some((x) => x.id === id)) throw new Error(`${where}: fact id ${id} repeats in ${row.qid}`);
    const [actor, trig, consequence, dl] = parts;
    const deadline = dl ? parseDeadline(dl, where) : null;
    const trigger = trig === "-" ? null : trig;
    const fact: Fact = { id, graded, sections: splitList(secs), from: from.trim() === "-" ? [] : splitList(from), actor, trigger, consequence, deadline, why_optional: why ?? null, statement: "" };
    fact.statement = statementOf(fact);
    if (!fact.sections.length) throw new Error(`${where}: a fact names its sections`);
    row.facts.push(fact);
  });
  return rows;
}

/** The kind of a question id. */
export const kindOf = (qid: string) => qid.replace(/^HO-C\d{2}-/, "");

/**
 * Checks the parsed rows against the frozen key and rubric and the corpus's section ids. Returns every
 * problem (an empty list passes): unknown sections, frozen graded terms neither mapped nor dropped, a
 * positive with no graded fact, a non-positive with facts or groups, a mapped id the frozen row lacks.
 */
export function validateRows(
  rows: FixRow[],
  frozenKey: Map<string, HeldoutRow>,
  frozenRubric: Map<string, { terms: { id: string; graded: boolean }[] }>,
  sectionIds: (qid: string) => Set<string>,
  mustCover: string[],
): string[] {
  const out: string[] = [];
  const byQ = new Map(rows.map((r) => [r.qid, r]));
  for (const q of mustCover) if (!byQ.has(q)) out.push(`${q}: no corrected row (every measured positive needs one)`);
  for (const r of rows) {
    const k = frozenKey.get(r.qid);
    if (!k) { out.push(`${r.qid}: not in the frozen key`); continue; }
    const ids = sectionIds(r.qid);
    const named = [...(r.groups ?? []).flat(), ...r.accept, ...r.facts.flatMap((f) => f.sections)];
    for (const s of named) if (!ids.has(s)) out.push(`${r.qid}: section ${s} is not in the agreement`);
    if (!r.parties.length && r.verdict !== "none") out.push(`${r.qid}: no parties`);
    if (r.verdict === "positive") {
      if (!r.facts.some((f) => f.graded)) out.push(`${r.qid}: a positive with no graded fact`);
      if (!r.groups && k.grade !== "positive") out.push(`${r.qid}: a new positive needs its groups`);
    } else if (r.verdict === "none") {
      if (r.facts.length || r.groups) out.push(`${r.qid}: a "none" row has no facts or groups`);
    }
    const frozen = frozenRubric.get(r.qid);
    const frozenIds = new Set((frozen?.terms ?? []).map((t) => t.id));
    const mapped = new Set(r.facts.flatMap((f) => f.from));
    for (const id of mapped) if (!frozenIds.has(id)) out.push(`${r.qid}: maps unknown frozen term ${id}`);
    for (const d of r.drops) if (!frozenIds.has(d.id)) out.push(`${r.qid}: drops unknown frozen term ${d.id}`);
    for (const t of frozen?.terms ?? []) {
      if (!t.graded) continue;
      const m = mapped.has(t.id), d = r.drops.some((x) => x.id === t.id);
      if (!m && !d) out.push(`${r.qid}: frozen graded term ${t.id} is neither mapped nor dropped`);
      if (m && d) out.push(`${r.qid}: frozen term ${t.id} is both mapped and dropped`);
    }
  }
  return out;
}

export type KeyV2Row = HeldoutRow & { required_groups: string[][]; fix: { changed: boolean; reasons: string[] } };

/** Key v2: the frozen row, with the corrected verdict, groups and accepted sections where a corrected row gives them. */
export function keyV2(frozen: HeldoutRow[], rows: FixRow[]): KeyV2Row[] {
  const byQ = new Map(rows.map((r) => [r.qid, r]));
  const uniq = (xs: string[]) => [...new Set(xs)];
  return frozen.map((k) => {
    const r = byQ.get(k.qid);
    const base: KeyV2Row = { ...k, required_groups: k.grade === "positive" ? [[...k.required]] : [], fix: { changed: false, reasons: [] } };
    if (!r) return base;
    const reasons = [...r.changes];
    if (r.verdict === "none") {
      const changed = k.grade !== "none";
      return { ...k, grade: "none", required: [], accepted: [], required_groups: [], fix: { changed, reasons } };
    }
    if (r.verdict === "scope_disputed") {
      const yes = uniq([...(k.yes_reading ?? []), ...k.accepted, ...(r.groups ?? []).flat(), ...r.accept]);
      return { ...k, grade: "scope_disputed", required: [], accepted: [], yes_reading: yes, required_groups: [], fix: { changed: k.grade !== "scope_disputed", reasons } };
    }
    const groups = r.groups ?? [[...k.required]];
    const required = uniq(groups.flat());
    const accepted = uniq([...required, ...k.accepted, ...r.accept]);
    const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
    const changed = k.grade !== "positive" || !same(required, k.required) || !same(accepted, k.accepted) || groups.length > 1;
    return { ...k, grade: "positive", required, accepted, required_groups: groups, fix: { changed, reasons } };
  });
}

/** Strict, all groups: a faithful citation in every required group (descriptive, key v2 only). */
export function citesEveryGroup(faithful: string[], groups: string[][]): boolean {
  return groups.length > 0 && groups.every((g) => g.some((s) => faithful.includes(s)));
}
