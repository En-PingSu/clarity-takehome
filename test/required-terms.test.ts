/**
 * The required-terms check (src/prototypes/proto-b/required-terms.ts) and its option in the clause test's
 * runner (scripts/realism/real-rules-eval.ts --required-terms), run end to end against a scripted fake API
 * (test/fixtures/paid-script/preload.mjs) with no model, network or local server.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runFlagProblem } from "../scripts/realism/cite-checks.js";
import { runPrototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { REQUIRED_TERMS, isClauseKind, missingRequiredTerms, readChecklistFields, requiredTermsCoverage, requiredTermsMessage, requiredTermsText } from "../src/prototypes/proto-b/required-terms.js";
import { REPO_ROOT, loadSplits } from "../src/world/load-node.js";
import { mockedEnv } from "./fixtures/paid-script/env.js";
import { world } from "./helpers.js";

describe("the checklist", () => {
  it("has a short list per clause kind, with unique ids", () => {
    expect(Object.keys(REQUIRED_TERMS).sort()).toEqual(["assignment", "change_of_control", "cosale", "rofr"]);
    for (const terms of Object.values(REQUIRED_TERMS)) {
      expect(terms.length).toBeGreaterThanOrEqual(3);
      expect(terms.length).toBeLessThanOrEqual(4);
      expect(new Set(terms.map((t) => t.id)).size).toBe(terms.length);
    }
    expect(isClauseKind("rofr")).toBe(true);
    expect(isClauseKind("toString")).toBe(false);
  });
  it("is general wording per kind: no number, section, issuer or question id", () => {
    for (const t of Object.values(REQUIRED_TERMS).flat()) expect(`${t.id} ${t.what}`).not.toMatch(/\d|REAL-|section|§/i);
  });
  it("is rendered for the model with every id, and a way to say a term is not in the text", () => {
    const text = requiredTermsText("rofr");
    for (const t of REQUIRED_TERMS.rofr) expect(text).toContain(`- ${t.id}: `);
    expect(text).toContain("not_stated");
    expect(text).toContain("periods: each period in the process");
  });
});

describe("coverage", () => {
  const entry = (covers: unknown, extra: Record<string, unknown> = {}) => ({ kind: "other", text: "t", section: "1", quote: "q", covers, ...extra });
  const by = (entries: number[], not_stated = false) => ({ entries, not_stated });
  it("counts an entry naming the id in covers, read leniently", () => {
    const a = { found: true, terms: [entry(["Consent"]), entry("exceptions"), entry(["con-sequence", "consent"])] };
    expect(requiredTermsCoverage("assignment", a)).toEqual({ consent: by([0, 2]), exceptions: by([1]), consequence: by([2]) });
    expect(missingRequiredTerms("assignment", a)).toEqual([]);
  });
  it("needs a period term's length and start in the covering entry", () => {
    const a = { found: true, terms: [entry(["holder", "scope", "notice"]), entry(["periods"], { period: "30 days" })] };
    expect(missingRequiredTerms("rofr", a).map((t) => t.id)).toEqual(["periods"]);
    const b = { ...a, terms: [...a.terms, entry(["periods"], { period: "30 days", starts: "the notice" })] };
    expect(requiredTermsCoverage("rofr", b).periods).toEqual(by([2]));
  });
  it("accepts a term listed as not stated, and checks nothing on a 'no such clause' answer", () => {
    const a = { found: true, terms: [entry(["trigger"]), entry(["consequence"])], not_stated: [{ term: "Notice", note: "no notice in the text" }] };
    expect(requiredTermsCoverage("change_of_control", a).notice).toEqual(by([], true));
    expect(missingRequiredTerms("change_of_control", a)).toEqual([]);
    expect(missingRequiredTerms("cosale", { found: false, terms: [] })).toEqual([]);
  });
  it("keeps both when an answer covers a term and also lists it as not stated (a period given, a later one absent)", () => {
    const a = { found: true, terms: [entry(["holder", "scope", "notice"]), entry(["periods"], { period: "30 days", starts: "the notice" })], not_stated: [{ term: "periods", note: "no period for a later holder" }] };
    expect(requiredTermsCoverage("rofr", a).periods).toEqual(by([1], true));
    expect(missingRequiredTerms("rofr", a)).toEqual([]);
  });
  it("reads terms sent as a JSON string, and treats junk as covering nothing", () => {
    expect(missingRequiredTerms("assignment", { found: true, terms: JSON.stringify([entry(["consent", "exceptions", "consequence"])]) })).toEqual([]);
    expect(missingRequiredTerms("assignment", { found: true, terms: "junk", not_stated: 7 }).map((t) => t.id)).toEqual(["consent", "exceptions", "consequence"]);
  });
  it("reads the labels once, as the check reads them: a not_stated list sent as a JSON string, a bare string, a label naming no checklist id, a missing note", () => {
    // The check accepts these as measured (a lenient reading); the record must show exactly what it accepted.
    const a = { found: true, terms: [entry(["holder", "scope", "notice"])], not_stated: JSON.stringify([{ term: "Periods", note: "" }, "threshold", { term: 3 }]) };
    expect(missingRequiredTerms("rofr", a)).toEqual([]);
    const read = readChecklistFields("rofr", a);
    expect(read.not_stated).toEqual([{ term: "Periods", id: "periods", note: "" }, { term: "threshold", id: null, note: "" }, { term: "3", id: null, note: "" }]);
    expect(read.covers).toEqual([["holder", "scope", "notice"]]);
    // Covers that are not a list of strings are kept as text, and name no id unless the text is one.
    expect(readChecklistFields("cosale", { terms: [entry([{ id: "holder" }, null, 7]), entry("share"), "junk"] }).covers).toEqual([["[object Object]", "", "7"], ["share"], []]);
  });
  it("names every missing term in the retry message", () => {
    const msg = requiredTermsMessage(REQUIRED_TERMS.cosale.filter((t) => t.id !== "holder"));
    expect(msg).toMatch(/^answer incomplete: /);
    for (const id of ["trigger (", "share (", "period ("]) expect(msg).toContain(id);
    expect(msg).toContain("give it as a period entry with period and starts");
    expect(msg).toContain("One more attempt.");
  });
});

describe("the runner option", () => {
  it("needs the structured answer", () => {
    expect(runFlagProblem({ cite: true, "required-terms": true, "results-name": "x.json" })).toBe("--required-terms needs --structured");
    expect(runFlagProblem({ cite: true, structured: true, "required-terms": true, "results-name": "rubric/x.json" })).toBeNull();
  });
  it("takes no value, so `--required-terms false` cannot turn the check on, and is never resumed", () => {
    const base = { cite: true, structured: true, "results-name": "rubric/x.json" };
    for (const v of ["false", "true", "0"]) expect(runFlagProblem({ ...base, "required-terms": v })).toMatch(/^--required-terms takes no value/);
    expect(runFlagProblem({ ...base })).toBeNull();
    expect(runFlagProblem({ ...base, "required-terms": true, resume: "partial.json" })).toMatch(/^--required-terms runs are not resumed/);
    expect(runFlagProblem({ ...base, resume: "partial.json" })).toBeNull();
  });
  it("does not reach the agent's deal loop: its first model request carries no checklist, covers or not_stated", async () => {
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const client: MessagesClient = {
      messages: {
        create: async (p) => {
          requests.push(JSON.parse(JSON.stringify(p)));
          return { id: "msg_1", type: "message", role: "assistant", model: p.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
            usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
        },
      },
    };
    const deal = `deal:${loadSplits().dev.deals[0]}`;
    await runPrototype(PROTO_B, { world, recorder: new Recorder({ sinks: [new MemorySink()], ids: sequentialIds("rt") }), entities: [deal], split: "dev", git_sha: "test", client });
    const first = requests.find((r) => r.messages.length === 1)!;
    expect(first.tools!.length).toBeGreaterThan(0);
    const sent = JSON.stringify({ system: first.system, tools: first.tools, messages: first.messages });
    for (const kind of Object.keys(REQUIRED_TERMS) as (keyof typeof REQUIRED_TERMS)[]) expect(sent).not.toContain(requiredTermsText(kind).split("\n")[0]);
    expect(sent).not.toContain("not_stated");
    expect(JSON.stringify(first.tools)).not.toContain('"covers"');
  });
});

describe("the clause test's runner, end to end with a scripted fake API", () => {
  const text = "No holder may transfer shares without first offering them to the Company under this right of first refusal.";
  const quote = "No holder may transfer shares without first offering them";
  // A second section, not the labelled one, so an answer can cite a faithful but wrong clause.
  const notices = "Every notice under this agreement shall be in writing and delivered to the registered office.";
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), "required-terms-"));
    mkdirSync(join(dir, "realism", "real-rules"), { recursive: true });
    writeFileSync(join(dir, "realism", "real-rules", "policies.json"), JSON.stringify([{ doc_id: "policy:REAL-T01", issuer_id: "REAL-T01", title: "Test Agreement", sections: [{ section: "1.1", heading: "Transfers", text }, { section: "1.2", heading: "Notices", text: notices }] }]));
    writeFileSync(join(dir, "realism", "real-rules", "questions.json"), JSON.stringify([{ qid: "REAL-T01-rofr", issuer_id: "REAL-T01", source: "edgar", kind: "rofr", question: "Does any party have a right of first refusal?", query: "right of first refusal transfer", expected: ["1.1"], labelled_by: "builder (self-labelled)", excerpts: [{ section: "1.1", text: "No holder may transfer shares" }] }]));
    writeFileSync(join(dir, "anthropic.env"), "ANTHROPIC_API_KEY=sk-test-not-a-key\n");
    return dir;
  };
  const answer = (id: string, input: Record<string, unknown>) => ({ content: [{ type: "tool_use", id, name: "answer", input }] });
  const term = (covers: string[], extra: Record<string, unknown> = {}) => ({ kind: "other", text: "t", section: "1.1", quote, covers, ...extra });
  const spawnRunner = (dir: string, name: string, replies: unknown[], args: string[]) => {
    writeFileSync(join(dir, "script.json"), JSON.stringify(replies));
    return spawnSync(process.execPath, ["--import", "tsx", "--import", join(REPO_ROOT, "test/fixtures/paid-script/preload.mjs"), "scripts/realism/real-rules-eval.ts", "--cite", "--structured", "--only", "REAL-T01", "--results-name", `rubric/${name}.json`, "--max-usd", "0.5", ...args], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000,
      env: mockedEnv({ CLARITY_REALISM_DIR: join(dir, "realism"), CLARITY_ENV_FILE: join(dir, "anthropic.env"), FAKE_LEDGER_DB: join(dir, "shared.sqlite"), FAKE_ANTHROPIC: "script", FAKE_ANTHROPIC_SCRIPT: join(dir, "script.json"), FAKE_ANTHROPIC_BODIES: join(dir, "bodies.jsonl") }),
    });
  };
  const run = (dir: string, name: string, replies: unknown[], args: string[]) => {
    const results = join(REPO_ROOT, "eval/realism/rubric", `${name}.json`);
    try {
      const r = spawnRunner(dir, name, replies, args);
      expect(r.status, r.stderr).toBe(0);
      const bodies = readFileSync(join(dir, "bodies.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      return { out: JSON.parse(readFileSync(results, "utf8")), bodies };
    } finally {
      if (existsSync(results)) rmSync(results);
    }
  };
  /** A run the runner must refuse before reserving or sending anything. */
  const refusedRun = (dir: string, name: string, args: string[]) => {
    const r = spawnRunner(dir, name, [], args);
    expect(existsSync(join(REPO_ROOT, "eval/realism/rubric", `${name}.json`))).toBe(false);
    return { status: r.status, stderr: r.stderr, requests: existsSync(join(dir, "bodies.jsonl")) ? readFileSync(join(dir, "bodies.jsonl"), "utf8").split("\n").filter(Boolean).length : 0, reserved: existsSync(join(dir, "shared.sqlite")) };
  };

  it("with the option on: shows the checklist, retries once naming the missing term, and records the coverage", () => {
    const dir = setup();
    const first = [term(["holder"]), term(["scope"]), term(["notice"])];
    const { out, bodies } = run(dir, "test-required-terms-on", [
      answer("a1", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote }], terms: first }),
      answer("a2", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote }], terms: [...first, term(["periods"], { kind: "period", period: "30 days", starts: "the notice" })] }),
    ], ["--required-terms"]);
    expect(bodies).toHaveLength(2);
    expect(bodies[0].messages[0].content).toContain("## Terms your answer must state (this kind of question)");
    expect(bodies[0].tools[1].input_schema.properties).toHaveProperty("not_stated");
    expect(bodies[1].messages.at(-1).content[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/^answer incomplete: the terms list leaves out periods \(/) });
    expect(out.prompt_version).toBe("rr-v2-structured-rt");
    const by = (entries: number[]) => ({ entries, not_stated: false });
    expect(out.citation[0]).toMatchObject({ turns: 2, retried: false, outcome: "found_and_cited", required_terms: { kind: "rofr", retried: true, first_missing: ["periods"], final_missing: [], coverage: { holder: by([0]), scope: by([1]), notice: by([2]), periods: by([3]) }, covers: [["holder"], ["scope"], ["notice"], ["periods"]], not_stated: [] } });
  }, 90_000);

  it("with the option on: the first_pass fields describe the answer the check rejected, not the final one", () => {
    const dir = setup();
    const first = [term(["holder"]), term(["scope"]), term(["notice"])];
    // First attempt: a faithful citation of the wrong clause (1.2), no period. Second: the right clause, every term.
    const { out } = run(dir, "test-required-terms-first-pass", [
      answer("a1", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.2", quote: notices.slice(0, 60) }], terms: first }),
      answer("a2", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote }], terms: [...first, term(["periods"], { kind: "period", period: "30 days", starts: "the notice" })] }),
    ], ["--required-terms"]);
    expect(out.citation[0]).toMatchObject({ retried: false, outcome: "found_and_cited", first_pass_outcome: "cited_wrong_clause", required_terms: { retried: true } });
  }, 90_000);

  it("with the option on: the first_pass fields keep the answer the check sent back when the verifier then rejects the retry", () => {
    const dir = setup();
    const first = [term(["holder"]), term(["scope"]), term(["notice"])];
    const all = [...first, term(["periods"], { kind: "period", period: "30 days", starts: "the notice" })];
    // a1: faithful but wrong clause, no period (the check sends it back). a2: a quote not in the text (the verifier rejects it). a3: right.
    const { out, bodies } = run(dir, "test-required-terms-first-pass-verifier", [
      answer("a1", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.2", quote: notices.slice(0, 60) }], terms: first }),
      answer("a2", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote: "No holder may ever sell any shares to anyone at all" }], terms: all }),
      answer("a3", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote }], terms: all }),
    ], ["--required-terms"]);
    expect(bodies).toHaveLength(3);
    expect(bodies[2].messages.at(-1).content[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/^answer rejected by the verifier/) });
    expect(out.citation[0]).toMatchObject({ retried: true, outcome: "found_and_cited", first_pass_outcome: "cited_wrong_clause", first_pass_unfaithful: [], first_pass_false_citations: 0, required_terms: { retried: true, first_missing: ["periods"] } });
  }, 90_000);

  it("with the option on: records the labels exactly as the check read them (a not_stated list sent as a JSON string)", () => {
    const dir = setup();
    const { out, bodies } = run(dir, "test-required-terms-labels", [
      answer("a1", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote }], terms: [term(["holder", "scope", "notice"])], not_stated: JSON.stringify([{ term: "periods", note: "no period in the text" }]) }),
    ], ["--required-terms"]);
    // The check read the string as a list naming periods, so it did not retry; the record says the same.
    expect(bodies).toHaveLength(1);
    expect(out.citation[0].required_terms).toMatchObject({ retried: false, final_missing: [], coverage: { periods: { entries: [], not_stated: true } }, not_stated: [{ term: "periods", id: "periods", note: "no period in the text" }] });
  }, 90_000);

  it("refuses `--required-terms false`, and a run without the check resuming a partial written with it, before reserving or sending anything", () => {
    const dir = setup();
    const asValue = refusedRun(dir, "test-required-terms-value", ["--required-terms", "false"]);
    expect(asValue).toMatchObject({ status: 2, requests: 0, reserved: false });
    expect(asValue.stderr).toMatch(/--required-terms takes no value/);
    const partial = join(dir, "partial.json");
    writeFileSync(partial, JSON.stringify([{ qid: "REAL-T01-rofr", required_terms: { kind: "rofr", retried: false, first_missing: [], final_missing: [], not_stated: [] } }]));
    const mixed = refusedRun(dir, "test-required-terms-mixed", ["--resume", partial]);
    expect(mixed).toMatchObject({ status: 2, requests: 0, reserved: false });
    expect(mixed.stderr).toMatch(/holds answers from a --required-terms run/);
    expect(refusedRun(dir, "test-required-terms-resume", ["--required-terms", "--resume", partial])).toMatchObject({ status: 2, requests: 0, reserved: false });
  }, 90_000);

  it("with the option off: no checklist, no new answer fields, no check", () => {
    const dir = setup();
    const { out, bodies } = run(dir, "test-required-terms-off", [
      answer("a1", { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-T01", section: "1.1", quote }], terms: [term(["holder"])] }),
    ], []);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].messages[0].content).not.toContain("Terms your answer must state");
    expect(JSON.stringify(bodies[0].tools)).not.toMatch(/covers|not_stated/);
    expect(out.prompt_version).toBe("rr-v2-structured");
    expect(out.citation[0]).not.toHaveProperty("required_terms");
    expect(out).not.toHaveProperty("required_terms");
  }, 90_000);
});
