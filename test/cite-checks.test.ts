/**
 * The realism citation runner's input and answer checks (scripts/realism/cite-checks.ts), used by
 * real-rules-eval.ts on both its default and its --structured path.
 */
import { describe, expect, it } from "vitest";
import { answerShapeProblems, runFlagProblem, searchInput, structuredProblems } from "../scripts/realism/cite-checks.js";

describe("searchInput", () => {
  it("runs a well-formed search of the question's issuer, with the default limit", () => {
    expect(searchInput("search_issuer_rules", { issuer_id: "policy:REAL-C06", query: "first refusal" }, "REAL-C06")).toEqual({ ok: true, query: "first refusal", limit: 3 });
    expect(searchInput("search_issuer_rules", { issuer_id: "REAL-C06", query: "q", limit: 5 }, "REAL-C06")).toEqual({ ok: true, query: "q", limit: 5 });
  });
  it("returns an error, not a crash, for the call that stopped draw 1: no issuer_id", () => {
    expect(searchInput("search_issuer_rules", { query: "assignment consent" }, "REAL-C01")).toEqual({ ok: false, error: "search_issuer_rules needs issuer_id and query, both text" });
    expect(searchInput("search_issuer_rules", undefined, "REAL-C01").ok).toBe(false);
    expect(searchInput("search_issuer_rules", { issuer_id: "REAL-C01" }, "REAL-C01").ok).toBe(false);
  });
  it("refuses another issuer and an unknown tool", () => {
    expect(searchInput("search_issuer_rules", { issuer_id: "REAL-C02", query: "q" }, "REAL-C01")).toEqual({ ok: false, error: "issuer REAL-C02 is out of scope for this question" });
    expect(searchInput("read_document", { issuer_id: "REAL-C01", query: "q" }, "REAL-C01").ok).toBe(false);
  });
});

describe("the structured path's answer checks", () => {
  const cite = (section: string, quote: string) => (section === "16/p8" && quote.length >= 20 ? [] : [`no section ${section}`]);
  const term = { kind: "period", text: "Pretzel Time may match within 60 days", period: "60 days", starts: "delivery of the offer", section: "16/p8", quote: "within sixty (60) days after delivery" };
  const good = { found: true, summary: "s", citations: [{ doc_id: "policy:REAL-C06", section: "16/p8", quote: "q" }], terms: [term] };
  it("accepts a well-formed answer whose fields cite faithfully", () => {
    expect(structuredProblems(good, cite)).toEqual({ shape: [], terms: [] });
  });
  it("names a field whose citation fails", () => {
    expect(structuredProblems({ ...good, terms: [term, { ...term, section: "99" }] }, cite).terms).toEqual(["term 2: no section 99"]);
  });
  it("refuses a malformed answer before reading its fields", () => {
    expect(structuredProblems({ ...good, found: "yes" }, cite).shape).toContain("found must be true or false");
    expect(structuredProblems({ ...good, terms: undefined }, cite).shape[0]).toContain("terms is missing");
    expect(structuredProblems({ ...good, terms: [{ kind: "period" }] }, cite).shape[0]).toContain("needs kind, text, section and quote");
    expect(structuredProblems({ found: false, summary: "none", citations: [] }, cite)).toEqual({ shape: [], terms: [] });
  });
  it("checks the answer's own shape", () => {
    expect(answerShapeProblems({ found: true, summary: "s", citations: "not json" })).toContain("citations must be an array of {doc_id, section, quote}");
    expect(answerShapeProblems({ found: true, summary: "s", citations: '[{"section":"1","quote":"q"}]' })).toEqual([]);
    expect(answerShapeProblems({ found: true, citations: [{ section: "1" }] })).toEqual(["every citation needs a section and a quote", "summary must be text"]);
  });
});

describe("runFlagProblem: a subset run never overwrites the committed full-run results", () => {
  it("refuses --cite --settled-positives without another results name", () => {
    expect(runFlagProblem({ cite: true, "settled-positives": true })).toMatch(/results-name/);
    expect(runFlagProblem({ cite: true, "settled-positives": true, "results-name": "real-rules-results.json" })).toMatch(/not overwritten/);
  });
  it("refuses --cite --half tune|test and --cite --only without another results name", () => {
    expect(runFlagProblem({ cite: true, half: "tune" })).toMatch(/not overwritten/);
    expect(runFlagProblem({ cite: true, half: "test" })).toMatch(/not overwritten/);
    expect(runFlagProblem({ cite: true, only: "REAL-C06" })).toMatch(/not overwritten/);
    expect(runFlagProblem({ cite: true, only: "REAL-C06", "results-name": "real-rules-results.json" })).toMatch(/not overwritten/);
    expect(runFlagProblem({ cite: true, only: "REAL-C06", "results-name": "./real-rules-results.json" })).toMatch(/--results-name must be/);
    expect(runFlagProblem({ cite: true, half: "tune", "results-name": "Real-Rules-Results.json" })).toMatch(/not overwritten/);
    expect(runFlagProblem({ cite: true, half: "tune", stage: true })).toMatch(/not overwritten/);
  });
  it("runs a --half or --only subset written elsewhere, and the full run as before", () => {
    expect(runFlagProblem({ cite: true, half: "tune", stage: "s1" })).toBeNull();
    expect(runFlagProblem({ cite: true, half: "test", tag: "check" })).toBeNull();
    expect(runFlagProblem({ cite: true, only: "REAL-C06", "results-name": "c06.json" })).toBeNull();
    expect(runFlagProblem({ cite: true, half: "all" })).toBeNull();
    expect(runFlagProblem({ half: "tune", only: "REAL-C06" })).toBeNull();
  });
  it("runs a settled-positives subset written elsewhere", () => {
    expect(runFlagProblem({ cite: true, "settled-positives": true, "results-name": "rubric/structured-d3.json", structured: true })).toBeNull();
    expect(runFlagProblem({ cite: true, "settled-positives": true, "results-name": "subset.json" })).toBeNull();
    expect(runFlagProblem({ cite: true, "settled-positives": true, tag: "check" })).toBeNull();
    expect(runFlagProblem({ "settled-positives": true })).toBeNull();
    expect(runFlagProblem({ cite: true })).toBeNull();
  });
  it("keeps the --structured rule", () => {
    expect(runFlagProblem({ structured: true, cite: true })).toMatch(/--structured needs/);
    expect(runFlagProblem({ structured: true, cite: true, "results-name": "rubric/x.json", tag: "t" })).toMatch(/--structured needs/);
  });
  it("refuses a results name that leaves eval/realism or its rubric folder", () => {
    for (const name of ["rubric/../real-rules-results.json", "../real-rules-results.json", "./real-rules-results.json", "/tmp/x.json", "rubric/sub/x.json", "rubric\\x.json", "x.txt", "rubric/..json"]) {
      expect(runFlagProblem({ cite: true, "settled-positives": true, "results-name": name }), name).toMatch(/--results-name must be/);
    }
    expect(runFlagProblem({ cite: true, "results-name": true })).toMatch(/--results-name must be/);
    expect(runFlagProblem({ cite: true, "settled-positives": true, "results-name": "rubric/structured-d3.json" })).toBeNull();
  });
});
