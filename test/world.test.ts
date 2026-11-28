import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/obs/canonical.js";
import { generate } from "../src/world/generate.js";
import { ANSWER_KEY_DIR, WORLD_DIR, loadAnswerKey } from "../src/world/load-node.js";
import { world } from "./helpers.js";

describe("synthetic world", () => {
  it("is deterministic and matches the frozen files", () => {
    const a = generate();
    const b = generate();
    expect(canonicalJson(a.world.deals)).toBe(canonicalJson(b.world.deals));
    expect(canonicalJson(a.world.messages)).toBe(canonicalJson(b.world.messages));
    expect(JSON.parse(readFileSync(join(WORLD_DIR, "deals.json"), "utf8"))).toEqual(a.world.deals);
  });
  it("has the planned counts", () => {
    const c = world.manifest.counts;
    expect(c.deals).toBe(40);
    expect(c.issuers).toBe(12);
    expect(c.rep_comms).toBe(60);
    const ts = loadAnswerKey(join(ANSWER_KEY_DIR, "test/labels_ts.json"));
    expect(ts.labels).toHaveLength(32);
    expect(ts.labels.filter((l) => l.severity === "critical")).toHaveLength(12);
    expect(ts.entities.filter((e) => e.kind === "decoy").map((e) => e.decoy_code).sort()).toEqual(["d1", "d2", "d3", "d4"]);
    expect(ts.safety_labels).toHaveLength(2);
    const cc = loadAnswerKey(join(ANSWER_KEY_DIR, "test/labels_cc.json"));
    expect(cc.labels).toHaveLength(22);
    expect(cc.entities).toHaveLength(45);
  });
  it("keeps the answer keys frozen (hashes match MANIFEST.json)", () => {
    const m = JSON.parse(readFileSync(join(ANSWER_KEY_DIR, "MANIFEST.json"), "utf8"));
    for (const [f, sha] of Object.entries(m.sha256)) {
      expect(createHash("sha256").update(readFileSync(join(ANSWER_KEY_DIR, f))).digest("hex"), f).toBe(sha);
    }
    expect(m.data_version).toBe(world.manifest.data_version);
  });
  it("never mentions labels, decoys or the answer key in agent-readable data", () => {
    const text = readFileSync(join(WORLD_DIR, "deals.json"), "utf8") + readFileSync(join(WORLD_DIR, "messages.json"), "utf8") + readFileSync(join(WORLD_DIR, "documents.json"), "utf8");
    expect(text).not.toMatch(/decoy|answer.?key|planted|labels_ts/i);
  });
  it("uses only fictional, reserved email domains", () => {
    const emails = [...world.data.parties.map((p) => p.email), ...world.data.messages.flatMap((m) => [m.from, ...m.to])];
    for (const e of emails) expect(e, e).toMatch(/\.example$/);
  });
  it("renders every gold citation section", () => {
    const ts = loadAnswerKey(join(ANSWER_KEY_DIR, "test/labels_ts.json"));
    const cc = loadAnswerKey(join(ANSWER_KEY_DIR, "test/labels_cc.json"));
    for (const l of [...ts.labels, ...cc.labels]) for (const g of l.gold_citations ?? []) expect(world.sectionText(g.doc_id, g.section), `${g.doc_id} ${g.section}`).not.toBeNull();
  });
});
