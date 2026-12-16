/**
 * The offline replay (npm run demo:offline, scripts/lib/demo-offline.ts): with the network
 * unavailable it serves the walkthrough from the committed recorded runs, pinned to the
 * submission's run 1, including D-037's handoff, both holdout scorecards and a local mock
 * decision, and it never reaches for the network or a model.
 */
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { NetworkRefused, OFFLINE_TOUR, PREFLIGHT_RECOVERY, nodeRequest, offlineApp, offlineDeps, offlineHtml, preflight, refusingFetch } from "../scripts/lib/demo-offline.js";
import { buildSeedDb } from "../scripts/lib/demo-seed.js";

const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ");
const base = "http://127.0.0.1:8787";

describe("offline replay with the network unavailable", () => {
  const realFetch = globalThis.fetch;
  const attempts: string[] = [];
  let app: Awaited<ReturnType<typeof offlineApp>>;
  const get = async (path: string) => {
    const r = await app.handle(new Request(`${base}${path}`));
    return { status: r.status, html: await r.text() };
  };

  beforeAll(async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      attempts.push(String(input));
      throw new TypeError("network unavailable");
    }) as typeof fetch;
    app = await offlineApp();
  }, 60_000); // building the in-memory seed takes over 10 s when the suite runs in parallel
  afterAll(() => { globalThis.fetch = realFetch; });

  it("serves every walkthrough page, with the run pinned on queue and map links", async () => {
    expect(app.runs).toBe(18);
    for (const t of OFFLINE_TOUR) {
      expect((await get(t.path)).status, t.path).toBe(200);
      if (t.path.startsWith("/b/queue") || t.path.startsWith("/b/deal-map")) expect(t.path).toContain(`run=${DEMO_B_RUN_ID}`);
    }
    expect(attempts).toEqual([]);
  });

  it("opens the tour on run 1 of 3 even without the run in the link", async () => {
    for (const path of ["/b/queue?tour=1", "/b/queue?tour=2", "/b"]) expect(plain((await get(path)).html), path).toContain("run 1 of 3");
    expect(plain((await get("/b/queue?tour=1")).html)).toMatch(/D-034[\s\S]*ROFR ends Dec 1 \(1 business day left\)/);
  });

  it("shows D-037's verified clause, the joinder draft, the compliance referral and the deadline evidence", async () => {
    const html = (await get(`/b/queue?run=${DEMO_B_RUN_ID}&tour=2`)).html;
    const text = plain(html);
    expect(text).toContain("Recomputed ROFR deadline Dec 9 (7 business days left)");
    expect(text).toContain("Quote found word for word in the cited section");
    expect(text).toContain("the Proposed Transferee must sign and deliver a joinder");
    expect(text).toContain("Needs a human");
    expect(text).toContain("compliance should review");
    expect(text).toContain("How the deadline was worked out");
    expect(html).toContain("/approvals/DR-f969506a");
    const map = plain((await get(`/b/deal-map?run=${DEMO_B_RUN_ID}&entity=deal:D-037`)).html);
    expect(map).toContain("Back to this deal in the queue");
  });

  it("shows both holdouts on the scorecard, second first", async () => {
    const text = plain((await get("/scorecard?tour=3")).html);
    const second = text.indexOf("Second holdout (unseen)");
    const first = text.indexOf("First holdout (unseen, pre-registered)");
    expect(second).toBeGreaterThan(-1);
    expect(first).toBeGreaterThan(second);
    expect(text).toMatch(/Second holdout \(unseen\) : 95\.8%/);
    expect(text).toMatch(/First holdout \(unseen, pre-registered\) : 0\.0%/);
  });

  it("records a mock decision on D-037's draft without sign-in, then shows it after reload", async () => {
    // The draft's own card, not the page: "approved · mock outbox (not sent)" is also a status filter option on every queue page.
    const draftCard = async () => {
      const html = (await get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`)).html;
      const start = html.indexOf('id="draft-DR-f969506a"');
      expect(start).toBeGreaterThan(-1);
      return plain(html.slice(start, html.indexOf("</article>", start)));
    };
    expect(await draftCard()).toContain("Awaiting approval");
    const form = new URLSearchParams({ decision: "approve", reviewer: "rehearsal@example.com" });
    const r = await app.handle(new Request(`${base}/approvals/DR-f969506a`, { method: "POST", body: form, headers: { origin: base, "content-type": "application/x-www-form-urlencoded" } }));
    expect(r.status).toBe(200);
    const card = plain(await r.text());
    expect(card).toMatch(/approve recorded \(\S+, mock outbox \S+\)/);
    const after = await draftCard();
    expect(after).toContain("Approved · mock outbox (not sent)");
    expect(after).not.toContain("Awaiting approval");
    expect(attempts).toEqual([]);
  });

  it("keeps live runs and the sandbox off, refusing before any fetch or model client", async () => {
    expect(plain((await get("/")).html)).toContain("Live runs are off.");
    const run = await app.handle(new Request(`${base}/live/run`, { method: "POST", body: new URLSearchParams({ deal: "D-037", passcode: "x", "cf-turnstile-response": "t" }), headers: { origin: base, "content-type": "application/x-www-form-urlencoded" } }));
    expect(run.status).toBe(503);
    expect((await get("/sandbox")).status).not.toBe(500);
    expect(attempts).toEqual([]);
  });

  it("keeps the monitor's Oldest pending age off the page in replay", async () => {
    // The seeded drafts are dated Nov 2026, so the age grows with the calendar; the replay monitor shows only the count.
    const text = plain((await get("/monitor?tour=4")).html);
    expect(text).toContain("Drafts awaiting a human");
    expect(text).not.toContain("Oldest pending");
  });
});

describe("offline replay plumbing", () => {
  it("refuses every outside call", async () => {
    await expect(refusingFetch("https://example.com/")).rejects.toBeInstanceOf(NetworkRefused);
    const deps = offlineDeps();
    await expect(deps.fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify")).rejects.toThrow(/refused/);
    expect(() => deps.modelClient("sk-anything")).toThrow(/model client refused/);
  });

  it("turns a Node request into a fetch Request with its method, headers and form body", async () => {
    const msg = Object.assign(Readable.from([Buffer.from("decision=approve&reviewer=a%40b.c")]), {
      method: "POST", url: "/approvals/DR-1?x=1", headers: { host: "127.0.0.1:9000", origin: "http://127.0.0.1:9000", "content-type": "application/x-www-form-urlencoded" },
    }) as unknown as IncomingMessage;
    const req = await nodeRequest(msg, "127.0.0.1:8787");
    expect(req.method).toBe("POST");
    expect(req.url).toBe("http://127.0.0.1:9000/approvals/DR-1?x=1");
    expect(req.headers.get("origin")).toBe("http://127.0.0.1:9000");
    expect(Object.fromEntries(await req.formData())).toEqual({ decision: "approve", reviewer: "a@b.c" });
    const get = await nodeRequest(Object.assign(Readable.from([]), { method: "GET", url: "/", headers: {} }) as unknown as IncomingMessage, "127.0.0.1:8787");
    expect(get.url).toBe("http://127.0.0.1:8787/");
  });
});

describe("offline replay isolation in the browser", () => {
  let app: Awaited<ReturnType<typeof offlineApp>>;
  beforeAll(async () => { app = await offlineApp(); }, 60_000);

  /** Every reference in a page that would make a browser load from, or navigate to, another host. */
  const externalRefs = (html: string): string[] => {
    const offHost = (u: string) => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(u.trim()) && !/^(?:https?:)?\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(u.trim());
    const attrs = [...html.matchAll(/\b(?:src|href|action|formaction|srcset|poster|data|background)\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1]).filter(offHost);
    const css = [...html.matchAll(/url\(\s*["']?([^"')]+)/gi)].map((m) => m[1]).filter(offHost);
    const imports = [...html.matchAll(/@import\s+(?:url\()?\s*["']?([^"');\s]+)/gi)].map((m) => m[1]).filter(offHost);
    const refresh = [...html.matchAll(/<meta[^>]+http-equiv=["']refresh["'][^>]*>/gi)].map((m) => m[0]);
    return [...attrs, ...css, ...imports, ...refresh];
  };

  it("serves no page that loads from or links to another host, and sends a same-origin-only policy", async () => {
    // Every tour page and every same-origin page linked from them (one hop), plus the side routes.
    const seen = new Set<string>();
    const queue = [...OFFLINE_TOUR.map((t) => t.path), "/how-to-read", "/runs", "/approvals", "/review", "/replay", "/live", "/sandbox"];
    const failures: string[] = [];
    let pages = 0;
    while (queue.length && pages < 160) {
      const path = queue.shift()!;
      if (seen.has(path)) continue;
      seen.add(path);
      const r = await app.handle(new Request(`${base}${path}`));
      const csp = r.headers.get("content-security-policy") ?? "";
      if (!/default-src 'self'/.test(csp) || !/font-src 'self'/.test(csp) || !/form-action 'self'/.test(csp)) failures.push(`${path}: policy ${csp || "missing"}`);
      if (!r.headers.get("content-type")?.startsWith("text/html")) continue;
      pages++;
      const html = await r.text();
      for (const ref of externalRefs(html)) failures.push(`${path}: ${ref}`);
      if (seen.size <= OFFLINE_TOUR.length + 7) {
        for (const m of html.matchAll(/href="(\/[^"#]*)"/g)) {
          const link = m[1].replaceAll("&amp;", "&");
          if (!seen.has(link) && !/\.(?:json|csv|txt)(?:\?|$)|^\/api\//.test(link)) queue.push(link);
        }
      }
    }
    expect(pages).toBeGreaterThan(20);
    expect(failures).toEqual([]);
  }, 120_000); // crawls 20+ rendered pages

  it("drops web-font links and turns links to other sites into plain text", () => {
    const html = offlineHtml('<head><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><link rel="stylesheet" href="/app.css"></head><a href="https://github.com/x/y" target="_blank">Clef doc</a> <a href="/b/queue">queue</a>');
    expect(html).not.toContain("googleapis");
    expect(html).toContain('<link rel="stylesheet" href="/app.css">');
    expect(html).toContain('<span class="offline-link" title="External link, off in the offline replay: https://github.com/x/y">Clef doc</span>');
    expect(html).toContain('<a href="/b/queue">queue</a>');
  });
});

describe("offline replay preflight", () => {
  it("finds nothing missing in the committed results", async () => {
    expect((await offlineApp()).problems).toEqual([]);
  });

  it("warns when the visible-test scorecard lost the Deal Monitor agent's column, as after npm run setup", async () => {
    const { db } = await buildSeedDb();
    const baselineOnly = JSON.stringify({ columns: [{ system: "baseline" }] });
    const stale = { prepare: (sql: string) => ({ bind: (...v: unknown[]) => ({
      first: async <T>() => (/FROM scorecards/.test(sql) && v[0] === "ts-visible-test" ? { json: baselineOnly } : await db.prepare(sql).bind(...v).first<T>()) as T | null,
    }) }) };
    expect(await preflight(stale)).toEqual(["The visible-test scorecard (eval/scorecards/ts-visible-test.json) has no Deal Monitor agent column (it shows baseline)."]);
    expect(PREFLIGHT_RECOVERY).toContain("git checkout -- eval/scorecards eval/holdout");
  });
});
