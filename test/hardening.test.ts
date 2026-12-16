/**
 * Hardening found by an independent review's offline probes, each reproduced here first:
 *   - demo mode with both sign-in settings removed recorded anonymous decisions;
 *   - raw provider error text (keys, emails, query strings) reached public traces and verdicts;
 *   - the sandbox form did not say that typed text is stored and sent to the model, or that a sender is
 *     simulated from its address;
 *   - the agent monitor showed $0.0000 for the run shown and $0.00 recorded in total once 20 newer runs existed;
 *   - the clause-index check counted rows only, so a stale seed with the same count passed;
 *   - a live run the page stopped waiting for could not be found again, and the form re-enabled for a second run.
 * Also pinned: which replies the planner counts (the agent's planner is frozen, so these are regression cases
 * for its current behaviour, stated as known limits), and that early stopping and automatic skips stay off.
 * No model calls, no network, no deploy.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSeedDb, DEMO_RUNS } from "../scripts/lib/demo-seed.js";
import { offlineEnv } from "../scripts/lib/demo-offline.js";
import { trustOf } from "../src/findings/evidence.js";
import type { Db } from "../src/obs/db.js";
import { redactError } from "../src/obs/redact.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { handle, type Env } from "../src/worker/index.js";
import { bIndexSeeded, liveB } from "../src/worker/live-b.js";
import { DEMO_B_RUN_ID, LIVE_RECOVERY, LIVE_SCRIPT } from "../src/worker/live.js";
import { SANDBOX_DISCLOSURE } from "../src/worker/sandbox.js";
import { addedMailTrust, buildSandboxDeal, DEMO_TWISTS, validateInput } from "../src/worker/sandbox-deal.js";
import { bundledWorld } from "../src/world/bundled.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { World } from "../src/world/world.js";
import { allowLimiter, world } from "./helpers.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client"); } };
const seed = () => buildSeedDb({ runs: DEMO_RUNS.filter((r) => r.path.endsWith(DEMO_B_RUN_ID)) });
const get = async (db: Db, path: string, env: Partial<Env> = {}) => (await handle(new Request(`http://x${path}`), { DB: db, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "off", ...env } as Env, noFetch)).text();
const count = async (db: Db, sql: string) => Number((await db.prepare(sql).first<{ n: number }>())!.n);
const draftOf = async (db: Db) => (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!.draft_id;

describe("demo mode requires sign-in unless the local exception is explicit", () => {
  const post = (db: Db, path: string, env: Partial<Env>, body: Record<string, string>) =>
    handle(new Request(`http://x${path}`, { method: "POST", headers: { origin: "http://x" }, body: new URLSearchParams(body) }), { DB: db, DEMO_MODE: "1", DECISION_RATE_LIMIT: allowLimiter, ...env } as Env, noFetch);

  it("refuses decisions, deal work and live runs when both sign-in settings are missing, and writes nothing", async () => {
    const { db } = await seed();
    const draft = await draftOf(db);
    const decision = await post(db, `/approvals/${draft}`, {}, { decision: "reject", reason_code: "other", reviewer: "anon" });
    expect(decision.status).toBe(503);
    expect(await decision.text()).toContain("Sign-in not configured yet");
    expect((await post(db, "/b/queue/work", {}, { run: DEMO_B_RUN_ID, entity: "deal:D-037", assignee: "x", reviewer: "anon" })).status).toBe(503);
    expect((await post(db, "/live/run", { LIVE_RUNS: "on" }, { deal: "D-037" })).status).toBe(503);
    expect((await handle(new Request("http://x/sandbox"), { DB: db, DEMO_MODE: "1" } as Env, noFetch)).status).toBe(503);
    expect(await count(db, "SELECT COUNT(*) AS n FROM approvals")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM deal_work")).toBe(0);
    // The explicit local exception records it, as the offline replay does.
    expect(offlineEnv(db).ANONYMOUS_LOCAL).toBe("1");
    expect(await (await post(db, `/approvals/${draft}`, { ANONYMOUS_LOCAL: "1" }, { decision: "reject", reason_code: "other", reviewer: "anon" })).text()).toMatch(/reject recorded/);
  });

  it("keeps every replay page public in demo mode: anonymous visitors read them, with sign-in configured or not", async () => {
    const { db } = await seed();
    const pages = ["/", "/how-to-read", `/b/queue?run=${DEMO_B_RUN_ID}&tour=1`, `/b/queue?run=${DEMO_B_RUN_ID}&tour=2`, `/b/deal-map?run=${DEMO_B_RUN_ID}&entity=deal:D-037`,
      "/scorecard?tour=3", "/monitor?tour=4", `/b?run=${DEMO_B_RUN_ID}`, "/runs", `/runs/${DEMO_B_RUN_ID}`, `/replay/${DEMO_B_RUN_ID}`, "/approvals", "/review", "/live"];
    const envs: Partial<Env>[] = [{}, { SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: "a-long-test-secret-that-is-not-a-real-production-secret" }];
    for (const extra of envs) {
      for (const p of pages) {
        const r = await handle(new Request(`http://x${p}`), { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", ...extra } as Env, noFetch);
        expect(r.status, `${p} ${JSON.stringify(Object.keys(extra))}`).toBe(200);
        expect(await r.text(), p).not.toMatch(/Something went wrong|Sign in to use the sandbox|Live run refused/);
      }
    }
  });

  it("no wrangler.toml environment sets the exception, and env files stay out of git", () => {
    expect(readFileSync(join(REPO_ROOT, "wrangler.toml"), "utf8")).not.toMatch(/ANONYMOUS_LOCAL/);
    const ignore = readFileSync(join(REPO_ROOT, ".gitignore"), "utf8").split("\n");
    for (const pattern of [".dev.vars", ".dev.vars*", ".env", ".env.*"]) expect(ignore).toContain(pattern);
  });
});

describe("error text on public pages is redacted", () => {
  const raw = "401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key sk-ant-api03-AbCdEf0123456789xyz\"},\"request_id\":\"req_011CaBcDeFgHiJkLmNoP\"} for reviewer ana.lyst@example.com at https://gateway.example/v1/acct?token=s3cr3t";

  it("drops keys, request ids, emails and query strings, and keeps the kind of failure", () => {
    const s = redactError(raw);
    for (const leak of ["sk-ant", "AbCdEf0123456789", "req_011", "ana.lyst@example.com", "s3cr3t"]) expect(s).not.toContain(leak);
    expect(s).toContain("authentication_error");
    expect(s).toContain("https://gateway.example/v1/acct?[query]");
    expect(redactError("x".repeat(500)).length).toBeLessThanOrEqual(300);
    expect(redactError("the run stopped before this deal")).toBe("the run stopped before this deal");
  });

  it("shows the redacted text in the trace, the queue verdict and the run alert", async () => {
    const { db } = await seed();
    await db.prepare("UPDATE entity_runs SET status = 'failed', error = ? WHERE run_id = ? AND entity = 'deal:D-037'").bind(raw, DEMO_B_RUN_ID).run();
    await db.prepare("UPDATE runs SET error = ? WHERE run_id = ?").bind(raw, DEMO_B_RUN_ID).run();
    const pages = [await get(db, `/runs/${DEMO_B_RUN_ID}`), await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal%3AD-037`)];
    for (const html of pages) {
      expect(html).toContain("authentication_error");
      for (const leak of ["sk-ant", "req_011", "ana.lyst@example.com", "s3cr3t"]) expect(html).not.toContain(leak);
    }
  });
});

describe("the sandbox says what happens to typed text, and its spoof example is safe", () => {
  it("states that input is stored and sent to the model, and that a sender is simulated from its address", () => {
    const t = SANDBOX_DISCLOSURE.replace(/<[^>]+>/g, "");
    expect(t).toContain("Use invented details only.");
    expect(t).toContain("stored in the sandbox database under your email and sent to the model");
    expect(t).toContain("nothing here verifies who sent an email");
  });

  it("the saved spoof twist uses only invented .example addresses and is labelled an unknown sender; choosing counsel as the sender simulates counsel", () => {
    const base = bundledWorld();
    const spoof = DEMO_TWISTS.find((t) => t.id === "3")!.input;
    expect(validateInput(base, spoof)).toEqual([]);
    expect(spoof.email!.from_address).toMatch(/@[a-z0-9.-]+\.example$/);
    expect(JSON.stringify(spoof)).not.toMatch(/@(?![a-z0-9.-]+\.example\b)[a-z0-9.-]+\.[a-z]{2,}/i);
    const built = buildSandboxDeal(base, spoof, "D-SBX-AAAAAA");
    expect(addedMailTrust(base, built).map((m) => m.trust)).toEqual(["unknown"]);
    // The same text "from issuer counsel" is trusted as counsel: the sandbox simulates identity from the address.
    const asCounsel = buildSandboxDeal(base, { ...spoof, email: { ...spoof.email!, sender: "issuer_counsel", from_address: "", from_name: "" } }, "D-SBX-AAAAAB");
    expect(addedMailTrust(base, asCounsel).map((m) => m.trust)).not.toContain("unknown");
  });
});

describe("agent monitor spend beyond the 20 newest runs", () => {
  it("keeps the run shown and the recorded total when 20 newer runs exist", async () => {
    const { db } = await seed();
    const pick = (h: string) => [/this run \$[0-9.]+/.exec(h)?.[0], /cost \$[0-9.]+ in total/.exec(h)?.[0]];
    const before = pick(await get(db, `/b?run=${DEMO_B_RUN_ID}`));
    expect(before[0]).not.toBe("this run $0.0000");
    for (let i = 0; i < 20; i++) {
      await db.prepare(`INSERT INTO runs (run_id, trace_id, system, prototype, mode, split, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status)
        VALUES (?, 't', 'B', 'proto-b', 'live', NULL, 'http', '2026-11-30T16:00:00Z', 'x', 'p', 'd', 'm', ?, 'ok')`).bind(`run-newer-${i}`, `2027-01-02T00:00:${String(i).padStart(2, "0")}Z`).run();
    }
    expect(pick(await get(db, `/b?run=${DEMO_B_RUN_ID}`))).toEqual(before);
  });
});

describe("the clause-index check compares content, not only a row count", () => {
  it("refuses a same-count stale seed and an index whose FTS rebuild was skipped", async () => {
    const w = bundledWorld();
    expect(await bIndexSeeded((await seed()).db, w)).toBe(true);
    const stale = (await seed()).db;
    await stale.prepare("UPDATE policy_sections SET text = text || ' (amended)' WHERE rowid = (SELECT MAX(rowid) FROM policy_sections)").run();
    expect(await bIndexSeeded(stale, w)).toBe(false);
    const unsearchable = (await seed()).db;
    await unsearchable.prepare("INSERT INTO policy_sections_fts(policy_sections_fts) VALUES ('delete-all')").run();
    expect(await bIndexSeeded(unsearchable, w)).toBe(false);
  });
});

describe("a live run the page stops waiting for can be found again", () => {
  it("lists recent live runs on /live and keeps the form locked after a timeout or a cut-off request", async () => {
    const { db } = await seed();
    await db.prepare(`INSERT INTO runs (run_id, trace_id, system, prototype, mode, split, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status)
      VALUES ('run-live-recover', 't', 'B', 'proto-b', 'live', NULL, 'http', '2026-11-30T16:00:00Z', 'x', 'p', 'd', 'm', '2027-01-11T17:00:00Z', 'running')`).run();
    const env = { DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "on", DEMO_PASSCODE: "p", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "sk-test" } as Partial<Env>;
    const page = await get(db, "/live", env);
    expect(page).toContain(`id="recent"`);
    expect(page).toContain(`href="/runs/run-live-recover"`);
    expect(page).toContain(`id="live-slow"`);
    expect(page).toContain(LIVE_RECOVERY);
    expect(page).not.toContain("Up to a minute");
    // After 30 s the recovery note shows; a failed or timed-out request never re-enables the controls.
    expect(LIVE_SCRIPT).toContain("30000");
    expect(LIVE_SCRIPT).not.toMatch(/c\.disabled=c\.dataset\.wasDisabled/);
    expect(LIVE_SCRIPT).toContain("this form stays locked");
  });
});

describe("planner replies (frozen planner: regression cases for its current behaviour, documented in README)", () => {
  const base = world.message("msg:M-0022")!; // inbound counterparty mail on D-003
  const asOf = world.manifest.as_of_date;
  const owed = (w: World) => buildPlan(w, "deal:D-003", asOf).checks.find((c) => c.id === "owed_replies");
  const question = { ...base, msg_id: "M-9101", sent_at: "2026-11-25T17:00:00Z", body: "Can you confirm the closing date for the allocation?\n\nCordelia" };

  it("counts any later outbound message as the reply, even one to an unrelated party (known limit)", () => {
    const unrelated = { ...base, msg_id: "M-9102", direction: "outbound" as const, from: "riley.castelmar@clarity.example", from_name: "Riley Castelmar", to: ["someone.else@unrelated.example"], sent_at: "2026-11-26T17:00:00Z", body: "Thanks, noted." };
    const alone = owed(new World({ ...world.data, messages: [...world.data.messages, question] }))!;
    expect(alone.facts.find((f) => f.includes("msg:M-9101"))).toMatch(/no outbound message since/);
    const withUnrelated = owed(new World({ ...world.data, messages: [...world.data.messages, question, unrelated] }))!;
    expect(withUnrelated.facts.find((f) => f.includes("msg:M-9101"))).toMatch(/we have written since/);
  });

  it("counts a question mark in quoted or forwarded text as a question, and copies none of the text into the plan", () => {
    const forwarded = { ...base, msg_id: "M-9103", sent_at: "2026-11-27T17:00:00Z", body: "FYI, see below.\n\n---------- Forwarded message ----------\n> Could you send the signed joinder by Friday?\n\nCordelia" };
    const w = new World({ ...world.data, messages: [...world.data.messages, forwarded] });
    expect(trustOf(w, "msg:M-9103")).not.toBe("internal");
    const check = owed(w)!;
    expect(check.facts.find((f) => f.includes("msg:M-9103"))).toMatch(/asks a question/);
    expect(check.facts.join(" ")).not.toContain("signed joinder");
  });
});

describe("early stopping and automatic skips stay off", () => {
  it("the live agent carries no early-stop setting, and Clef is a shadow that never gates a run", async () => {
    const p = liveB((await seed()).db);
    expect(p.config ?? {}).not.toHaveProperty("early_stop");
    expect(JSON.stringify(p.config ?? {})).not.toMatch(/early|skip/i);
    const toml = readFileSync(join(REPO_ROOT, "wrangler.toml"), "utf8");
    expect(toml).toContain("Clef never gates or skips B");
    expect(toml).not.toMatch(/^\s*(EARLY_STOP|CLEF_GATE|AUTO_SKIP)\s*=/m);
  });
});
