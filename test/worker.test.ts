import { describe, expect, it } from "vitest";
import { handle } from "../src/worker/index.js";
import { D1Sink } from "../src/obs/recorder.js";
import { BASELINE } from "../src/baseline/rules.js";
import { freshDb, runToBundle, world } from "./helpers.js";

describe("worker pages", () => {
  it("returns a real 404 page for an unknown saved run or queue run", async () => {
    const db = freshDb();
    const env = { DB: db };
    for (const path of ["/runs/no-such-run", "/replay/no-such-run", "/b/queue?run=no-such-run", "/b/queue/deal?run=no-such-run&entity=deal:D-001"]) {
      const response = await handle(new Request(`http://x${path}`), env);
      expect(response.status, path).toBe(404);
      expect(await response.text()).toContain("No such run");
    }
  });

  it("serve monitor, runs, trace, approvals, replay and scorecard over the shared tables", async () => {
    const db = freshDb();
    const b = await runToBundle(BASELINE, world.deals().map((d) => `deal:${d.deal_id}`), [new D1Sink(db)]);
    const env = { DB: db };
    for (const p of ["/", "/monitor", "/runs", "/approvals", "/replay", "/scorecard", `/runs/${b.run.run_id}`, `/replay/${b.run.run_id}`]) {
      const r = await handle(new Request(`http://x${p}`), env);
      expect(r.status, p).toBe(200);
    }
    const snap = await (await handle(new Request("http://x/api/monitor"), env)).json() as { s1_violations: number; s2_violations: number; audit: { ok: boolean }; pending_approvals: number; entities_not_reviewed_24h: string[] };
    expect(snap.s1_violations).toBe(0);
    expect(snap.s2_violations).toBe(0);
    expect(snap.audit.ok).toBe(true);
    expect(snap.pending_approvals).toBeGreaterThan(0);
    expect(snap.entities_not_reviewed_24h).toHaveLength(60); // the 60 rep messages were not reviewed by this run
    const { results } = await db.prepare("SELECT draft_id FROM drafts LIMIT 1").all<{ draft_id: string }>();
    const form = new URLSearchParams({ decision: "approve", reviewer: "Tester" });
    const r = await handle(new Request(`http://x/approvals/${results[0].draft_id}`, { method: "POST", body: form }), env);
    expect(await r.text()).toMatch(/approve recorded/);
  });
});
