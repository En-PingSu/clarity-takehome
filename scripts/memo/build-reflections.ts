/**
 * Build the policy reflections for the MeMo experiment (docs/evaluation/memo-experiment.md):
 * MeMo's five-step synthesis (arXiv 2605.15156, Alg. 1) run once over the 12 issuer
 * Transfer Policies with a generator model, with no memory-model training.
 *
 *   CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/memo/build-reflections.ts [--issuers ISS-01,ISS-02 [--merge]] [--max-usd 0.4] [--raw-dir <dir outside the repo>]
 *
 * --issuers alone is a probe and writes nothing; with --merge it rebuilds those issuers
 * and replaces them in the existing file (their cost is added to the file's cost).
 *
 * Mapping to the paper: a chunk is one numbered clause, a document is one issuer's
 * policy, and the Step 5 group is all clauses of one policy (the paper's case of a long
 * document segmented into chunks). For cost, each call handles every clause of one
 * policy and labels each pair with its clause; Steps 1 to 3 are told to use only that
 * clause. Steps:
 *   1a direct extraction, 1b indirect extraction        (per clause)
 *   2  consolidation of pairs from the same clause      (per clause)
 *   3  verification and rewriting for self-containment  (per clause, model), then the
 *      code check in src/prototypes/proto-b/reflections.ts (discard on failure)
 *   4  entity surfacing over the verified pairs         (per policy), code check
 *   5  cross-clause synthesis: converging clues and parallel properties (per policy), code check
 * The generator sees only the policies: never deals, answer keys or test sets.
 * Output: data/reflections/<version>/reflections.json (reflections with source clause ids,
 * counts and cost). The build reserves --max-usd in the shared spend ledger (scripts/lib/spend-ledger.ts)
 * before its first call and settles it at its real cost at the end.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { costUsd, normalizeUsage } from "../../src/obs/pricing.js";
import { refusedBeforeInference, retryableRefusal } from "../../src/obs/model.js";
import { checkReflection, REFLECTIONS_VERSION, type Reflection, type ReflectionFile, type ReflectionStep } from "../../src/prototypes/proto-b/reflections.js";
import { loadReflections, reflectionsPath } from "../../src/prototypes/proto-b/reflections-file.js";
import { loadWorld } from "../../src/world/load-node.js";
import type { IssuerPolicy } from "../../src/world/types.js";
import { parseArgs } from "../lib/common.js";
import { openScriptLedger, scriptCapOverride } from "../lib/spend-ledger.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";

const { flags } = parseArgs();
const MODEL = String(flags.model ?? "claude-haiku-5-5");
const MAX_USD = Number(flags["max-usd"] ?? 0.4);
const rawDir = typeof flags["raw-dir"] === "string" ? flags["raw-dir"] : null;
const world = loadWorld();
const only = typeof flags.issuers === "string" ? new Set(flags.issuers.split(",")) : null;
const policies = world.data.policies.filter((p) => !only || only.has(p.issuer_id));
const apiKey = apiKeyFromEnvFile();
if (!apiKey) { console.error("no ANTHROPIC_API_KEY in the file named by CLARITY_ENV_FILE"); process.exit(2); }
const client = new Anthropic({ apiKey, maxRetries: 0 }); // callOnce retries only pre-inference refusals, which are not billed
// The build's whole --max-usd is reserved in the shared spend ledger before the first call and settled at the end.
const ledger = await openScriptLedger(scriptCapOverride(flags["monthly-cap-usd"]));
const reservation = await ledger.reserve(`memo-build-${only ? "partial" : "full"}`, MAX_USD);

// ---- prompts --------------------------------------------------------------------------

const ROLE = "You build a memory of one issuer's Transfer Policy for the Transaction Services team at a pre-IPO secondary marketplace. The memory is a set of question-and-answer pairs (reflections) that an analyst can read without the policy.";
const RULES = `Rules for every pair:
- The question names the issuer ("Under <issuer name>'s Transfer Policy, ...") and can be understood alone: no pronouns without a referent, no "this section" or "the above".
- The answer is short (one to three sentences), states only what the cited clauses say, and keeps numbers, units (calendar days versus Business Days), names and defined terms exactly as the clauses word them. Never compute dates or add periods together.
- "section" is the clause number the pair rests on.`;

const PROMPTS = {
  direct: `${ROLE}\n\nStep 1a, direct extraction. Treat each numbered clause below as a separate chunk. For EACH clause, write question-and-answer pairs for the facts the clause states explicitly: every period with its length, unit and start, who may act and how, required documents, thresholds, named companies, dates. Use only that clause for its pairs. Write one to four pairs per clause; skip clauses that state no operative fact.\n\n${RULES}`,
  indirect: `${ROLE}\n\nStep 1b, indirect extraction. Treat each numbered clause below as a separate chunk. For EACH clause, write pairs for what follows from the clause without being stated in so many words: consequences, what does NOT count (for example what is not a waiver), edge cases, how the rule applies to a concrete situation. Use only that clause; do not invent numbers or facts it does not give. Write zero to three pairs per clause.\n\n${RULES}`,
  merge: `${ROLE}\n\nStep 2, consolidation. Below are the clauses and the pairs extracted from them, grouped by clause. Within the SAME clause, find pairs that share a context (the same right, period, document or restriction) and combine them into one pair that covers several facts at once. Return only the new merged pairs, each with its clause and the ids of the pairs it merges. Never merge pairs from different clauses.\n\n${RULES}`,
  verify: `${ROLE}\n\nStep 3, verification and rewriting. Below are the clauses and candidate pairs, each with an id and its clause. For EACH pair decide:
- keep: someone who has never seen the policy can understand the question and the answer alone, and the clause supports every word of the answer;
- rewrite: fix it using its clause (name the issuer, resolve pronouns and implicit references, correct or remove any detail the clause does not support) and give the new question and answer;
- discard: it cannot be made self-contained and supported.
Return one verdict per id.\n\n${RULES}`,
  entity: `${ROLE}\n\nStep 4, entity surfacing. Below are verified pairs about one policy, with their clauses. List the named entities and defined terms they mention (the issuer itself, its General Counsel, Major Investors, named competitors, defined periods such as the Company ROFR Period, required documents such as a joinder). For each, gather the facts about it across all the pairs, and write one to three pairs where the QUESTION describes the entity by its attributes and relationships and the ANSWER names it, from single-fact to multi-fact questions. Each pair lists every clause its facts come from.\n\n${RULES.replace('"section" is the clause number the pair rests on.', '"sections" lists every clause number the pair rests on.')}`,
  cross: `${ROLE}\n\nStep 5, cross-clause synthesis. Below are all the clauses of one policy and the verified and entity pairs built from them. Find connections ACROSS different clauses and write pairs that each draw on at least two clauses:
- converging clues: facts from several clauses that together answer one question (for example how the whole ROFR process runs from delivery of the notice to the end of any investor period, and from when the closing window counts; what a material change does to the periods; which documents a closing needs);
- parallel properties: different periods, documents or restrictions in this policy that share an attribute (for example which periods count Business Days and which count calendar days; which rights can be waived and how).
Write eight to fifteen pairs. Each pair lists every clause it rests on.\n\n${RULES.replace('"section" is the clause number the pair rests on.', '"sections" lists every clause number the pair rests on.')}`,
};
const promptSha = createHash("sha256").update(JSON.stringify(PROMPTS)).digest("hex");

const PAIR = { type: "object", properties: { section: { type: "string" }, question: { type: "string" }, answer: { type: "string" } }, required: ["section", "question", "answer"], additionalProperties: false };
const MULTI = { type: "object", properties: { sections: { type: "array", items: { type: "string" } }, question: { type: "string" }, answer: { type: "string" } }, required: ["sections", "question", "answer"], additionalProperties: false };
const SCHEMAS: Record<string, Anthropic.Tool["input_schema"]> = {
  direct: { type: "object", properties: { pairs: { type: "array", items: PAIR } }, required: ["pairs"] },
  indirect: { type: "object", properties: { pairs: { type: "array", items: PAIR } }, required: ["pairs"] },
  merge: { type: "object", properties: { pairs: { type: "array", items: { ...PAIR, properties: { ...PAIR.properties, merges: { type: "array", items: { type: "string" } } } } } }, required: ["pairs"] },
  verify: { type: "object", properties: { verdicts: { type: "array", items: { type: "object", properties: { id: { type: "string" }, verdict: { type: "string", enum: ["keep", "rewrite", "discard"] }, question: { type: "string" }, answer: { type: "string" } }, required: ["id", "verdict"] } } }, required: ["verdicts"] },
  entity: { type: "object", properties: { pairs: { type: "array", items: { ...MULTI, properties: { ...MULTI.properties, entity: { type: "string" } } } } }, required: ["pairs"] },
  cross: { type: "object", properties: { pairs: { type: "array", items: { ...MULTI, properties: { ...MULTI.properties, kind: { type: "string", enum: ["converging", "parallel"] } } } } }, required: ["pairs"] },
};

// ---- model calls with cost accounting ---------------------------------------------------

const MAX_TOKENS = 16_000;
const spend = { usd: 0, reserved: 0, unknown: 0, calls: 0, input_tokens: 0, output_tokens: 0 };
/** An estimate of one call's largest cost, not a bound: about two characters per input token and a full max_tokens output. --max-usd is a soft threshold. */
function worstCaseUsd(step: keyof typeof PROMPTS, user: string): number {
  const chars = PROMPTS[step].length + user.length + JSON.stringify(SCHEMAS[step]).length;
  const input = Math.ceil(chars / 2) + 1_000;
  return costUsd(MODEL, { input_tokens: input, uncached_input_tokens: input, cache_write_input_tokens: 0, cache_write_1h_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: MAX_TOKENS });
}
async function call(step: keyof typeof PROMPTS, user: string, issuer: string): Promise<Record<string, unknown>> {
  const reserve = worstCaseUsd(step, user);
  if (spend.usd + spend.reserved + reserve > MAX_USD) throw new Error(`stopping: build spend $${spend.usd.toFixed(4)} plus $${(spend.reserved + reserve).toFixed(4)} reserved for in-flight and next calls would pass --max-usd ${MAX_USD}`);
  spend.reserved += reserve;
  try {
    return await callOnce(step, user, issuer);
  } catch (e) {
    // Unless the provider refused it before inference (src/obs/model.ts) or its answer was already
    // priced, the call may have been billed: its estimate stays spent. A null rejection is unknown too.
    if (!refusedBeforeInference(e) && !(e as { answered?: boolean } | null)?.answered) spend.unknown += reserve;
    throw e;
  } finally {
    spend.reserved -= reserve;
  }
}
async function callOnce(step: keyof typeof PROMPTS, user: string, issuer: string): Promise<Record<string, unknown>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const msg = await client.messages.create({
        model: MODEL, max_tokens: MAX_TOKENS, system: PROMPTS[step],
        tools: [{ name: "emit", description: "Return the result.", input_schema: SCHEMAS[step] }], tool_choice: { type: "tool", name: "emit" },
        messages: [{ role: "user", content: user }],
      });
      const u = normalizeUsage(msg.usage);
      const usd = costUsd(MODEL, u);
      spend.usd += usd; spend.calls++; spend.input_tokens += u.input_tokens; spend.output_tokens += u.output_tokens;
      const out = msg.content.find((b) => b.type === "tool_use")?.input as Record<string, unknown> | undefined;
      if (rawDir) writeFileSync(join(rawDir, `${issuer}-${step}.json`), JSON.stringify({ stop_reason: msg.stop_reason, usage: u, cost_usd: usd, output: out }, null, 1));
      if (msg.stop_reason === "max_tokens") throw Object.assign(new Error(`${issuer} ${step}: output cut off at max_tokens`), { answered: true });
      if (!out) throw Object.assign(new Error(`${issuer} ${step}: no tool output`), { answered: true });
      return out;
    } catch (e) {
      // Retried only after the provider's own rate-limit or overloaded refusal, which is not billed.
      if (attempt >= 3 || !retryableRefusal(e)) throw e;
      await new Promise((r) => setTimeout(r, 2_000 * attempt));
    }
  }
}

// ---- the pipeline -------------------------------------------------------------------------

interface Pair { id: string; step: ReflectionStep; question: string; answer: string; sources: string[] }
const clausesText = (p: IssuerPolicy) => p.sections.map((s) => `[section ${s.section}] ${s.heading}\n${s.text}`).join("\n\n");
const pairsText = (ps: Pair[]) => ps.map((x) => `${x.id} [section${x.sources.length > 1 ? "s" : ""} ${x.sources.join(", ")}]\nQ: ${x.question}\nA: ${x.answer}`).join("\n\n");
/** The generator sometimes returns an array as a JSON-encoded string; accept both. */
const asList = (v: unknown): Record<string, unknown>[] => {
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return []; } }
  return (Array.isArray(v) ? v : []) as Record<string, unknown>[];
};
const secOf = (v: unknown) => String(v ?? "").replace(/^section\s+/i, "").trim();

interface Counts { direct: number; indirect: number; merged: number; verify: { keep: number; rewrite: number; discard: number; missing: number }; code_check_failed: Record<string, number>; entity: number; cross: number; kept: Record<string, number> }

async function buildPolicy(p: IssuerPolicy) {
  const issuer = world.issuer(p.issuer_id)!;
  const head = `Issuer: ${issuer.name} (${p.issuer_id}); document ${p.doc_id}, "${p.title}".`;
  const counts: Counts = { direct: 0, indirect: 0, merged: 0, verify: { keep: 0, rewrite: 0, discard: 0, missing: 0 }, code_check_failed: {}, entity: 0, cross: 0, kept: {} };
  const failures: { step: string; question: string; answer: string; sources: string[]; problems: string[] }[] = [];
  let n = 0;
  const pid = () => `P${++n}`;
  const known = new Set(p.sections.map((s) => s.section));

  // Step 1: direct and indirect extraction, in parallel (Alg. 1 line 6).
  const [dir, ind] = await Promise.all([call("direct", `${head}\n\n${clausesText(p)}`, p.issuer_id), call("indirect", `${head}\n\n${clausesText(p)}`, p.issuer_id)]);
  const raw: Pair[] = [
    ...asList(dir.pairs).map((x) => ({ id: pid(), step: "direct" as const, question: String(x.question ?? ""), answer: String(x.answer ?? ""), sources: [secOf(x.section)] })),
    ...asList(ind.pairs).map((x) => ({ id: pid(), step: "indirect" as const, question: String(x.question ?? ""), answer: String(x.answer ?? ""), sources: [secOf(x.section)] })),
  ];
  counts.direct = raw.filter((x) => x.step === "direct").length;
  counts.indirect = raw.filter((x) => x.step === "indirect").length;

  // Step 2: consolidation within a clause; Q_con = Q_raw plus the merged pairs (lines 7 to 9).
  const mrg = await call("merge", `${head}\n\n${clausesText(p)}\n\nPairs:\n\n${pairsText(raw)}`, p.issuer_id);
  const merged: Pair[] = asList(mrg.pairs).map((x) => ({ id: pid(), step: "merged" as const, question: String(x.question ?? ""), answer: String(x.answer ?? ""), sources: [secOf(x.section)] }));
  counts.merged = merged.length;
  const con = [...raw, ...merged];

  // Step 3: verification and rewriting (line 10), then the code check.
  const ver = await call("verify", `${head}\n\n${clausesText(p)}\n\nCandidate pairs:\n\n${pairsText(con)}`, p.issuer_id);
  const verdicts = new Map(asList(ver.verdicts).map((v) => [String(v.id), v]));
  const verified: Pair[] = [];
  const codeCheck = (x: Pair, step: string): boolean => {
    const c = checkReflection(p, issuer.name, x);
    if (!c.ok) {
      failures.push({ step, question: x.question, answer: x.answer, sources: x.sources, problems: c.problems });
      for (const pr of c.problems) { const k = pr.split(":")[0]; counts.code_check_failed[k] = (counts.code_check_failed[k] ?? 0) + 1; }
    }
    return c.ok;
  };
  for (const x of con) {
    const v = verdicts.get(x.id);
    if (!v) { counts.verify.missing++; continue; }
    const verdict = String(v.verdict);
    if (verdict === "discard") { counts.verify.discard++; continue; }
    const y = verdict === "rewrite" && v.question && v.answer ? { ...x, question: String(v.question), answer: String(v.answer) } : x;
    counts.verify[verdict === "rewrite" ? "rewrite" : "keep"]++;
    if (codeCheck(y, x.step)) verified.push(y);
  }

  // Step 4: entity surfacing over the verified pairs (line 13), code check.
  const ent = await call("entity", `${head}\n\n${clausesText(p)}\n\nVerified pairs:\n\n${pairsText(verified)}`, p.issuer_id);
  const entities: Pair[] = asList(ent.pairs).map((x) => ({ id: pid(), step: "entity" as const, question: String(x.question ?? ""), answer: String(x.answer ?? ""), sources: [...new Set(asList(x.sections).map(secOf))] }));
  counts.entity = entities.length;
  const entOk = entities.filter((x) => codeCheck(x, "entity"));

  // Step 5: cross-clause synthesis over Q_ver and Q_ent of the group (lines 16 to 18), code check.
  const crs = await call("cross", `${head}\n\n${clausesText(p)}\n\nVerified and entity pairs:\n\n${pairsText([...verified, ...entOk])}`, p.issuer_id);
  const cross: Pair[] = asList(crs.pairs).map((x) => ({ id: pid(), step: "cross" as const, question: String(x.question ?? ""), answer: String(x.answer ?? ""), sources: [...new Set(asList(x.sections).map(secOf))] }));
  counts.cross = cross.length;
  const crossOk = cross.filter((x) => x.sources.length >= 2 || (failures.push({ step: "cross", question: x.question, answer: x.answer, sources: x.sources, problems: ["cross: fewer than two clauses"] }), false)).filter((x) => codeCheck(x, "cross"));

  // Q_final = Q_ver + Q_ent + Q_cross, exact duplicate questions dropped.
  const seen = new Set<string>();
  const final = [...verified, ...entOk, ...crossOk].filter((x) => x.sources.every((s) => known.has(s))).filter((x) => { const k = x.question.toLowerCase().trim(); if (seen.has(k)) return false; seen.add(k); return true; });
  for (const x of final) counts.kept[x.step] = (counts.kept[x.step] ?? 0) + 1;
  const reflections: Reflection[] = final.map((x, i) => ({ reflection_id: `R-${p.issuer_id}-${String(i + 1).padStart(3, "0")}`, issuer_id: p.issuer_id, doc_id: p.doc_id, step: x.step, question: x.question.trim(), answer: x.answer.trim(), sources: x.sources }));
  return { reflections, counts, failures };
}

const started = Date.now();
let kept: number | null = null;
try {
const results: ({ issuer_id: string } & Awaited<ReturnType<typeof buildPolicy>>)[] = [];
for (const p of policies) {
  const r = await buildPolicy(p);
  console.log(`${p.issuer_id}: ${r.reflections.length} reflections kept (direct ${r.counts.direct}, indirect ${r.counts.indirect}, merged ${r.counts.merged}, entity ${r.counts.entity}, cross ${r.counts.cross}; code check failed ${r.failures.length}); spend so far $${spend.usd.toFixed(4)}`);
  results.push({ issuer_id: p.issuer_id, ...r });
}
const reflections = results.flatMap((r) => r.reflections);
const sum = (f: (c: Counts) => number) => results.reduce((a, r) => a + f(r.counts), 0);
const counts = {
  policies: policies.length,
  step1a_direct: sum((c) => c.direct), step1b_indirect: sum((c) => c.indirect), step2_merged: sum((c) => c.merged),
  step3_model: { keep: sum((c) => c.verify.keep), rewrite: sum((c) => c.verify.rewrite), discard: sum((c) => c.verify.discard), no_verdict: sum((c) => c.verify.missing) },
  step4_entity: sum((c) => c.entity), step5_cross: sum((c) => c.cross),
  code_check_failed: results.reduce((a, r) => a + r.failures.length, 0),
  code_check_failed_by_rule: results.reduce((a, r) => { for (const [k, v] of Object.entries(r.counts.code_check_failed)) a[k] = (a[k] ?? 0) + v; return a; }, {} as Record<string, number>),
  kept: reflections.length,
  kept_by_step: reflections.reduce((a, r) => { a[r.step] = (a[r.step] ?? 0) + 1; return a; }, {} as Record<string, number>),
  per_issuer: Object.fromEntries(results.map((r) => [r.issuer_id, r.reflections.length])),
  model_calls: spend.calls, input_tokens: spend.input_tokens, output_tokens: spend.output_tokens, wall_s: Math.round((Date.now() - started) / 1000),
};
const out: ReflectionFile = {
  schema: "clarity-policy-reflections/v1", version: REFLECTIONS_VERSION, data_version: world.manifest.data_version, generator_model: MODEL,
  built_at: new Date().toISOString(), prompt_sha256: promptSha, cost_usd: Math.round(spend.usd * 1e6) / 1e6, counts, reflections,
};
const failuresOut = results.flatMap((r) => r.failures.map((f) => ({ issuer_id: r.issuer_id, ...f })));
const failuresPath = join(dirname(reflectionsPath()), "code-check-failures.json");
if (only && !flags.merge) console.log("partial build (--issuers): not writing the reflection file");
else if (only) {
  // Replace the rebuilt issuers in the existing file. The first build's step counts stay as they were;
  // the rebuild's own counts are listed under counts.rebuilds, and the kept counts are recomputed.
  const prev = loadReflections();
  const prevFailures = JSON.parse(readFileSync(failuresPath, "utf8")) as { issuer_id: string }[];
  const all = [...prev.reflections.filter((r) => !only.has(r.issuer_id)), ...reflections].sort((a, b) => a.reflection_id.localeCompare(b.reflection_id));
  const tally = (key: (r: Reflection) => string) => all.reduce((a, r) => { a[key(r)] = (a[key(r)] ?? 0) + 1; return a; }, {} as Record<string, number>);
  const rebuilds = [...((prev.counts.rebuilds as unknown[]) ?? []), { issuers: [...only], built_at: out.built_at, reason: String(flags.reason ?? ""), cost_usd: out.cost_usd, counts }];
  const merged: ReflectionFile = { ...prev, cost_usd: Math.round((prev.cost_usd + out.cost_usd) * 1e6) / 1e6, reflections: all,
    counts: { ...prev.counts, kept: all.length, kept_by_step: tally((r) => r.step), per_issuer: tally((r) => r.issuer_id), rebuilds } };
  writeFileSync(reflectionsPath(), `${JSON.stringify(merged, null, 1)}\n`);
  writeFileSync(failuresPath, `${JSON.stringify([...prevFailures.filter((f) => !only.has(f.issuer_id)), ...failuresOut], null, 1)}\n`);
  console.log(`merged ${[...only].join(", ")}: ${all.length} reflections, build cost $${merged.cost_usd}`);
} else {
  mkdirSync(dirname(reflectionsPath()), { recursive: true });
  writeFileSync(reflectionsPath(), `${JSON.stringify(out, null, 1)}\n`);
  writeFileSync(failuresPath, `${JSON.stringify(failuresOut, null, 1)}\n`);
}
if (rawDir) writeFileSync(join(rawDir, `summary-${only ? "partial" : "full"}.json`), JSON.stringify({ ...out, failures: failuresOut }, null, 1));
kept = reflections.length;
} finally {
  await ledger.settle(reservation, spend.usd + spend.unknown);
  await ledger.close();
  console.log(`${kept === null ? "build stopped" : `${kept} reflections`}; ${spend.calls} calls; $${spend.usd.toFixed(4)}; ${Math.round((Date.now() - started) / 1000)} s`);
}
