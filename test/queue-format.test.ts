import { describe, expect, it } from "vitest";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { dealVerdict, filterQueueItems, queueItems } from "../src/worker/proto-b-pages.js";
import { bundledWorld } from "../src/world/bundled.js";
import { dealDeadline, deadlinePhrase, formatDate, formatDealId, formatDraftLabel, formatEvidenceSource, formatFindingLabel, formatRejectReason, formatStage, formatTimestamp, formatWorldDate, worldDateNote } from "../src/worker/queue-format.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };

describe("approval queue verdict", () => {
  // The demo runs are recorded as of Mon 2026-11-30 (data/world/manifest.json), not the wall clock.
  const asOf = "2026-11-30";
  const tc = (date: string) => ({ kind: "target_close" as const, date });

  it("names the most severe finding's issue label, never its rationale, after the deal's clock", () => {
    expect(dealVerdict({
      findings: [
        { severity: "medium", issue_type: "T5", rationale: "The closing checklist is incomplete" },
        { severity: "critical", issue_type: "T2", rationale: "True ROFR end 2026-12-01, 1 business day away; no issuer acknowledgment." },
      ],
      deadline: { kind: "rofr", date: "2026-12-02" },
      asOf,
    })).toBe("ROFR ends Dec 2 (2 business days left); ROFR deadline near and 1 more issue");
  });

  it("keeps a date written in the rationale out of the headline (edited D-037 rationale)", () => {
    // The review's reproduction: the agent's rationale names Dec 14 while code recomputes Dec 9.
    const v = dealVerdict({ findings: [{ severity: "critical", issue_type: "T4", rationale: "Investor period runs to 2026-12-14. Record shows expired." }], deadline: { kind: "rofr_true", date: "2026-12-09", basis: "recomputed" }, asOf });
    expect(v).toBe("Recomputed ROFR deadline Dec 9 (7 business days left); ROFR record wrong");
    expect(v).not.toMatch(/12-14|Dec 14/);
  });

  it("states a proposed date as proposed, a conflict with the code's date, and a hold instead of a countdown", () => {
    const t4 = [{ severity: "critical", issue_type: "T4", rationale: null }];
    expect(dealVerdict({ findings: t4, deadline: { kind: "rofr_true", date: "2026-12-09" }, asOf })).toBe("Proposed ROFR deadline Dec 9 (7 business days left); ROFR record wrong");
    expect(dealVerdict({ findings: t4, deadline: { kind: "closing_window", date: "2026-12-03", conflict: "2026-12-02" }, asOf }))
      .toBe("Proposed closing window end Dec 3 (code recomputes Dec 2: confirm); ROFR record wrong");
    expect(dealVerdict({ findings: [{ severity: "high", issue_type: "T11", rationale: null }], deadline: { kind: "rofr", date: "2026-12-14", hold: "notice may have lapsed: confirm new delivery" }, asOf }))
      .toBe("ROFR ends Dec 14 (notice may have lapsed: confirm new delivery); terms changed after notice");
  });

  it("gives a deal without findings the neutral date, never a countdown or overdue", () => {
    expect(dealVerdict({ findings: [], needsHuman: true, deadline: tc("2026-12-01"), asOf })).toBe("Target close Dec 1; needs a person to review");
    expect(dealVerdict({ findings: [], deadline: tc("2026-11-20"), asOf })).toBe("Target close Nov 20; no issues found");
    expect(dealVerdict({ findings: [], deadline: { kind: "closed", date: null }, asOf })).toBe("Closed; no issues found");
  });

  it("says overdue only for an open finding whose deadline passed as of the run date", () => {
    const findings = [{ severity: "high", issue_type: "T5", rationale: "Joinder missing" }];
    expect(dealVerdict({ findings, deadline: tc("2026-11-27"), asOf })).toMatch(/^Target close Nov 27 \(overdue\); /);
    expect(dealVerdict({ findings, deadline: tc("2026-11-30"), asOf })).toMatch(/^Target close Nov 30 \(due today\); /);
    // Mon -> Tue is one business day, not "due today".
    expect(dealVerdict({ findings, deadline: tc("2026-12-01"), asOf })).toMatch(/^Target close Dec 1 \(1 business day left\); /);
  });
});

describe("approval queue deadline choice", () => {
  const w = bundledWorld();

  it("shows a closed deal (D-018) as Closed with no countdown", () => {
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-018"))!, "2026-11-30", false)).toBe("Closed");
  });

  it("labels a clear deal past ROFR (D-010) with its neutral target close, not its old ROFR date", () => {
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-010"))!, "2026-11-30", false)).toBe("Target close Dec 9");
  });

  it("prefers the corrected ROFR end from memory (D-037) over the recorded one", () => {
    const memory = [{ key: "rofr_true_deadline", value: "2026-12-09 (15 BD company to 2026-11-24, +10 BD investor, policy 3.2/3.3)", verified: true }];
    // Mon Nov 30 -> Wed Dec 9: Dec 1, 2, 3, 4, 7, 8, 9.
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-037"), memory)!, "2026-11-30", true)).toBe("Proposed ROFR deadline Dec 9 (7 business days left)");
    // A remembered ROFR end equal to the recorded one is not a correction (D-010's Oct 28).
    expect(dealDeadline(w.deal("deal:D-010"), [{ key: "rofr_true_deadline", value: "2026-10-28", verified: true }])).toEqual({ kind: "target_close", date: "2026-12-09" });
    // Without the corrected fact, a post-ROFR deal counts down to its target close.
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-037"))!, "2026-11-30", true)).toBe("Target close Dec 10 (8 business days left)");
  });
});

describe("approval queue world date", () => {
  it("formats the synthetic world date with its weekday and year", () => {
    expect(formatWorldDate("2026-11-30")).toBe("Mon 30 Nov 2026");
    expect(formatWorldDate("2026-12-09T08:00:00Z")).toBe("Wed 9 Dec 2026");
    expect(worldDateNote("2026-11-30")).toBe("Synthetic world date: Mon 30 Nov 2026. Deadlines and countdowns are counted from that day, not from today.");
  });

  it("states the world date in the queue header and beside the verdict, apart from the day the run was recorded", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    for (const path of ["/b/queue?tour=1", `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`]) {
      const html = await (await handle(new Request(`http://x${path}`), env, noFetch)).text();
      const head = html.slice(html.indexOf('<header class="head">'), html.indexOf("</header>"));
      expect(head, path).toContain("Synthetic world date: Mon 30 Nov 2026. Deadlines and countdowns are counted from that day, not from today.");
      expect(head, path).toContain("The run itself was recorded Nov 29,");
      const pane = html.slice(html.indexOf('id="queue-verdict"'));
      expect(pane.slice(0, pane.indexOf("</section>")), path).toContain("Synthetic world date: Mon 30 Nov 2026.");
    }
    const fragment = await (await handle(new Request(`http://x/b/queue/deal?run=${DEMO_B_RUN_ID}&entity=deal:D-034`), env, noFetch)).text();
    expect(fragment).toContain("Synthetic world date: Mon 30 Nov 2026.");
  });
});

describe("approval queue deadline on the rendered page", () => {
  const RUN2 = "run-20261129T021151-184a84";
  const seeded = buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a|184a84/.test(r.path)) });
  const env = async (): Promise<Env> => ({ DB: (await seeded).db, DEMO_MODE: "1", LIVE_RUNS: "off" });
  const page = async (deal: string, run = DEMO_B_RUN_ID) => (await handle(new Request(`http://x/b/queue?run=${run}&entity=deal:${deal}`), await env(), noFetch)).text();
  const verdict = (html: string) => /<h3 id="verdict-title">([^<]*)<\/h3>/.exec(html)?.[1] ?? "";
  const rowsOf = async (query: string, run = DEMO_B_RUN_ID) => {
    const html = await (await handle(new Request(`http://x/b/queue?run=${run}${query}`), await env(), noFetch)).text();
    return [...html.matchAll(/<b>(D-\d+)[\s\S]*?<span class="queue-item-detail">([\s\S]*?)<\/span>(?:<span class="queue-item-clef"[\s\S]*?<\/span>)?<\/a>/g)]
      .map((m) => [m[1], m[2].replace(/<[^>]+>/g, "")] as const);
  };

  it("builds each verdict from the deal's clock and the top issue's label, from the recorded run's as-of date", async () => {
    const html = await page("D-037");
    // Policy ISS-05: 15 business days from Nov 2 (skipping Veterans Day) end Nov 24; 10 more (skipping Thanksgiving) end Dec 9.
    expect(verdict(html)).toBe("Recomputed ROFR deadline Dec 9 (7 business days left); ROFR record wrong and 1 more issue; needs a person");
    expect(verdict(await page("D-030"))).toBe("Recomputed ROFR deadline Dec 9 (7 business days left); ROFR record wrong");
    expect(verdict(await page("D-034"))).toBe("ROFR ends Dec 1 (1 business day left); ROFR deadline near and 1 more issue");
    expect(verdict(await page("D-018"))).toBe("Closed; no issues found");
    // D-013's window: ROFR ended Oct 18 + 45 calendar days (ISS-03 §4.1) = Dec 2, the agent's date, so it is recomputed.
    expect(verdict(await page("D-013"))).toBe("Closing window ends Dec 2 (2 business days left); closing window and 1 more issue");
    expect(verdict(await page("D-014"))).toBe("Target close Dec 11 (9 business days left); missing issuer document");
    expect(verdict(await page("D-010"))).toBe("Target close Dec 9; no issues found");
    expect(html).toContain(">7 business days left</span>");
    // The agent's words stay in its finding card, attributed to it.
    expect(html).toContain("The agent's rationale (not checked by code):");
  });

  it("names a run-2 closing window that differs from the code's (D-013: Dec 3 proposed, Dec 2 recomputed)", async () => {
    expect(verdict(await page("D-013", RUN2))).toBe("Proposed closing window end Dec 3 (code recomputes Dec 2: confirm); closing window and 1 more issue");
    expect(await page("D-013", RUN2)).toContain("The policy&#39;s closing window gives Dec 2, not Dec 3: needs confirmation");
  });

  it("holds the clock on a signed waiver among the deal's documents (D-029, DOC-0184)", async () => {
    const html = await page("D-029");
    expect(verdict(html)).toBe("ROFR ends Dec 2 (waiver on file: confirm its effect); no issues found");
    expect(html).toContain("among the deal's documents: DOC-0184 (ROFR waiver dated Nov 25)");
    expect(html).not.toMatch(/D-029[\s\S]{0,400}business days? left/);
  });

  it("holds the clock when terms changed after the notice (D-003, D-031), also when another issue ranks first (D-031, run 2)", async () => {
    expect(verdict(await page("D-003"))).toBe("ROFR ends Dec 31 (notice may have lapsed: confirm new delivery); terms changed after notice");
    expect(verdict(await page("D-031"))).toBe("ROFR ends Dec 14 (notice may have lapsed: confirm new delivery); terms changed after notice and 1 more issue");
    const run2 = await page("D-031", RUN2);
    expect(verdict(run2)).toBe("ROFR ends Dec 14 (notice may have lapsed: confirm new delivery); issuer rule breach and 1 more issue");
    expect(run2).toContain("Notice may have lapsed: the dates below count from the earlier notice");
    for (const run of [DEMO_B_RUN_ID, RUN2]) {
      const rows = await rowsOf("&sort=deadline", run);
      const order = rows.map(([d]) => d);
      // Held deals sort after every dated deal with findings, and show no countdown.
      for (const d of ["D-003", "D-031"]) {
        expect(order.indexOf(d)).toBeGreaterThan(order.indexOf("D-032"));
        expect(rows.find(([x]) => x === d)?.[1]).not.toMatch(/business days? left/);
      }
    }
  });

  it("counts the worklist row and deadline sort down to the same window as the verdict (D-013, D-011, D-027)", async () => {
    const rows = await rowsOf("&sort=deadline");
    const row = (deal: string) => rows.find(([d]) => d === deal)?.[1];
    // Windows the policies give: D-013 and D-027 end Dec 2, D-011 ends Dec 3 (from Mon Nov 30).
    expect(row("D-013")).toBe("Closing window · 2 business days left");
    expect(row("D-027")).toBe("Closing window · 2 business days left");
    expect(row("D-011")).toBe("Closing window · 3 business days left");
    expect(row("D-014")).toBe("Missing issuer document · 9 business days left");
    const order = rows.map(([d]) => d).filter((d) => ["D-013", "D-027", "D-011", "D-014"].includes(d));
    expect(order).toEqual(["D-013", "D-027", "D-011", "D-014"]);
  });

  it("does not let a proposed date move a deal in either sort", async () => {
    const { db } = await seeded;
    const run = await db.prepare("SELECT as_of FROM runs WHERE run_id = ?").bind(DEMO_B_RUN_ID).first<{ as_of: string }>();
    const fact = (value: string) => ({ entity: "deal:D-037", kind: "memory", data: { key: "rofr_true_deadline", value, verified: true } });
    const orders = async (logs: ReturnType<typeof fact>[]) => {
      const items = await queueItems(db, DEMO_B_RUN_ID, run!.as_of, undefined, logs, new Set());
      return [filterQueueItems(items, { sort: "deadline" }), filterQueueItems(items, {})].map((list) => list.map((i) => i.deal).join(","));
    };
    // Dec 1 would put D-037 first, Jan 15 last, if proposals drove the order; Dec 9 is the code's own date.
    const base = await orders([fact("2026-12-09")]);
    expect(await orders([fact("2026-12-01")])).toEqual(base);
    expect(await orders([fact("2027-01-15")])).toEqual(base);
    expect(await orders([fact("2026-02-31")])).toEqual(base);
  });
});

describe("approval queue display labels", () => {
  it("replaces queue codes with readable labels while callers retain raw values for tooltips", () => {
    expect(formatDealId("deal:D-034")).toBe("D-034");
    expect(formatDraftLabel("Hello Samuel,\n\nPlease confirm the ROFR waiver.")).toBe("Draft to Samuel");
    expect(formatDraftLabel("Please confirm the ROFR waiver.")).toBe("Draft follow-up");
    expect(formatFindingLabel(0, 3)).toBe("Finding 1 of 3");
    expect(formatEvidenceSource("msg:M-0243", { from_name: "Samuel Iverholt", sent_at: "2026-11-24T18:20:00Z" })).toBe("Email from Samuel, Nov 24");
    expect(formatEvidenceSource("checklist:D-037")).toBe("Closing checklist");
    expect(formatEvidenceSource("policy:ISS-09")).toBe("Issuer policy ISS-09");
    expect(formatDate("2026-12-01")).toBe("Dec 1");
    expect(formatTimestamp("2026-11-29T09:09:00Z")).toBe("Nov 29, 9:09 am UTC");
    expect(formatRejectReason("wrong_recipient")).toBe("Wrong recipient");
    expect(formatStage("closing_docs")).toBe("Closing documents");
    expect(formatStage("rofr")).toBe("ROFR");
  });
});
