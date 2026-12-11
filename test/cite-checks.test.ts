/**
 * The realism citation runner's input and answer checks (scripts/realism/cite-checks.ts), used by
 * real-rules-eval.ts on both its default and its --structured path.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answerShapeProblems, searchInput, structuredProblems } from "../scripts/realism/cite-checks.js";
import { REPO_ROOT } from "../src/world/load-node.js";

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
  it("is what the runner uses for every non-answer tool call", () => {
    const src = readFileSync(join(REPO_ROOT, "scripts/realism/real-rules-eval.ts"), "utf8");
    expect(src).toContain("const call = searchInput(b.name, b.input, q.issuer_id);");
    expect(src).not.toMatch(/a\.issuer_id\.replace/);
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
