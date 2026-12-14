/**
 * Blind adjudication of the readers' splits (docs/evaluation/heldout-fix-prereg.md, section 4.5). No model call.
 *
 *   npx tsx scripts/realism/heldout/rescore-adjudicate.ts --build          # writes eval/realism/heldout-fix/disagreements.json
 *   npx tsx scripts/realism/heldout/rescore-adjudicate.ts --show 1 40      # prints items 1 to 40 for reading
 *   npx tsx scripts/realism/heldout/rescore-adjudicate.ts --check          # exits 1 unless every item has a decision
 *
 * A split is a summary and graded fact where one reader says `stated` and the other does not. Each is
 * shown with a random id, the question, the parties, the fact, the summary and both readers' verdicts
 * and quoted words: never the arm, draw or the summary's label. Decisions go in
 * eval/realism/heldout-fix/adjudication.json as { "decisions": { "<id>": { "stated": true|false, "why": "..." } } }.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import { deadlineText, kindOf } from "./fix-lib.js";
import { HELDOUT_QUESTIONS, type HKind } from "./lib.js";
import { BLINDED, OUT } from "./rescore-blind.js";
import { FACTS, loadFacts, loadReadings } from "./rescore-read.js";
import { seededShuffle, sha256, type BlindQuestion, type Cell } from "./rescore-lib.js";

export const DISAGREEMENTS = join(OUT, "disagreements.json");
export const ADJUDICATION = join(OUT, "adjudication.json");

export type Split = { id: string; qid: string; label: string; fact: string; a: Cell; b: Cell };

/** Every split between the two readers, on questions both read. */
export function splits(): Omit<Split, "id">[] {
  const a = new Map(loadReadings("A").map((l) => [l.qid, l]));
  const out: Omit<Split, "id">[] = [];
  for (const lb of loadReadings("B")) {
    const la = a.get(lb.qid);
    if (!la) throw new Error(`${lb.qid}: read by B but not by A`);
    for (const label of lb.labels) for (const fact of lb.facts) {
      const ca = la.cells[label]?.[fact], cb = lb.cells[label]?.[fact];
      if (!ca || !cb) throw new Error(`${lb.qid} ${label}/${fact}: a reader's verdict is missing`);
      if ((ca.verdict === "stated") !== (cb.verdict === "stated")) out.push({ qid: lb.qid, label, fact, a: ca, b: cb });
    }
  }
  return out;
}

export type Decisions = Record<string, { stated: boolean; why: string }>;
export function loadDecisions(): Decisions {
  return existsSync(ADJUDICATION) ? (JSON.parse(readFileSync(ADJUDICATION, "utf8")) as { decisions: Decisions }).decisions : {};
}
/** The decision for (qid, label, fact), through the disagreement file's ids. */
export function decisionMap(): Map<string, boolean> {
  if (!existsSync(DISAGREEMENTS)) return new Map();
  const items = (JSON.parse(readFileSync(DISAGREEMENTS, "utf8")) as { items: Split[] }).items;
  const d = loadDecisions();
  return new Map(items.filter((i) => d[i.id]).map((i) => [`${i.qid}|${i.label}|${i.fact}`, d[i.id].stated]));
}

function main() {
  const { flags } = parseArgs();
  const blinded = new Map((JSON.parse(readFileSync(BLINDED, "utf8")) as { questions: BlindQuestion[] }).questions.map((q) => [q.qid, q]));
  const facts = loadFacts();
  if (flags.build) {
    if (existsSync(DISAGREEMENTS)) throw new Error(`${DISAGREEMENTS} exists`);
    const seed = randomBytes(16).toString("hex");
    const raw = seededShuffle(splits(), seed, "splits", (s) => `${s.qid}|${s.label}|${s.fact}`);
    const items: Split[] = raw.map((s, i) => ({ id: `D${String(i + 1).padStart(3, "0")}`, ...s }));
    writeFileSync(DISAGREEMENTS, `${JSON.stringify({ schema: "clarity-heldout-fix-disagreements/v1", facts_sha256: sha256(readFileSync(FACTS, "utf8")), count: items.length, items }, null, 1)}\n`, { flag: "wx" });
    console.log(`${items.length} splits written to ${DISAGREEMENTS}`);
    return;
  }
  const items = (JSON.parse(readFileSync(DISAGREEMENTS, "utf8")) as { items: Split[] }).items;
  if (flags.check) {
    const d = loadDecisions();
    const open = items.filter((i) => !d[i.id] || typeof d[i.id].stated !== "boolean" || !d[i.id].why);
    const extra = Object.keys(d).filter((k) => !items.some((i) => i.id === k));
    console.log(`${items.length} splits; ${items.length - open.length} decided; ${open.length} open; ${extra.length} unknown ids`);
    if (open.length || extra.length) process.exit(1);
    return;
  }
  if (flags.show) {
    const from = Number(flags.show), to = Number((parseArgs().positional[0] ?? from + 19));
    for (const it of items.slice(from - 1, to)) {
      const fq = facts.get(it.qid)!, f = fq.facts.find((x) => x.id === it.fact)!;
      const summary = blinded.get(it.qid)!.items.find((x) => x.label === it.label)!.summary;
      console.log([
        `==== ${it.id}  ${it.qid}  [${it.fact}]`,
        `Q: ${HELDOUT_QUESTIONS[kindOf(it.qid) as HKind].question.slice(0, 90)}...`,
        `Parties: ${fq.parties.map((p) => `${p.label} = ${p.name}`).join("; ")}`,
        `Fact: ${f.statement}`,
        `  actor: ${f.actor} | trigger: ${f.trigger ?? "-"} | consequence: ${f.consequence}${f.deadline ? ` | deadline: ${deadlineText(f.deadline)}` : ""}`,
        `Answer: ${summary}`,
        `A: ${it.a.verdict} "${it.a.quote}"`,
        `B: ${it.b.verdict} "${it.b.quote}"`,
      ].join("\n"));
    }
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
