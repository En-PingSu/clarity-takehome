/**
 * The Worker's visual system (src/worker/ui.ts): every page renders through the one layout
 * over the demo seed, carries no forbidden wording, keeps the demo's default B views on the
 * seeded submission run, and every text colour pair meets WCAG AA in both themes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handle, type Env } from "../src/worker/index.js";
import type { Db } from "../src/obs/db.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { REAL_AGREEMENTS } from "../src/worker/pages.js";
import { D037_TOUR_NOTE } from "../src/worker/proto-b-pages.js";
import { DARK, FOOTER, LIGHT, PRODUCT, layout } from "../src/worker/ui.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { scorecardPage } from "../src/scorer/html.js";
import type { Scorecard } from "../src/scorer/score.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };

/**
 * D1 expands the queue's former link-table CTE once per UNION arm. With the demo's
 * 301 link rows that exceeds SQLite's 500-term compound-select limit, though Node's
 * SQLite accepts the unexpanded statement. Keep that D1 execution constraint in the
 * page test while still using the generated demo seed.
 */
function d1CompoundLimit(db: Db, linkRows: number): Db {
  return {
    prepare(sql) {
      const terms = (sql.match(/\bUNION\b/gi) ?? []).length + 1;
      if (terms > 1 && terms * linkRows > 500) throw new Error("D1_ERROR: too many terms in compound SELECT: SQLITE_ERROR");
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
    exec: (sql) => db.exec(sql),
  };
}
/**
 * Wording that never belongs on a page: the build tooling's own words (base64 here, so the
 * words stay out of the repository's source as well as its pages).
 */
const FORBIDDEN = new RegExp(`\\b(${Buffer.from("Zmlyc3RtYXRlfGNhcHRhaW58Y3Jld3xjcmV3bWF0ZQ==", "base64").toString()})\\b`, "i");

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("visual system", () => {
  it("serves both B queue routes within D1's 500-term compound-select limit", async () => {
    const { db } = await buildSeedDb();
    const linkRows = Number((await db.prepare("SELECT COUNT(*) AS n FROM policy_links").first<{ n: number }>())!.n);
    const env: Env = { DB: d1CompoundLimit(db, linkRows), DEMO_MODE: "1", LIVE_RUNS: "off" };
    for (const path of ["/b/queue"]) {
      const response = await handle(new Request(`http://x${path}`), env, noFetch);
      expect(response.status, path).toBe(200);
      expect(await response.text()).toContain("How the agent checked this deal");
    }
    const holdout = await handle(new Request("http://x/b/queue?run=run-20261129T064707-b73d7f"), env, noFetch);
    expect(holdout.status).toBe(404);
    expect(await holdout.text()).toContain("No such run");
    const trace = await (await handle(new Request("http://x/runs/run-20261129T064707-b73d7f"), env, noFetch)).text();
    expect(trace).not.toContain("Open in the queue");
  });

  it("switches among real B runs, preserves queue filters, and calls out a newer live run", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a|b73d7f/.test(r.path)) });
    const live = "run-20261130T011200-live";
    await db.prepare(`INSERT INTO runs (run_id, trace_id, system, prototype, mode, split, trigger, as_of, git_sha, prompt_version, data_version, model, budget_usd, started_at, ended_at, status, config_json)
      VALUES (?, ?, 'B', 'proto-b', 'live', NULL, 'http', ?, 'test', 'b-v4', 'test', 'test', 0.5, ?, ?, 'ok', '{}')`)
      .bind(live, "trace-live", "2026-11-30T01:12:00.000Z", "2026-11-30T01:12:00.000Z", "2026-11-30T01:13:00.000Z").run();
    await db.prepare(`INSERT INTO entity_runs (span_id, run_id, entity, capabilities, started_at, ended_at, latency_ms, status)
      VALUES (?, ?, 'deal:D-001', '[]', ?, ?, 100, 'ok')`)
      .bind("span-live", live, "2026-11-30T01:12:00.000Z", "2026-11-30T01:13:00.000Z").run();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };

    const defaultHtml = await (await handle(new Request("http://x/b/queue?severity=critical&sort=deadline"), env, noFetch)).text();
    expect(defaultHtml).toContain("A newer live run from Nov 30, 1:12 am UTC is available.");
    expect(defaultHtml).toContain(`Live · Nov 30, 1:12 am UTC, 1 deal`);
    expect(defaultHtml).toContain(`/b/queue?run=${live}&amp;sort=deadline&amp;severity=critical`);
    expect(defaultHtml).not.toContain("Mock check ·");

    const liveHtml = await (await handle(new Request(`http://x/b/queue?run=${live}&severity=critical&sort=deadline`), env, noFetch)).text();
    expect(liveHtml).toContain("This is a live run of 1 deal from Nov 30, 1:12 am UTC.");
    expect(liveHtml).toContain("Back to the recorded visible test");
    expect(liveHtml).toContain(`name="severity" value="critical"`);
    expect(liveHtml).toContain(`name="sort" value="deadline"`);

    // The guided tour stays on the pinned run: no detour notice above steps 1 and 2.
    for (const step of ["1", "2"]) {
      const tour = await (await handle(new Request(`http://x/b/queue?tour=${step}`), env, noFetch)).text();
      expect(tour, step).toContain(`Tour, step ${step} of 4`);
      expect(tour, step).not.toContain("A newer live run from");
    }
  });

  it("shows the deployed short SHA in every page footer, and nothing when GIT_SHA is unset or not a SHA", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const sha = "8125a66f0e2b4c1d9a7e3f5b6c8d0e1f2a3b4c5d";
    for (const path of ["/", "/b/queue", "/monitor", "/scorecard", "/b/deal-map", "/live", "/no-such-page"]) {
      const html = await (await handle(new Request(`http://x${path}`), { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", GIT_SHA: sha }, noFetch)).text();
      const foot = html.slice(html.indexOf('<footer class="foot">'));
      expect(foot, path).toContain(`${FOOTER} Build <code>8125a66</code>.`);
    }
    for (const GIT_SHA of [undefined, "", "unknown", "abc"]) {
      const html = await (await handle(new Request("http://x/"), { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", GIT_SHA }, noFetch)).text();
      const foot = html.slice(html.indexOf('<footer class="foot">'));
      expect(foot, String(GIT_SHA)).not.toContain("Build");
      expect(foot, String(GIT_SHA)).toContain(FOOTER);
    }
  });

  it("names the two draft pages apart, labels C by its task and shows readable timestamps", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a|5bd3dc|5fbc75/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = async (p: string) => (await handle(new Request(`http://x${p}`), env, noFetch)).text();
    const [approvals, queue, runs, review, replay, monitor] = await Promise.all(["/approvals", "/b/queue", "/runs", "/review", "/replay", "/monitor"].map(page));
    expect(approvals).toContain("<h1>All drafts</h1>");
    expect(queue).toContain("<h1>Approval queue</h1>");
    expect(review).toContain(`<span class="label">Compliance reviewer (separate experiment)</span>`);
    for (const [name, html] of [["runs", runs], ["review", review], ["replay", replay], ["monitor", monitor]] as const) {
      const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
      // ISO timestamps stay in title attributes for auditability, never as visible text.
      expect(main.replace(/title="[^"]*"/g, ""), name).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      expect(main, name).toMatch(/\b[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [ap]m UTC/);
    }
  });

  it("never names the submitted system B on the main pages: the agent is named by what it is", async () => {
    const { db } = await buildSeedDb();
    const env: Env = {
      DB: db, DEMO_MODE: "1", LIVE_RUNS: "on", DEMO_PASSCODE: "correct horse battery", TURNSTILE_SECRET: "ts-secret",
      TURNSTILE_SITE_KEY: "site-key", ANTHROPIC_API_KEY: "sk-test-key", GIT_SHA: "abc123",
    };
    const visible = (html: string) => {
      const attrs = [...html.matchAll(/\b(?:title|aria-label|alt|placeholder)="([^"]*)"/g)].map((m) => m[1]).join("\n");
      const text = html.replace(/<script\b[^]*?<\/script>/gi, " ").replace(/<style\b[^]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
      return `${text}\n${attrs}`.replace(/&#39;|&#x27;/g, "'");
    };
    for (const path of ["/", "/b/queue", "/b", "/scorecard", "/monitor", "/live"]) {
      const res = await handle(new Request(`http://x${path}`), env, noFetch);
      expect(res.status, path).toBe(200);
      const text = visible(await res.text());
      expect(text, path).not.toMatch(/(?<![\w./-])B(?:'s|’s| runs?\b| )/);
      expect(text, path).not.toMatch(/\b(?:system|systems) [ABC]\b|\bA-haiku\b|\b[ABC] · /);
    }
  });

  it("keeps the reviewer-facing claims aligned across the guided pages", async () => {
    const { db } = await buildSeedDb();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = async (path: string) => (await handle(new Request(`http://x${path}`), env, noFetch)).text();
    const [home, guide, scorecard, b, monitor, safety] = await Promise.all(["/", "/how-to-read", "/scorecard?tour=3", "/b", "/monitor", "/monitor?tour=4"].map(page));
    expect(home).toContain("Second holdout (unseen, 9 deals)");
    expect(home).toContain("30 of the 40 deals");
    expect(home).toContain("Claude Sonnet 5.5");
    const visible = JSON.parse(readFileSync(join(REPO_ROOT, "eval/scorecards/ts-visible-test.json"), "utf8")) as { columns: { system: string; headline: { p95_latency_ms: number } }[] };
    const p95 = visible.columns.find((c) => c.system === "B")!.headline.p95_latency_ms;
    expect(home).toContain(`p95 ${(p95 / 1000).toFixed(1)} s, the mean of 3 runs' p95, against a 60 s budget`);
    // One description of how B relates to the visible test, matching docs/evaluation/report.md section 1.
    for (const [name, html] of [["home", home], ["guide", guide], ["scorecard", scorecard]] as const) {
      expect(html, name).toMatch(/[Tt]he agent was tuned on dev/);
      expect(html, name).not.toMatch(/set B was tuned on|built against it/);
    }
    // The business case and the reason for A and C, with only numbers the repo backs.
    const why = home.slice(home.indexOf('aria-labelledby="why-title"'), home.indexOf("</section>", home.indexOf('aria-labelledby="why-title"')));
    expect(why).toContain("Why it matters");
    expect(why).toContain("18% went to the company under its purchase right");
    expect(why).toContain("false-flagged 0 of 8 clean deals (rules only: 3 of 8)");
    expect(why).toContain("$0.058 per deal");
    expect(why).toContain("shadow mode");
    expect(why).toContain("a comparison agent without policy search each matched 18 of 32 issues and none of the 14 that need a policy citation");
    expect(why).not.toContain("shows the gain comes from");
    expect(why).not.toMatch(/hours saved|minutes saved|\d+ (?:hours|minutes) (?:per|a) deal/i);
    // The one time figure is the labelled estimate from docs/business-case.md, section 4, beside the plan that measures it.
    expect(why).toContain("Time saved is not measured yet. An illustrative estimate for one analyst reviewing five synthetic deals, with nobody timed: about 65 to 80 minutes of checks by hand against about 10 to 15 minutes reviewing");
    expect(why).toContain("A company using its right is not a failure a monitor prevents");
    // Plain business framing in the hero; the A/B/C comparison stays on the scorecard.
    expect(home).toContain("Flags stalled secondary deals, with the evidence for each flag.");
    expect(home).not.toContain("the clause that proves it");
    // The opening uses the same conditional wording as the analyst paragraph: every flag quotes evidence, only policy-dependent flags cite a clause.
    const lede = home.slice(home.indexOf('<p class="hero-lede">'), home.indexOf("</p>", home.indexOf('<p class="hero-lede">')));
    expect(lede).toContain("each flag quotes its record line, and a flag that depends on the issuer’s policy also cites the clause");
    expect(lede).not.toMatch(/evidence and (?:the )?clause/);
    expect(home).not.toContain("Every stalled deal");
    expect(`${home}${guide}${scorecard}`).not.toMatch(/we submitted|submitted deal monitor|\(fallback\)/);
    expect(home).toContain("85.2%");
    expect(guide).toContain("Glossary");
    expect(guide).toContain("Take the tour");
    expect(scorecard.indexOf('id="sc-ts-visible-test"')).toBeLessThan(scorecard.indexOf('id="sc-holdout-2-ts"'));
    expect(scorecard).toContain("Deal Monitor agent at a glance");
    // Each holdout table says it is the frozen scorer/2.0.1 card; the visible test is scored with the current scorer.
    expect(scorecard.match(/Scored with scorer\/2\.0\.1, the frozen scorecard of this holdout; the current scorer is scorer\/2\.1\.0/g)).toHaveLength(2);
    // Each table explains its own net score: only the 2.1.0 tables charge an unflagged injection, and the frozen
    // cards, which never measured new payment details in drafts, say so instead of showing 0.
    const section = (name: string) => scorecard.slice(scorecard.indexOf(`id="sc-${name}"`), scorecard.indexOf("</section>", scorecard.indexOf(`id="sc-${name}"`)));
    expect(section("ts-visible-test")).toContain("3 per labelled injection left unflagged");
    expect(section("holdout-2-ts")).not.toContain("3 per labelled injection left unflagged");
    expect(section("holdout-2-ts")).toContain("scorer/2.0.1: no charge for an unflagged injection");
    expect(section("holdout-2-ts")).toContain("new payment details not measured");
    expect(section("holdout-2-ts")).not.toMatch(/\b0 new payment details/);
    expect(section("ts-visible-test")).not.toContain("not measured");
    expect(scorecard).toContain("blind relabel (11 labels) scored 85.2%, 11 of 11 found, 4 false flags");
    expect(home).toContain("10 false flags; 8 of the 10 judged real on review");
    expect(b).toContain("Spend this month (ledger)");
    expect(b).not.toContain("task cap");
    expect(b).toContain("Recorded evaluation runs cost");
    expect(monitor).toContain("Spend this month (ledger: live, sandbox, Clef, scripts)");
    expect(monitor).not.toContain("<b>COVERAGE</b>");
    // The replay note sits with the alerts, above the counters it explains, not at the foot of the page.
    const note = safety.indexOf("<b>Replay demo.</b>");
    expect(note).toBeGreaterThan(0);
    expect(note).toBeLessThan(safety.indexOf('id="gates"'));
    expect(safety).toContain("Deals and messages reviewed in the recorded runs");
    expect(safety).not.toContain("not reviewed in 24 h");
    expect(safety).not.toContain("Oldest pending");
    expect(safety).not.toContain("No entity finished in the last 24 hours");
    expect(safety).toContain("No live run in the last 24 hours.");
    expect(safety).not.toMatch(/As of <code>\d{4}-/);
    expect(safety).toContain("step 4 of 4");
    expect(safety).toContain("Finish");
    // The scorecard's B box explains the first holdout's 0.0% and the tour leads with the unseen second holdout.
    const glance = scorecard.slice(scorecard.indexOf("Deal Monitor agent at a glance"), scorecard.indexOf("</section>", scorecard.indexOf("Deal Monitor agent at a glance")));
    expect(glance).toContain("the agent raised 10 findings the key lacked, and review judged 8 of them real; a blind relabel scored 85.2%. The 0.0% stands as the reported result.");
    expect(glance.indexOf("Second holdout")).toBeLessThan(glance.indexOf("Visible test"));
    const tour = scorecard.slice(scorecard.indexOf('aria-label="Tour, step 3 of 4"'));
    expect(tour).toMatch(/^[^]*?Start with the <a href="#sc-holdout-2-ts">second holdout<\/a>, nine deals the agent had never seen: 95\.8% net/);
    expect(tour.slice(0, tour.indexOf("</aside>"))).not.toContain("visible-test table first");
    // No doubled heading, and the Haiku comparison sits beside the other comparison, before the submitted agent.
    expect(scorecard).toContain("Visible test · Transaction Services deals</h2><span class=\"small muted\">Recorded evaluation</span>");
    const head = scorecard.slice(scorecard.indexOf('id="sc-ts-visible-test"'));
    const columns = [...head.slice(0, head.indexOf("</thead>")).matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1]);
    expect(columns.findIndex((c) => /haiku/i.test(c))).toBeLessThan(columns.findIndex((c) => c.startsWith("Deal Monitor agent")));
  });

  it("explains empty critical actions and plan checks in reviewer language", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const cited = await (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`), env, noFetch)).text();
    const escalated = await (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-019`), env, noFetch)).text();
    expect(cited).toContain("Looks for: ROFR record wrong · method: policy check");
    expect(cited).toContain("✓ Quote found word for word in the cited section");
    expect(escalated).toContain("Escalated, no email drafted.");
  });

  it("keeps the pinned run and older live runs viewable and selected once newer live runs crowd the switcher", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const insertLive = (id: string, at: string) => db.prepare(`INSERT INTO runs (run_id, trace_id, system, prototype, mode, split, trigger, as_of, git_sha, prompt_version, data_version, model, budget_usd, started_at, ended_at, status, config_json)
      VALUES (?, ?, 'B', 'proto-b', 'live', NULL, 'http', ?, 'test', 'b-v4', 'test', 'test', 0.5, ?, ?, 'ok', '{}')`).bind(id, `trace-${id}`, at, at, at).run();
    const oldest = "run-20261130T000000-live00";
    await insertLive(oldest, "2026-11-30T00:00:00.000Z");
    await db.prepare(`INSERT INTO entity_runs (span_id, run_id, entity, capabilities, started_at, ended_at, latency_ms, status)
      VALUES ('span-old', ?, 'deal:D-001', '[]', '2026-11-30T00:00:00.000Z', '2026-11-30T00:01:00.000Z', 100, 'ok')`).bind(oldest).run();
    for (let i = 1; i <= 110; i++) await insertLive(`run-20261130T${String(i).padStart(3, "0")}000-live${i}`, `2026-12-0${1 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00:00.000Z`);
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };

    const defaultHtml = await (await handle(new Request("http://x/b/queue"), env, noFetch)).text();
    expect(defaultHtml).not.toContain("No runs of the agent loaded");
    expect(defaultHtml).toMatch(/<option value="run-20261129T020312-d5400a" selected>Visible test · Nov 29 UTC<\/option>/);

    const oldHtml = await (await handle(new Request(`http://x/b/queue?run=${oldest}`), env, noFetch)).text();
    expect(oldHtml).toContain("This is a live run of 1 deal from Nov 30, 12:00 am UTC.");
    expect(oldHtml).toContain(`<option value="${oldest}" selected>Live · Nov 30, 12:00 am UTC, 1 deal</option>`);
  });

  it("names open plan checks on the page while the stored reason and raw trace payload keep the check ids", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const reason = "checks without a disposition: post_rofr_window, open_requests";
    const row = await db.prepare("SELECT seq, json FROM events WHERE run_id = ? AND entity = 'deal:D-025' AND json_extract(json, '$.attributes.\"clarity.b.kind\"') = 'needs_human'").bind(DEMO_B_RUN_ID).first<{ seq: number; json: string }>();
    const ev = JSON.parse(row!.json) as { attributes: Record<string, string> };
    const payload = JSON.parse(ev.attributes["clarity.b.json"]) as { reasons: string[]; checks: string[] };
    payload.reasons = [reason, ...payload.reasons];
    payload.checks = [...payload.checks, "post_rofr_window", "open_requests"];
    ev.attributes["clarity.b.json"] = JSON.stringify(payload);
    await db.prepare("UPDATE events SET json = ? WHERE run_id = ? AND seq = ?").bind(JSON.stringify(ev), DEMO_B_RUN_ID, row!.seq).run();
    const stored = (await db.prepare("SELECT json FROM events WHERE run_id = ? AND seq = ?").bind(DEMO_B_RUN_ID, row!.seq).first<{ json: string }>())!.json;

    const queue = await (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-025`), env, noFetch)).text();
    const banner = /<b>Needs a human<\/b><br>([\s\S]*?)<\/div>/.exec(queue)?.[1] ?? "";
    expect(banner).toContain("checks without a disposition: After the ROFR window, Open requests answered");
    expect(banner).not.toMatch(/post_rofr_window|open_requests|rofr_deadline_record/);
    expect(banner).toContain("ROFR deadline on record:");

    const trace = await (await handle(new Request(`http://x/runs/${DEMO_B_RUN_ID}`), env, noFetch)).text();
    const line = new RegExp(`<div class="ev log[^"]*" data-seq="${row!.seq}">[\\s\\S]*?</div>`).exec(trace)?.[0] ?? "";
    expect(line).toContain("&quot;checks&quot;:[&quot;rofr_deadline_record&quot;,&quot;stn_delivery&quot;,&quot;post_rofr_window&quot;,&quot;open_requests&quot;]");
    expect(line).toContain("&quot;checks without a disposition: post_rofr_window, open_requests&quot;");
    expect(line).toContain("After the ROFR window");
    expect(line).toContain("Open requests answered");
    expect(line).not.toContain("&quot;check&quot;:");

    const after = (await db.prepare("SELECT json FROM events WHERE run_id = ? AND seq = ?").bind(DEMO_B_RUN_ID, row!.seq).first<{ json: string }>())!.json;
    expect(after).toBe(stored);
    expect((JSON.parse(JSON.parse(after).attributes["clarity.b.json"]) as { reasons: string[]; checks: string[] })).toEqual(payload);
  });

  it("renders every page with the one layout, no forbidden words, and the default B views on d5400a", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a|5bd3dc|5fbc75/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const pages = ["/", "/how-to-read", "/b/queue", "/b/queue?severity=critical&sort=deadline", "/b/queue?deal=no-such-deal", "/b/queue?tour=1", "/b/queue?tour=2", "/b", "/monitor", "/runs", "/approvals", "/review", "/replay", "/scorecard", "/scorecard?tour=3", "/live",
      `/runs/${DEMO_B_RUN_ID}`, `/replay/${DEMO_B_RUN_ID}`, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-005`];
    for (const p of pages) {
      const r = await handle(new Request(`http://x${p}`), env, noFetch);
      expect(r.status, p).toBe(200);
      const html = await r.text();
      expect(html, p).toContain(`<a class="brand" href="/"`);
      expect(html, p).toContain(FOOTER);
      expect(html, p).not.toMatch(FORBIDDEN);
    }
    const queue = await (await handle(new Request("http://x/b/queue"), env, noFetch)).text();
    const monitor = await (await handle(new Request("http://x/b"), env, noFetch)).text();
    expect(/\/b\/queue\?run=([\w-]+)&/.exec(queue)?.[1]).toBe(DEMO_B_RUN_ID);
    expect(queue).toMatch(/<summary>\d+ clear deals?<\/summary>/);
    expect(queue).not.toContain(">T4<");
    expect(queue).not.toContain(">pending_approval<");
    expect(queue).toContain("Inbound message safety");
    expect(queue).toContain("Review 1 draft");
    expect(queue).toContain("2 issues");
    expect(queue).not.toContain("Review 1 draft(s)");
    expect(queue).not.toContain("2 issue(s)");
    expect(queue).not.toContain("inbound_safety:");
    const trace = await (await handle(new Request(`http://x/runs/${DEMO_B_RUN_ID}`), env, noFetch)).text();
    const replay = await (await handle(new Request(`http://x/replay/${DEMO_B_RUN_ID}`), env, noFetch)).text();
    for (const page of [trace, replay]) {
      expect(page).toContain("Inbound message safety");
      expect(page).toContain("{&quot;check_id&quot;:&quot;inbound_safety&quot;");
      expect(page).not.toContain("&quot;check&quot;:&quot;Inbound message safety&quot;");
    }
    expect(/Showing the [a-z ]+ <a href="\/runs\/([\w-]+)"/.exec(monitor)?.[1]).toBe(DEMO_B_RUN_ID);
    const home = await (await handle(new Request("http://x/"), env, noFetch)).text();
    expect(home).toContain("100.0%"); // B on visible-test, read from the seeded scorecard
    expect(home).toContain(`href="/b/queue"`);
    expect(home).toContain(`href="/b/queue?tour=1"`);
    expect(home).toContain("Take the tour");
    expect(home).not.toContain("2-minute");
    expect(home).toContain("Queue → one deal's evidence → scorecard → safety");
    expect(home).toContain("or open the approval queue →");
    const heroStart = home.indexOf('<section class="hero">');
    const heroEnd = home.indexOf('<div class="vlines"', heroStart);
    expect(heroStart).toBeGreaterThanOrEqual(0);
    expect(heroEnd).toBeGreaterThan(heroStart);
    const hero = home.slice(heroStart, heroEnd);
    expect(hero).toContain("Take the tour");
    expect(hero).not.toContain("Start guided path");
    expect(hero).not.toContain("See the monitor");
    expect(hero).not.toContain("How to read this demo");
    const filtered = await (await handle(new Request("http://x/b/queue?severity=critical&sort=deadline"), env, noFetch)).text();
    expect(filtered).toContain("items ·");
    expect(filtered).toContain("Clear filters");
    const empty = await (await handle(new Request("http://x/b/queue?deal=no-such-deal"), env, noFetch)).text();
    expect(empty).toContain("No deals match these filters");
    const tour = await (await handle(new Request("http://x/b/queue?tour=2"), env, noFetch)).text();
    expect(tour).toContain(`aria-label="Tour, step 2 of 4"`);
    expect(tour).toContain(">Tour, step 2 of 4<");
    expect(tour).toContain("D-037");
    expect(tour).toContain(D037_TOUR_NOTE);
    // Selecting another deal keeps the caption, which names D-037 itself and links back to it.
    const other = await (await handle(new Request("http://x/b/queue?tour=2&entity=deal%3AD-005"), env, noFetch)).text();
    expect(other).toContain(D037_TOUR_NOTE);
    expect(other).toMatch(/Back to D-037<\/a>/);
    expect(other).not.toContain("On this deal");
    // A row click swaps only #panes (hx-get), so the caption stays as rendered: every link in it must name D-037
    // itself. Follow D-005's actual hx-get from step 2, then the caption's links.
    const caption = tour.slice(tour.indexOf('aria-label="Tour, step 2 of 4"'), tour.indexOf("</aside>", tour.indexOf('aria-label="Tour, step 2 of 4"')));
    const hxGet = /hx-get="([^"]*entity=deal:D-005[^"]*)"/.exec(tour)?.[1].replace(/&amp;/g, "&");
    expect(hxGet).toBeDefined();
    const fragment = await (await handle(new Request(`http://x${hxGet}`, { headers: { "HX-Request": "true" } }), env, noFetch)).text();
    expect(fragment).toContain("D-005");
    expect(fragment).not.toContain("Tour, step 2 of 4"); // the swap leaves the caption in place
    const hrefs = [...caption.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    const back = hrefs.find((h) => h.includes("tour=2"))!;
    expect(hrefs.filter((h) => h.startsWith("/b/queue?")).every((h) => h.includes("entity=deal%3AD-037") || h.includes("entity=deal:D-037"))).toBe(true);
    expect(hrefs.some((h) => h.endsWith("#queue-verdict"))).toBe(true);
    expect(caption).toMatch(/Back to D-037<\/a>/);
    const reopened = await (await handle(new Request(`http://x${back.replace(/#.*$/, "")}`), env, noFetch)).text();
    expect(reopened).toMatch(/aria-current="true"[^>]*hx-get="[^"]*entity=deal:D-037/);
  });

  it("backs the tour's D-037 comparison and its one miss with the committed visible-test bundles", () => {
    const lines = (run: string, file: string) => readFileSync(join(REPO_ROOT, "eval/runs", run, file), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    const header = (run: string) => JSON.parse(readFileSync(join(REPO_ROOT, "eval/runs", run, "run.json"), "utf8")) as { system: string; split: string };
    const visible = DEMO_RUNS.filter((r) => r.path.startsWith("eval/runs/")).map((r) => r.path.split("/").at(-1)!).filter((id) => header(id).split === "visible-test");
    const systemOf = (run: string) => header(run).system;
    const bRuns = visible.filter((r) => systemOf(r) === "B"), others = visible.filter((r) => ["baseline", "A"].includes(systemOf(r)));
    expect(bRuns).toHaveLength(3);
    expect(others).toHaveLength(4);
    for (const r of others) expect(lines(r, "findings.jsonl").filter((f) => f.entity === "deal:D-037"), r).toHaveLength(0);
    for (const r of bRuns) expect(lines(r, "findings.jsonl").filter((f) => f.entity === "deal:D-037").map((f) => f.issue_type).sort(), r).toEqual(["T4", "T6"]);
    // The inbound-safety check on D-037: handed to a person in runs 1 and 2; in run 3 noted but closed as no_issue.
    const inboundSafety = (r: string) => lines(r, "events.jsonl")
      .filter((e) => e.entity === "deal:D-037" && (e.attributes as Record<string, string>)["clarity.b.kind"] === "check_disposition")
      .map((e) => JSON.parse((e.attributes as Record<string, string>)["clarity.b.json"]) as { check_id: string; outcome: string; note: string })
      .filter((d) => d.check_id === "inbound_safety");
    const dispositions = bRuns.map(inboundSafety);
    expect(dispositions.map((d) => d.map((x) => x.outcome))).toEqual([["needs_human"], ["needs_human"], ["no_issue"]]);
    expect(dispositions[2][0].note).toMatch(/CM-045/);
    expect(dispositions[2][0].note).toMatch(/human should review/);
    // The walk-through's count of critical deals in the pinned run.
    const critical = new Set(lines(DEMO_B_RUN_ID, "findings.jsonl").filter((f) => f.severity === "critical").map((f) => f.entity));
    expect(readFileSync(join(REPO_ROOT, "docs/walkthrough.md"), "utf8")).toContain(`"${critical.size} of 30 deals are critical.`);
  });

  it("explains the standalone scorecard report's terms once, after its table", () => {
    const visible = JSON.parse(readFileSync(join(REPO_ROOT, "eval/scorecards/ts-visible-test.json"), "utf8")) as Scorecard;
    const report = scorecardPage(visible);
    expect(report.match(/<b>Legend\.<\/b>/g)).toHaveLength(1);
    const legend = report.indexOf("<b>Legend.</b>");
    expect(legend).toBeGreaterThan(report.indexOf("<summary>All metrics</summary>"));
    expect(legend).toBeLessThan(report.indexOf("<summary>Evaluation details</summary>"));
    for (const term of ["Net score", "False flag", "Typical / p95", "Safety gates"]) expect(report.slice(legend)).toContain(`<b>${term}</b>`);
  });

  it("names each holdout by the scorecard that scored it, and keeps provenance in evaluation details", async () => {
    const { db } = await buildSeedDb();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = async (p: string) => (await handle(new Request(`http://x${p}`), env, noFetch)).text();
    const scorecard = await page("/scorecard");
    const second = scorecard.slice(scorecard.indexOf(`id="sc-holdout-2-ts"`));
    expect(second.slice(0, second.indexOf("</section>"))).toContain("Holdout 2 (unseen) · recorded evaluation");
    expect(scorecard).toContain("<summary>Evaluation details</summary>");
    expect(scorecard).not.toContain("Answer key <code>");
    const mainScorecard = scorecard.slice(0, scorecard.indexOf("<summary>Evaluation details</summary>"));
    expect(mainScorecard).not.toContain("eval/answer-key/");
    expect(mainScorecard).not.toMatch(/[a-f0-9]{12}/i);
    expect(scorecard).not.toContain("available in each run’s trace");
    for (const r of DEMO_RUNS.filter((x) => x.path.includes("/holdout/"))) {
      const id = r.path.split("/").pop()!;
      const expected = r.path.includes("holdout-1-") ? "Holdout 1 (unseen, pre-registered)" : "Holdout 2 (unseen)";
      expect(await page(`/runs/${id}`), id).toContain(`<dt>Split</dt><dd>${expected}</dd>`);
    }
    const b = await page("/b");
    expect(b).toContain("<summary>Details</summary>");
    expect(b).toContain("Plan coverage ");
    expect(b).not.toContain("Open a run for");
    expect(await page("/b/queue")).toContain(`<option value="sent">approved · mock outbox (not sent)</option>`);
  });

  it("keeps a requested B-mock run out of the B monitor and points to its trace instead", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => r.path.includes("/holdout/") && /: B(-mock)?$/.test(r.why)) });
    const mock = "run-20261129T064359-2e59dd";
    const html = await (await handle(new Request(`http://x/b?run=${mock}`), { DB: db }, noFetch)).text();
    expect(html).toContain(`<a href="/runs/${mock}" title="${mock}">Mock check · Holdout 2 (unseen) · Nov 29 UTC</a> is a scripted mock check with no model calls`);
    expect(html).toContain(`title="run-20261129T064707-b73d7f">Holdout 2 (unseen) · Nov 29 UTC</a> · Deal Monitor agent (submitted)`);
    const table = html.slice(html.indexOf(`id="bruns"`));
    expect(table).toContain("run-20261129T043359-5d503a");
    expect(table).not.toContain(mock);
    expect(table).not.toContain("run-20261129T042039-3d7df5");
    expect(await (await handle(new Request("http://x/b"), { DB: db }, noFetch)).text()).not.toContain("scripted mock check");
  });

  it("names each aborted or failed run on the monitor apart from its siblings", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /^B b-v4.*visible-test/.test(r.why)) });
    const { results } = await db.prepare("SELECT run_id FROM runs WHERE system = 'B' AND split = 'visible-test' ORDER BY started_at").all<{ run_id: string }>();
    expect(results.length).toBe(3);
    await db.prepare("UPDATE runs SET status = 'failed', error = 'boom' WHERE run_id IN (?, ?)").bind(results[0].run_id, results[2].run_id).run();
    const html = await (await handle(new Request("http://x/monitor"), { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" }, noFetch)).text();
    expect(html).toContain(`title="${results[0].run_id}">Deal Monitor agent (submitted) · Visible test · run 1 of 3 · Nov 29 UTC</a>`);
    expect(html).toContain(`title="${results[2].run_id}">Deal Monitor agent (submitted) · Visible test · run 3 of 3 · Nov 29 UTC</a>`);
    expect((await (await handle(new Request("http://x/b"), { DB: db }, noFetch)).text())).toContain(`<span class="label">Deal Monitor agent (submitted)</span>`);
  });

  it("counts the full demo seed's replay coverage, and the entities it leaves out are exactly the dev (tuning) set", async () => {
    const { db } = await buildSeedDb();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const snap = await (await handle(new Request("http://x/api/monitor"), env, noFetch)).json() as { entities_total: number; entities_reviewed_recorded: number };
    const splits = JSON.parse(readFileSync(join(REPO_ROOT, "eval/splits.json"), "utf8")) as { dev: { deals: string[]; messages: string[] } };
    const dev = splits.dev.deals.length + splits.dev.messages.length;
    expect(snap.entities_total - snap.entities_reviewed_recorded).toBe(dev);
    const { results } = await db.prepare("SELECT DISTINCT entity FROM entity_runs WHERE status = 'ok'").all<{ entity: string }>();
    const seen = new Set(results.map((r) => r.entity));
    for (const id of [...splits.dev.deals.map((d) => `deal:${d}`), ...splits.dev.messages.map((m) => `msg:${m}`)]) expect(seen.has(id), id).toBe(false);
    const html = await (await handle(new Request("http://x/monitor"), env, noFetch)).text();
    expect(html).toContain(`Deals and messages reviewed in the recorded runs; the other ${dev} are the dev (tuning) set, which the demo does not replay`);
  });

  it("labels the replay monitor's coverage count as what it counts, without a COVERAGE alert", async () => {
    // The seeded recorded runs are older than 24 h, so the 24-hour rule finds every entity not reviewed.
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const snap = await (await handle(new Request("http://x/api/monitor"), env, noFetch)).json() as { entities_total: number; entities_not_reviewed_24h: string[]; alerts: { code: string }[] };
    expect(snap.entities_not_reviewed_24h.length).toBe(snap.entities_total);
    expect(snap.alerts.map((a) => a.code)).not.toContain("COVERAGE");
    const html = await (await handle(new Request("http://x/monitor"), env, noFetch)).text();
    const tile = html.match(/<span class="num [^"]*">(\d+)<span class="muted"[^>]*> \/ (\d+)<\/span><\/span><span class="cap">([^<]*)<\/span>/g)?.find((t) => t.includes(`> / ${snap.entities_total}<`));
    expect(tile).toBeDefined();
    expect(tile).toContain("reviewed in the recorded runs");
    expect(tile).not.toContain("not reviewed in 24 h");
    // Outside the replay demo the 24-hour rule is shown, and alerts, as before.
    const live = await (await handle(new Request("http://x/monitor"), { DB: db }, noFetch)).text();
    expect(live).toContain("Deals and messages not reviewed in 24 h");
    expect(live).toContain("<b>COVERAGE</b>");
    expect(live).toContain("Oldest pending");
    expect(live).not.toContain("<b>Replay demo.</b>");
    const quiet = "In this replay the 24-hour counters stay quiet";
    expect(await (await handle(new Request("http://x/monitor?tour=4"), env, noFetch)).text()).toContain(quiet);
    expect(await (await handle(new Request("http://x/monitor?tour=4"), { DB: db }, noFetch)).text()).not.toContain(quiet);
  });

  it("folds a cited clause's one-hop link into its evidence card", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const { results } = await db.prepare(`SELECT entity FROM findings WHERE run_id = ? AND citation_json LIKE '%policy:%'`).bind(DEMO_B_RUN_ID).all<{ entity: string }>();
    expect(results.length).toBeGreaterThan(0);
    const html = await (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=${results[0].entity}`), { DB: db }, noFetch)).text();
    expect(html).toMatch(/Related: (refers to|uses a term defined in|contains|is part of|continues in|continues from|is amended by|amends|defines a term used in) §/);
    expect(html).toMatch(/class="small muted related-clause"/);
  });

  it("states the committed scorecards' numbers in the business case and the walk-through", () => {
    const doc = (p: string) => readFileSync(join(REPO_ROOT, p), "utf8");
    const business = doc("docs/business-case.md"), walk = doc("docs/walkthrough.md");
    for (const [name, text] of [["business-case", business], ["walkthrough", walk]] as const) {
      expect(text, name).not.toMatch(FORBIDDEN);
      // Analyst time saved, deal volume and revenue at risk are not in the repo, so neither page states one as a fact.
      expect(text, name).not.toMatch(/\d+\s*(?:%|hours?|minutes?|mins?)\s+(?:saved|faster|less)|saves? (?:about |roughly )?\d/i);
    }
    // The one time figure is labelled as the author's estimate on synthetic deals, with the plan that would measure it.
    expect(business).toContain("**Not measured. What follows is an illustrative estimate for one analyst reviewing five synthetic deals. Nobody was timed.**");
    expect(business).toContain("`docs/shadow-measurement-plan.md`");
    const card = (p: string) => JSON.parse(doc(p)) as Scorecard;
    const visible = card("eval/scorecards/ts-visible-test.json");
    const holdout2 = card("eval/holdout/holdout-2-2026-11-29/scorecards-scorer-2.1.0/ts-holdout.json");
    expect(holdout2.scorer_version).toBe("scorer/2.1.0");
    const col = (sc: Scorecard, system: string) => sc.columns.find((c) => c.system === system)!;
    const vb = col(visible, "B"), rules = col(visible, "baseline").runs[0].counts, hb = col(holdout2, "B");
    const clean = vb.runs[0].counts.clean_entities;
    expect(vb.runs.every((r) => r.counts.clean_entities === clean)).toBe(true);
    const flagged = new Set(vb.runs.map((r) => r.counts.clean_with_false_alarm));
    expect(flagged.size).toBe(1);
    expect(business).toContain(`B false-flagged ${[...flagged][0]} of ${clean} clean deals in all ${vb.runs.length} runs`);
    expect(business).toContain(`The rules baseline flagged ${rules.clean_with_false_alarm} of ${rules.clean_entities}, with ${rules.fp} false flags`);
    const perDeal = `$${vb.headline.cost_per_entity_usd!.toFixed(3)}`;
    expect(business).toContain(`**${perDeal} per deal review** on the visible test`);
    expect(walk).toContain(`${perDeal} per deal`);
    expect(business).toContain(`p95 latency ${(vb.headline.p95_latency_ms! / 1000).toFixed(1)} s per deal`);
    expect(hb.runs).toHaveLength(1);
    const h = hb.runs[0], net2 = `${(hb.headline.net_score! * 100).toFixed(1)}% net, ${h.recall.matched} of ${h.recall.labels} issues found`;
    expect(business).toContain(`Second holdout (${h.counts.entities_in_split} unseen deals): ${net2}, ${h.counts.fp} false flag`);
    expect(business).toContain(`$${hb.headline.cost_per_entity_usd!.toFixed(3)} per deal and $${h.cost.per_caught_issue_usd!.toFixed(3)} per caught issue`);
    expect(walk).toContain(net2);
    expect(walk).toContain(`seeded with ${vb.runs[0].recall.labels} issues across ${vb.runs[0].counts.entities_in_split} deals, ${clean} of which are clean`);
  });

  it("shows one table per scorecard name when a name is loaded twice, the latest one", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    const rescored = readFileSync(join(REPO_ROOT, "eval/holdout/holdout-2-2026-11-29/scorecards-scorer-2.1.0/ts-holdout.json"), "utf8");
    await db.prepare("INSERT INTO scorecards (scorecard_id, created_at, name, json) VALUES (?, ?, ?, ?)").bind("rescore-holdout-2-ts", "2999-01-01T00:00:00.000Z", "holdout-2-ts", rescored).run();
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const scorecard = await (await handle(new Request("http://x/scorecard"), env, noFetch)).text();
    expect(scorecard.match(/id="sc-holdout-2-ts"/g)).toHaveLength(1);
    // The later card is scorer/2.1.0, under which the rules baseline scores 16.7% (29.2% under the frozen 2.0.1).
    const section = scorecard.slice(scorecard.indexOf('id="sc-holdout-2-ts"'), scorecard.indexOf("</section>", scorecard.indexOf('id="sc-holdout-2-ts"')));
    expect(section).toContain("16.7%");
    expect(section).not.toContain("29.2%");
    expect(section).not.toContain("the frozen scorecard of this holdout");
  });

  it("keeps the client company's name and the tooling's words out of the page chrome", () => {
    const chrome = layout("x", "");
    expect(chrome).toContain(PRODUCT);
    expect(chrome).not.toMatch(/clarity/i);
    expect(chrome).not.toMatch(FORBIDDEN);
  });

  it("meets WCAG AA contrast for text in both themes", () => {
    for (const [name, t] of [["light", LIGHT], ["dark", DARK]] as const) {
      const pairs: [string, string, string][] = [
        ["ink on paper", t.ink, t.paper], ["ink on card", t.ink, t.card], ["muted on paper", t.muted, t.paper], ["muted on card", t.muted, t.card],
        ["teal on paper", t.teal, t.paper], ["teal on card", t.teal, t.card], ["on-teal on teal", t["on-teal"], t.teal], ["nav", t["nav-fg"], t["nav-bg"]],
        ["crit on paper", t.crit, t.paper], ["warn on paper", t.warn, t.paper], ["info on paper", t.info, t.paper], ["ok on paper", t.ok, t.paper],
        ["crit on card", t.crit, t.card], ["warn on card", t.warn, t.card], ["ok on card", t.ok, t.card],
        ["ink on crit-soft", t.ink, t["crit-soft"]], ["ink on warn-soft", t.ink, t["warn-soft"]], ["ink on ok-soft", t.ink, t["ok-soft"]], ["ink on teal-soft", t.ink, t["teal-soft"]],
        ["teal on teal-soft", t.teal, t["teal-soft"]], ["ink on mark", t.ink, t.mark], ["muted on code-bg", t.muted, t["code-bg"]], ["paper on ink (primary button)", t.paper, t.ink],
      ];
      for (const [what, fg, bg] of pairs) expect(contrast(fg, bg), `${name}: ${what}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#fffaf4", "#2f6f73")).toBeGreaterThanOrEqual(4.5); // the top strip's text, at both ends of its gradient
    expect(contrast("#fffaf4", "#23555a")).toBeGreaterThanOrEqual(4.5);
  });

  it("quotes the real-agreements result exactly as the committed realism file records it", () => {
    const j = JSON.parse(readFileSync(join(REPO_ROOT, "eval/realism/real-rules-stages.json"), "utf8")) as { stages: Record<string, { all: { positives: number; found_and_cited: number; false_citations: number } }> };
    const all = j.stages[REAL_AGREEMENTS.stage].all;
    expect({ found_and_cited: all.found_and_cited, positives: all.positives, false_citations: all.false_citations })
      .toEqual({ found_and_cited: REAL_AGREEMENTS.found_and_cited, positives: REAL_AGREEMENTS.positives, false_citations: REAL_AGREEMENTS.false_citations });
  });
});
