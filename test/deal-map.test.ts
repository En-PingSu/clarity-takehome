import { describe, expect, it } from "vitest";
import { buildDealMap, dealMapPage } from "../src/worker/deal-map.js";
import { handle, type Env } from "../src/worker/index.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { bundledWorld } from "../src/world/bundled.js";
import { freshDb, allowLimiter } from "./helpers.js";
import { DEMO_RUNS, buildSeedDb, seedSql } from "../scripts/lib/demo-seed.js";

const RUN = "run-20261129T020312-d5400a";
const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const demo = () => buildSeedDb({ runs: DEMO_RUNS.filter((run) => run.path.includes("d5400a")) });

describe("deal relationship map", () => {
  it("opens on the cited D-037 example and explains how to read it", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request("http://x/b/deal-map"), env, noFetch)).text();
    expect(page).toContain("D-037 · Lumaquill Software, Inc.");
    expect(page).toContain("traced from the evidence it quotes to the policy clause it cites");
    expect(page).toContain(">evidence for<");
    const full = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037&view=all`), env, noFetch)).text();
    expect(full).toContain("Red lines trace each finding from its source to the policy clause it cites");
  });

  it("lists every deal in the selected run and provides server-rendered map navigation", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-034`), env, noFetch)).text();
    const entities = (await db.prepare("SELECT entity FROM entity_runs WHERE run_id = ? AND entity LIKE 'deal:%' ORDER BY entity").bind(RUN).all<{ entity: string }>()).results;
    expect(page).toContain('<form method="get" action="/b/deal-map"');
    for (const { entity } of entities) expect(page).toContain(`value="${entity}"`);
    expect(page).toContain('value="deal:D-034" selected');
    expect(page).toContain(`href="/b/queue?run=${RUN}&amp;entity=deal%3AD-034"`);
    expect(page).toContain("Back to this deal in the queue");
    expect(page).not.toContain("Back to approval queue");
    // Demo run d5400a: D-034, D-001 and D-037 are critical with a pending draft; by recorded deadline
    // (deals.json: Dec 1, Dec 2, Dec 10) D-034 leads the list. The last deal is the clear D-029, whose ROFR clock is held on a signed waiver (DOC-0184), so it has no date to sort by.
    const options = [...page.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map((m) => ({ entity: m[1], label: m[2] }));
    expect(options.slice(0, 3).map((o) => o.entity)).toEqual(["deal:D-034", "deal:D-001", "deal:D-037"]);
    expect(options[0].label).toBe("D-034 Quorbit Space Systems, Inc. · critical · ROFR deadline near");
    expect(options.at(-1)!.entity).toBe("deal:D-029");
    expect(options.at(-1)!.label).toMatch(/^D-029 [^·]+ · clear$/);
    expect(page).toMatch(new RegExp(`href="/b/deal-map\\?run=${RUN}&amp;entity=deal%3AD-029"[^>]*><i class="map-picker-back" aria-hidden="true">←</i><span>Previous</span>`));
    expect(page).toMatch(new RegExp(`href="/b/deal-map\\?run=${RUN}&amp;entity=deal%3AD-001"[^>]*><span>Next</span>`));
  });

  it("orders the picker by the reviewer's own draft decisions, as the approval queue does", async () => {
    const { db } = await demo();
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-034'").bind(RUN).first<{ draft_id: string }>())!;
    await db.prepare("INSERT INTO approvals (approval_id, draft_id, draft_hash, decision, reviewer, sent_hash, reason_code, decided_at, owner_email) VALUES ('a-1', ?, 'h', 'approve', 'Reviewer One', 'h', 'not_needed', 't', 'reviewer@example.com')").bind(draft.draft_id).run();
    const options = (page: string) => [...page.matchAll(/<option value="([^"]+)"[^>]*>/g)].map((m) => m[1]);
    // Once D-034's only draft is approved it has no pending draft, so it falls behind the critical deals that still wait: D-001 and D-037.
    expect(options((await dealMapPage(db, { run: RUN, entity: "deal:D-034", email: "reviewer@example.com" }))!).slice(0, 3)).toEqual(["deal:D-001", "deal:D-037", "deal:D-034"]);
    expect(options((await dealMapPage(db, { run: RUN, entity: "deal:D-034" }))!).slice(0, 3)).toEqual(["deal:D-034", "deal:D-001", "deal:D-037"]);
  });

  it("falls back to the default D-037 map when the entity parameter is empty", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=`), env, noFetch)).text();
    expect(page).not.toContain("Deal not found");
    expect(page).toContain('value="deal:D-037" selected');
  });

  it("answers an unknown deal with the site's 404 page, on the deal map and in the queue", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    for (const path of [`/b/deal-map?run=${RUN}&entity=deal:D-999`, "/b/deal-map?entity=deal:D-999", `/b/queue?run=${RUN}&entity=deal:D-999`, "/b/queue?entity=deal:D-999", "/b/queue?entity=deal:D-999&tour=2"]) {
      const response = await handle(new Request(`http://x${path}`), env, noFetch);
      const page = await response.text();
      expect(response.status, path).toBe(404);
      expect(page, path).toContain("No such deal");
      expect(page, path).not.toContain('aria-label="Choose a deal"');
      expect(page, path).not.toContain("deal:D-034");
    }
    expect(await dealMapPage(db, { run: RUN, entity: "deal:D-999" })).toBeNull();
  });

  it("still opens a deal the run reviewed, and falls back for a known deal the run did not review", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const known = await handle(new Request(`http://x/b/queue?run=${RUN}&entity=deal:D-013`), env, noFetch);
    expect(known.status).toBe(200);
    expect(await known.text()).toMatch(/href="[^"]*entity=deal%3AD-013" aria-current="true"/);
    // The run switcher keeps the selected deal; a run without it shows its own first deal rather than a 404.
    const reviewed = new Set((await db.prepare("SELECT entity FROM entity_runs WHERE run_id = ? AND entity LIKE 'deal:%'").bind(RUN).all<{ entity: string }>()).results.map((r) => r.entity));
    const unreviewed = bundledWorld().deals().map((d) => `deal:${d.deal_id}`).find((entity) => !reviewed.has(entity))!;
    const fallback = await handle(new Request(`http://x/b/queue?run=${RUN}&entity=${unreviewed}`), env, noFetch);
    expect(fallback.status).toBe(200);
  });

  it("connects D-034's buyer through their email to the unanswered-question finding", async () => {
    const { db } = await demo();
    const map = await buildDealMap(db, RUN, "deal:D-034");
    const samuel = map!.nodes.find((node) => node.label === "Samuel Iverholt · buyer")!;
    const email = map!.nodes.find((node) => node.id === "msg:M-0243")!;
    const finding = map!.nodes.find((node) => node.label === "Unanswered question (medium)")!;
    expect(map!.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: "deal:D-034", to: samuel.id, label: "buyer" }),
      expect.objectContaining({ from: samuel.id, to: email.id, label: "sent" }),
      expect.objectContaining({ from: email.id, to: finding.id, label: "evidence for" }),
    ]));
  });

  it("draws D-037's one-hop definition link from the defining clause to the cited clause", async () => {
    const { db } = await demo();
    const map = await buildDealMap(db, RUN, "deal:D-037");
    // ISS-04 §3.2 defines "Company ROFR Period", which the cited §3.3 uses.
    expect(map!.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ to: "clause:policy:ISS-04:3.3", label: "cites" }),
      expect.objectContaining({ from: "clause:policy:ISS-04:3.2", to: "clause:policy:ISS-04:3.3", label: "defines" }),
    ]));
    expect(map!.edges).not.toEqual(expect.arrayContaining([expect.objectContaining({ from: "clause:policy:ISS-04:3.3", to: "clause:policy:ISS-04:3.2" })]));
  });

  it("keeps a flagged email that sits beyond the per-group limit", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-036&view=all`), env, noFetch)).text();
    expect(page).toContain('data-node="msg:M-0257"');
    expect(page).toMatch(/data-edge="msg:M-0257 finding:[^"]+"/);
    const email = bundledWorld().message("msg:M-0257")!;
    const source = /<details class="map-source" id="source-msg-M-0257">([\s\S]*?)<\/details>/.exec(page)?.[1] ?? "";
    expect(source).toContain(email.subject.slice(0, 30).replace(/&/g, "&amp;"));
    expect(page).toMatch(/data-node="msg:M-0257" href="[^"]*#source-msg-M-0257"/);
  });

  it("lists every recorded document and checklist item of D-037, including those folded into the map's overflow node", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037&view=all`), env, noFetch)).text();
    const world = bundledWorld();
    const records = [...world.documentsOf("D-037").map((doc) => doc.title), ...world.checklist("D-037").map((item) => item.doc_type.replace(/_/g, " "))];
    expect(page).toContain('data-node="more:Documents and checklist"');
    const listed = page.slice(page.indexOf('id="connections"')).toLowerCase();
    for (const record of records) expect(listed).toContain(record.toLowerCase().slice(0, 20));
  });

  it("lists D-037's finding paths and clause rows first, about 10 other connections, and every other connection inside a collapsed Show all", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037`), env, noFetch)).text();
    const map = (await buildDealMap(db, RUN, "deal:D-037"))!;
    const section = page.slice(page.indexOf('id="connections"'), page.indexOf("</section>", page.indexOf('id="connections"')));
    const [shown, rest = ""] = section.split(/<details class="map-more-connections">/);
    const relationships = (html: string) => [...html.matchAll(/<tr[^>]*><td>[\s\S]*?<\/td><td>([^<]+)<\/td>/g)].map((m) => m[1]);
    const first = relationships(shown), hidden = relationships(rest);
    expect(first.length + hidden.length).toBe(map.edges.length);
    expect(hidden.length).toBeGreaterThan(0);
    expect(rest).toContain(`Show all ${map.edges.length} connections`);
    expect(page).not.toMatch(/<details class="map-more-connections"[^>]*\sopen/);
    const priority = (label: string) => ["flags", "evidence for", "cites", "defines", "refers to", "amends", "contains", "continues in"].includes(label);
    for (const label of hidden) expect(priority(label)).toBe(false);
    const leading = first.findIndex((label) => !priority(label));
    expect(first.slice(leading).every((label) => !priority(label))).toBe(true);
    expect(first.length - leading).toBe(10);
  });

  it("uses distinct visible labels and keeps the complete source material collapsed until selected", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037&view=all`), env, noFetch)).text();
    const labels = [...page.matchAll(/<a class="map-node[^>]*>[\s\S]*?<text[^>]*>([\s\S]*?)<\/text><\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
    expect(labels.length).toBeGreaterThan(10);
    expect(new Set(labels).size).toBe(labels.length);
    expect(page).toMatch(/<details class="panel map-sources" id="sources"><summary><b>Sources \(\d+\)<\/b>/);
    expect(page).not.toMatch(/<details class="panel map-sources"[^>]*\sopen/);
    expect(page).toMatch(/<details class="map-source" id="source-doc-DOC-0235"><summary><b>Form W-9 · Augustin \(seller\)<\/b>/);
    expect(page).toMatch(/<details class="map-source" id="source-doc-DOC-0237"><summary><b>Form W-9 · Nadia \(buyer\)<\/b>/);
    expect(page).toMatch(/<td><a href="\/b\/deal-map[^\"]*#source-doc-DOC-0235">Form W-9 · Augustin \(seller\)<\/a><\/td>/);
  });

  it("qualifies D-037's records by their recorded party role, or by date when no party is recorded", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037`), env, noFetch)).text();
    // documents.json: DOC-0230 belongs to P-004 (issuer_counsel); DOC-0229 has no party and is dated 2026-10-29.
    expect(page).toMatch(/<details class="map-source" id="source-doc-DOC-0230"><summary><b>[^<]*\(issuer counsel\)<\/b>/);
    expect(page).toMatch(/<details class="map-source" id="source-doc-DOC-0229"><summary><b>Share Transfer Notice \(Lumaquill\) · Oct 29<\/b>/);
    expect(page).not.toMatch(/· party\b/);
    expect(page).toMatch(/<b>KYC Verification · Nadia \(buyer\) · [^<]*<\/b>/);
  });

  it("labels finding and clause-row edges at rest and leaves grey edges unlabelled until hover or focus", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037&view=all`), env, noFetch)).text();
    const edges = [...page.matchAll(/<g class="([^"]+)" data-edge="[^"]+"><title>([^<]+)<\/title>/g)].map((m) => ({ classes: m[1].split(" "), label: m[2] }));
    const byLabel = (label: string) => edges.filter((e) => e.label === label);
    for (const label of ["flags", "cites", "defines"]) {
      expect(byLabel(label).length).toBeGreaterThan(0);
      for (const e of byLabel(label)) expect(e.classes).toContain("labelled");
    }
    for (const label of ["has", "thread", "sent", "recorded", "buyer", "seller", "issuer"]) {
      expect(byLabel(label).length).toBeGreaterThan(0);
      for (const e of byLabel(label)) expect(e.classes).not.toContain("labelled");
    }
    expect(page).toContain(".deal-map-svg .map-edge text{display:none;");
    expect(page).toContain(".deal-map-svg .map-edge.labelled text,.deal-map-svg .map-edge.active text{display:block;");
  });

  it("opens the curated demo run by default even when a later B run exists, with the More menu closed", async () => {
    const { db } = await demo();
    await db.exec(`CREATE TEMP TABLE later AS SELECT * FROM runs WHERE run_id = '${RUN}'; UPDATE later SET run_id = 'run-later', system = 'B', started_at = '2099-01-01T00:00:00Z'; INSERT INTO runs SELECT * FROM later;`);
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request("http://x/b/deal-map"), env, noFetch)).text();
    expect(page).toContain(`run=${RUN}`);
    expect(page).not.toContain("run=run-later");
    expect(page).toMatch(/<details class="nav-more">/);
    expect(page).not.toMatch(/<details class="nav-more"[^>]*\sopen/);
  });

  it("lists each relationship once", async () => {
    const { db } = await demo();
    for (const entity of ["deal:D-033", "deal:D-034", "deal:D-037", "deal:D-038", "deal:D-040"]) {
      const keys = (await buildDealMap(db, RUN, entity))!.edges.map((e) => `${e.from} ${e.to} ${e.label}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("lays out D-037's nodes inside the canvas without overlap and every node link resolves on the page", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037&view=all`), env, noFetch)).text();
    const [, width, height] = /viewBox="0 0 (\d+) (\d+)"/.exec(page)!.map(Number);
    const rects = [...page.matchAll(/<rect x="(-?[\d.]+)" y="(-?[\d.]+)" width="(\d+)" height="(\d+)"/g)].map((m) => m.slice(1).map(Number));
    expect(rects.length).toBeGreaterThan(20);
    for (const [x, y, w, h] of rects) expect(x >= 0 && y >= 0 && x + w <= width && y + h <= height).toBe(true);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const [ax, ay, aw, ah] = rects[i], [bx, by, bw, bh] = rects[j];
      expect(ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah).toBe(false);
    }
    const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    const fragments = [...page.matchAll(/<a class="map-node[^"]*" data-node="[^"]*" href="\/b\/deal-map[^"#]*#([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));
    expect(fragments.length).toBeGreaterThan(10);
    for (const fragment of fragments) expect(ids).toContain(fragment);
  });

  it("renders for a clear deal and a live-style selected run without putting raw IDs in visible text", async () => {
    const { db } = await demo();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    for (const path of ["deal:D-001", "deal:D-034", "deal:D-034&view=all"]) {
      const entity = path.split("&")[0];
      const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=${path}`), env, noFetch)).text();
      expect(page).toContain("Connections");
      expect(page).toContain("relationship map");
      expect(page).not.toContain(`>${entity.slice("deal:".length)}<`);
    }
  });

  it("renders a selected live-run deal from the same recorded sources", async () => {
    const seed = await buildSeedDb({ runs: [] });
    const db = freshDb();
    await db.exec(await seedSql(seed.db, seed.head));
    const env: Env = { DB: db, DECISION_RATE_LIMIT: allowLimiter, LIVE_RUNS: "on", DEMO_PASSCODE: "pass phrase", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "sk-test", GIT_SHA: "abc" };
    const deps = { fetch: (async () => Response.json({ success: true, action: "live-run" })) as typeof fetch, modelClient: () => new MockModelClient(bundledWorld()) };
    const live = await handle(new Request("http://x/live/run", { method: "POST", body: new URLSearchParams({ deal: "D-034", passcode: "pass phrase", "cf-turnstile-response": "t" }) }), env, deps);
    const run = live.headers.get("location")!.slice("/runs/".length);
    const page = await (await handle(new Request(`http://x/b/deal-map?run=${run}&entity=deal:D-034`), env, deps)).text();
    expect(page).toContain("Relationship view");
    expect(page).toContain("Connections");
  });

  describe("finding path view", () => {
    const labelBoxes = (page: string) => [...page.matchAll(/<g class="map-edge[^"]*\blabelled\b[^"]*"[^>]*><title>([^<]+)<\/title><line[^>]*\/><text x="(-?[\d.]+)" y="(-?[\d.]+)"/g)]
      .map((m) => ({ label: m[1], x: Number(m[2]) - (m[1].length * 5.6 + 8) / 2, y: Number(m[3]) - 12 + 2, w: m[1].length * 5.6 + 8, h: 12 }));
    const nodeText = (page: string) => [...page.matchAll(/<a class="map-node[^>]*>[\s\S]*?<text[^>]*>([\s\S]*?)<\/text><\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());

    it("opens a deal with findings on its finding path, with the full map one link away and kept across Previous and Next", async () => {
      const { db } = await demo();
      const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
      const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037`), env, noFetch)).text();
      expect(page).toContain('class="deal-map-svg path-view"');
      expect(page).toMatch(/<a class="btn primary" href="[^"]*entity=deal%3AD-037&amp;view=path" aria-current="page"><span>Finding path<\/span><\/a>/);
      expect(page).toContain(`href="/b/deal-map?run=${RUN}&amp;entity=deal%3AD-037&amp;view=all"><span>Full map</span>`);
      for (const title of ["Evidence quoted", "Findings", "Clause cited", "Linked clause"]) expect(page).toContain(`>${title}</text>`);
      // Only the finding paths: no party, thread or "has" edges, and no overflow node.
      expect(page).not.toMatch(/<title>(buyer|seller|issuer|has|thread|sent|recorded|flags)<\/title>/);
      expect(page).not.toContain('data-node="more:');
      expect(page).toMatch(/<title>evidence for<\/title>/);
      expect(page).toMatch(/<title>cites<\/title>/);
      expect(page).toMatch(/<title>defines<\/title>/);
      // The deal's own record lines appear as a source, and each finding's edges carry that finding's recorded severity.
      expect(page).toContain(">Deal record · D-037</tspan>");
      const { results: recorded } = await db.prepare("SELECT DISTINCT severity FROM findings WHERE run_id = ? AND entity = ?").bind(RUN, "deal:D-037").all<{ severity: string }>();
      expect(recorded.length).toBeGreaterThan(0);
      const findingEdges = [...page.matchAll(/<g class="map-edge([^"]*)"[^>]*><title>(evidence for|cites)<\/title>/g)].map((m) => m[1]);
      expect(findingEdges.length).toBeGreaterThan(0);
      for (const cls of findingEdges) expect(recorded.map((r) => `severity-${r.severity}`)).toContain(cls.match(/\bseverity-\S+/)?.[0]);
      for (const { severity } of recorded) expect(findingEdges.some((cls) => cls.includes(`severity-${severity}`)), severity).toBe(true);
      const full = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037&view=all`), env, noFetch)).text();
      expect(full).toContain('class="deal-map-svg full-view"');
      expect(full).toContain('<input type="hidden" name="view" value="all">');
      expect(full).toMatch(/entity=deal%3AD-001&amp;view=all"><i class="map-picker-back"/);
      expect(full).toMatch(/entity=deal%3AD-\d+&amp;view=all"><span>Next<\/span>/);
    });

    it("puts the cited clause text right under the map, before the connections table", async () => {
      const { db } = await demo();
      const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
      const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-037`), env, noFetch)).text();
      const map = page.indexOf('class="panel deal-map-panel"'), policy = page.indexOf('id="issuer-policy"'), connections = page.indexOf('id="connections"');
      expect(map).toBeGreaterThan(0);
      expect(policy).toBeGreaterThan(map);
      expect(connections).toBeGreaterThan(policy);
      expect(page.slice(policy, connections)).toContain("§3.3");
    });

    it("opens a deal with no findings on the full map, since it has no finding path", async () => {
      const { db } = await demo();
      const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
      const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-018`), env, noFetch)).text();
      expect(page).toContain('class="deal-map-svg full-view"');
      expect(page).not.toContain("<span>Finding path</span>");
      expect(page).toContain("No findings on this deal in this run, so there is no finding path.");
    });

    it("wraps node labels instead of truncating them, and keeps the edge labels shown at rest apart, in both views", async () => {
      const { db } = await demo();
      const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
      for (const entity of ["deal:D-034", "deal:D-036", "deal:D-037", "deal:D-030", "deal:D-019"]) {
        for (const view of ["path", "all"]) {
          const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=${entity}&view=${view}`), env, noFetch)).text();
          const where = `${entity} ${view}`;
          for (const text of nodeText(page)) expect(text, where).not.toContain("…");
          const boxes = labelBoxes(page);
          for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i], b = boxes[j];
            expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${where}: ${a.label} / ${b.label}`).toBe(false);
          }
          const [, width, height] = /viewBox="0 0 (\d+) (\d+)"/.exec(page)!.map(Number);
          const rects = [...page.matchAll(/<rect x="(-?[\d.]+)" y="(-?[\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => m.slice(1).map(Number));
          for (const [x, y, w, h] of rects) expect(x >= 0 && y >= 0 && x + w <= width && y + h <= height, where).toBe(true);
          for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
            const [ax, ay, aw, ah] = rects[i], [bx, by, bw, bh] = rects[j];
            expect(ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah, where).toBe(false);
          }
        }
      }
      // D-034's buyer email keeps its whole subject on the node.
      const page = await (await handle(new Request(`http://x/b/deal-map?run=${RUN}&entity=deal:D-034`), env, noFetch)).text();
      const subject = bundledWorld().message("msg:M-0243")!.subject.replace(/^Re:\s*/i, "");
      expect(nodeText(page).some((t) => t.includes(subject))).toBe(true);
    });
  });
});
