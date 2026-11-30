import { describe, expect, it } from "vitest";
import { buildDealMap } from "../src/worker/deal-map.js";
import { handle, type Env } from "../src/worker/index.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { bundledWorld } from "../src/world/bundled.js";
import { freshDb } from "./helpers.js";
import { DEMO_RUNS, buildSeedDb, seedSql } from "../scripts/lib/demo-seed.js";

const RUN = "run-20261129T020312-d5400a";
const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const demo = () => buildSeedDb({ runs: DEMO_RUNS.filter((run) => run.path.includes("d5400a")) });

describe("deal relationship map", () => {
  it("connects D-034's buyer through their email to the unanswered-question finding", async () => {
    const { db } = await demo();
    const map = await buildDealMap(db, RUN, "deal:D-034");
    const samuel = map!.nodes.find((node) => node.label === "Samuel Iverholt · buyer")!;
    const email = map!.nodes.find((node) => node.id === "msg:M-0243")!;
    const finding = map!.nodes.find((node) => node.label === "Unanswered question (medium)")!;
    expect(map!.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: "deal:D-034", to: samuel.id, label: "buyer" }),
      expect.objectContaining({ from: samuel.id, to: email.id, label: "sent" }),
      expect.objectContaining({ from: email.id, to: finding.id, label: "flags" }),
    ]));
  });

  it("keeps D-037's cited Joinder clause and its one-hop cross-reference", async () => {
    const { db } = await demo();
    const map = await buildDealMap(db, RUN, "deal:D-037");
    const joinder = map!.nodes.find((node) => node.label === "§7.1 Joinder")!;
    expect(map!.edges).toEqual(expect.arrayContaining([expect.objectContaining({ to: joinder.id, label: "cites" })]));
    expect(map!.nodes.some((node) => node.group === "Policy clauses" && node.id !== joinder.id)).toBe(true);
    expect(map!.edges.some((edge) => edge.from === joinder.id || edge.to === joinder.id && edge.label === "refers to")).toBe(true);
  });

  it("renders for a clear deal and a live-style selected run without putting raw IDs in visible text", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    for (const entity of ["deal:D-001", "deal:D-034"]) {
      const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=${entity}`), env, noFetch)).text();
      expect(page).toContain("Connections");
      expect(page).toContain("relationship map");
      expect(page).not.toContain(`>${entity.slice("deal:".length)}<`);
    }
  });

  it("renders a selected live-run deal from the same recorded sources", async () => {
    const seed = await buildSeedDb({ runs: [] });
    const db = freshDb();
    await db.exec(await seedSql(seed.db, seed.head));
    const env: Env = { DB: db, LIVE_RUNS: "on", DEMO_PASSCODE: "pass phrase", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "sk-test", GIT_SHA: "abc" };
    const deps = { fetch: (async () => Response.json({ success: true, action: "live-run" })) as typeof fetch, modelClient: () => new MockModelClient(bundledWorld()) };
    const live = await handle(new Request("http://x/live/run", { method: "POST", body: new URLSearchParams({ deal: "D-034", passcode: "pass phrase", "cf-turnstile-response": "t" }) }), env, deps);
    const run = live.headers.get("location")!.slice("/runs/".length);
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${run}&entity=deal:D-034`), env, deps)).text();
    expect(page).toContain("Relationship view");
    expect(page).toContain("Connections");
  });
});
