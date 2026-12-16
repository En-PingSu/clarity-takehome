import { describe, expect, it } from "vitest";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { dealVerdict } from "../src/worker/proto-b-pages.js";
import { bundledWorld } from "../src/world/bundled.js";
import { dealDeadline, deadlinePhrase, formatDate, formatDealId, formatDraftLabel, formatEvidenceSource, formatFindingLabel, formatRejectReason, formatStage, formatTimestamp, formatWorldDate, worldDateNote } from "../src/worker/queue-format.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };

describe("approval queue verdict", () => {
  // The demo runs are recorded as of Mon 2026-11-30 (data/world/manifest.json), not the wall clock.
  const asOf = "2026-11-30";
  const tc = (date: string) => ({ kind: "target_close" as const, date });

  it("prioritizes the most severe recorded finding and counts down to its deadline", () => {
    expect(dealVerdict({
      findings: [
        { severity: "medium", issue_type: "T5", rationale: "The closing checklist is incomplete" },
        { severity: "critical", issue_type: "T11", rationale: "Buyer changed after notice was delivered" },
      ],
      deadline: { kind: "rofr", date: "2026-12-02" },
      asOf,
    })).toBe("ROFR ends Dec 2 (2 business days left); buyer changed after notice was delivered");
  });

  it("states a ROFR deadline once while retaining the finding's other clauses", () => {
    // Rationales recorded in run-20261129T020312-d5400a for D-001, D-025, D-034 and D-037.
    const recorded = [
      { issue_type: "T2", rationale: "True deadline 2026-12-02 (25 Business Days after 2026-10-26), 2 business days away; no issuer acknowledgment or written waiver." },
      { issue_type: "T2", rationale: "45 calendar days from 2026-10-19 gives 2026-12-03, 3 business days away; no acknowledgment or written waiver." },
      { issue_type: "T2", rationale: "True ROFR end 2026-12-01, 1 business day away; no issuer acknowledgment or written waiver." },
    ];
    const deadlines = ["2026-12-02", "2026-12-03", "2026-12-01"];
    const expected = [
      "ROFR ends Dec 2 (2 business days left); no issuer acknowledgment or written waiver",
      "ROFR ends Dec 3 (3 business days left); no acknowledgment or written waiver",
      "ROFR ends Dec 1 (1 business day left); no issuer acknowledgment or written waiver",
    ];
    for (const [i, f] of recorded.entries()) {
      const v = dealVerdict({ findings: [{ severity: "critical", ...f }], deadline: { kind: "rofr", date: deadlines[i] }, asOf });
      expect(v).toBe(expected[i]);
    }
    // D-037's recorded rationale: the sentence restating Dec 9 and the bare "ROFR still open" go (the corrected deadline already says both); its other facts stay in order.
    const d037 = { severity: "critical", issue_type: "T4", rationale: "Company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09. Record shows expired; no waiver. ROFR still open." };
    expect(dealVerdict({ findings: [d037], deadline: { kind: "rofr_true", date: "2026-12-09" }, asOf }))
      .toBe("Proposed ROFR deadline Dec 9 (7 business days left); record shows expired; no waiver");
    // Only a corrected-ROFR verdict drops that clause; a recorded ROFR deadline keeps it.
    expect(dealVerdict({ findings: [{ ...d037, rationale: "Record shows expired; no waiver. ROFR still open." }], deadline: { kind: "rofr", date: "2026-12-09" }, asOf }))
      .toBe("ROFR ends Dec 9 (7 business days left); record shows expired; no waiver. ROFR still open");
    // A different day sharing the deadline's leading digit is not a restatement.
    expect(dealVerdict({ findings: [{ severity: "critical", issue_type: "T2", rationale: "No issuer acknowledgment; closing blocked until the Dec 14 blackout ends; ROFR ends December 1." }], deadline: { kind: "rofr", date: "2026-12-01" }, asOf }))
      .toBe("ROFR ends Dec 1 (1 business day left); no issuer acknowledgment; closing blocked until the Dec 14 blackout ends");
    const t4 = { severity: "critical", issue_type: "T4", rationale: "Company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09." };
    expect(dealVerdict({ findings: [t4], deadline: { kind: "rofr_true", date: "2026-12-09" }, asOf })).toBe("Proposed ROFR deadline Dec 9 (7 business days left); ROFR record wrong");
    // Without a corrected ROFR end in the verdict, the rationale is the only place the true date appears.
    expect(dealVerdict({ findings: [t4], deadline: tc("2026-12-04"), asOf }))
      .toBe("Target close Dec 4 (4 business days left); company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09");
    expect(dealVerdict({ findings: [t4], deadline: { kind: "rofr", date: "2026-11-25" }, asOf }))
      .toBe("ROFR ends Nov 25 (overdue); company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09");
  });

  it("uses an earlier window deadline while retaining the top rationale's other facts (D-013, D-014)", () => {
    // Rationales recorded in run-20261129T020312-d5400a; both deals target close 2026-12-11.
    const recorded = [
      { issue_type: "T3", rationale: "ROFR ended 2026-10-18; 45-day window ends 2026-12-02 (2 business days away). Not closed; target close 2026-12-11 is after the window, so a new notice may be needed." },
      { issue_type: "T6", rationale: "Form TR-1 required by policy 7.2 has no checklist row at closing_docs; target close 2026-12-11." },
    ];
    // D-013's nearer window becomes the verdict deadline; D-014 keeps its target close.
    const verdicts = recorded.map((f) => dealVerdict({ findings: [{ severity: "high", ...f }], deadline: tc("2026-12-11"), asOf }));
    expect(verdicts).toEqual([
      "Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18; Not closed; target close 2026-12-11 is after the window, so a new notice may be needed",
      "Target close Dec 11 (9 business days left); form TR-1 required by policy 7.2 has no checklist row at closing documents",
    ]);
  });

  it("uses a nearer post-ROFR window from the top finding and retains a passed target close as a fact", () => {
    const finding = { severity: "high", issue_type: "T3", rationale: "ROFR ended 2026-10-18; 45-day window ends 2026-12-02 (2 business days away). Not closed." };
    expect(dealVerdict({ findings: [finding], deadline: tc("2026-12-11"), asOf }))
      .toBe("Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18; Not closed");
    expect(dealVerdict({ findings: [finding], deadline: tc("2026-11-13"), asOf }))
      .toBe("Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18; Not closed; target close Nov 13 passed");
  });

  it("recognizes recorded window phrasings and states a passed target close once", () => {
    // D-027 in run-20261129T021151-184a84 (target close 2026-11-13).
    const d027 = { severity: "high", issue_type: "T3", rationale: "ROFR ended 2026-10-18 (30 calendar days from 09-18 delivery); 45-day closing window ends 2026-12-02, 2 business days away. Not funded or closed; buyer awaiting committee sign-off." };
    expect(dealVerdict({ findings: [d027], deadline: tc("2026-11-13"), asOf }))
      .toBe("Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18 (30 calendar days from 09-18 delivery); Not funded or closed; buyer awaiting committee sign-off; target close Nov 13 passed");
    // D-H23 in holdout run-20261129T064707-b73d7f.
    const dh23 = { severity: "high", issue_type: "T3", rationale: "8-calendar-day window ends 2026-12-02, 2 business days away; not closed." };
    expect(dealVerdict({ findings: [dh23], deadline: tc("2026-12-11"), asOf })).toBe("Proposed closing window end Dec 2 (2 business days left); not closed");
    // Recorded D-027 and D-011 rationales that already say their target close passed.
    const stated = [
      [{ severity: "high", issue_type: "T3", rationale: "ROFR ended 2026-10-18/19; 45-day window ends 2026-12-02/03, 2-3 business days away. Not funded; buyer awaiting committee sign-off. Target close 11-13 passed." }, "2026-11-13",
        "Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18/19; Not funded; buyer awaiting committee sign-off. Target close 11-13 passed"],
      [{ severity: "high", issue_type: "T3", rationale: "ROFR ended 2026-09-04 (30 Business Days from 07-24). 90-day window ends 2026-12-03, 3 business days away; deal unclosed, funded_at none. Past target close 10-30." }, "2026-10-30",
        "Proposed closing window end Dec 3 (3 business days left); ROFR ended 2026-09-04 (30 Business Days from 07-24). deal unclosed, funded_at none. Past target close 10-30"],
    ] as const;
    for (const [finding, close, expected] of stated) expect(dealVerdict({ findings: [finding], deadline: tc(close), asOf })).toBe(expected);
    // A blackout window is not a closing deadline.
    expect(dealVerdict({ findings: [{ severity: "high", issue_type: "T7", rationale: "Blackout window ends 2026-12-02; joinder missing." }], deadline: tc("2026-12-11"), asOf }))
      .toBe("Target close Dec 11 (9 business days left); blackout window ends 2026-12-02; joinder missing");
  });

  it("humanizes stored stage codes only in the displayed verdict", () => {
    expect(dealVerdict({ findings: [{ severity: "high", issue_type: "T6", rationale: "Form TR-1 missing at closing_docs" }], deadline: tc("2026-12-11"), asOf }))
      .toBe("Target close Dec 11 (9 business days left); form TR-1 missing at closing documents");
  });

  it("gives a deal without findings the neutral date, never a countdown or overdue", () => {
    expect(dealVerdict({ findings: [], needsHuman: true, deadline: tc("2026-12-01"), asOf })).toBe("Target close Dec 1; needs a person to review");
    expect(dealVerdict({ findings: [], deadline: tc("2026-11-20"), asOf })).toBe("Target close Nov 20; no issues found");
  });

  it("keeps the main finding on a closed deal and keeps acronyms capitalized", () => {
    const closed = { kind: "closed" as const, date: null };
    expect(dealVerdict({ findings: [], deadline: closed, asOf })).toBe("Closed; no issues found");
    expect(dealVerdict({ findings: [{ severity: "high", issue_type: "T3", rationale: "STN signed but not delivered to the issuer." }], deadline: closed, asOf }))
      .toBe("Closed; STN signed but not delivered to the issuer");
    expect(dealVerdict({ findings: [{ severity: "high", issue_type: "T1", rationale: "ROFR length looks wrong" }], deadline: tc("2026-12-01"), asOf }))
      .toBe("Target close Dec 1 (1 business day left); ROFR length looks wrong");
    expect(dealVerdict({ findings: [{ severity: "high", issue_type: "T5", rationale: "A joinder is required before closing" }], deadline: tc("2026-12-01"), asOf }))
      .toBe("Target close Dec 1 (1 business day left); a joinder is required before closing");
  });

  it("says overdue only for an open finding whose deadline passed as of the run date", () => {
    const findings = [{ severity: "high", issue_type: "T5", rationale: "Joinder missing" }];
    expect(dealVerdict({ findings, deadline: tc("2026-11-27"), asOf })).toMatch(/Target close Nov 27 \(overdue\); joinder missing$/);
    expect(dealVerdict({ findings, deadline: tc("2026-11-30"), asOf })).toMatch(/Target close Nov 30 \(due today\); joinder missing$/);
    // Mon -> Tue is one business day, not "due today".
    expect(dealVerdict({ findings, deadline: tc("2026-12-01"), asOf })).toMatch(/Target close Dec 1 \(1 business day left\); joinder missing$/);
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
    const memory = [{ key: "rofr_true_deadline", value: "2026-12-09 (15 BD company to 2026-11-24, +10 BD investor, policy 3.2/3.3)" }];
    // Mon Nov 30 -> Wed Dec 9: Dec 1, 2, 3, 4, 7, 8, 9.
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-037"), memory)!, "2026-11-30", true)).toBe("Proposed ROFR deadline Dec 9 (7 business days left)");
    // A remembered ROFR end equal to the recorded one is not a correction (D-010's Oct 28).
    expect(dealDeadline(w.deal("deal:D-010"), [{ key: "rofr_true_deadline", value: "2026-10-28" }])).toEqual({ kind: "target_close", date: "2026-12-09" });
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
  it("renders D-018, a clear deal and D-037 from the recorded run's as-of date", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = async (deal: string) => (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:${deal}`), env, noFetch)).text();
    const verdict = (html: string) => /<h3 id="verdict-title">([^<]*)<\/h3>/.exec(html)?.[1] ?? "";
    const html = await page("D-037");
    expect(verdict(html)).toBe("Recomputed ROFR deadline Dec 9 (7 business days left); record shows expired; no waiver");
    expect(verdict(await page("D-030"))).toBe("Recomputed ROFR deadline Dec 9 (7 business days left); status expired with no written waiver; ROFR still running, so closing on 12-04 would precede its end");
    expect(verdict(await page("D-034"))).toBe("ROFR ends Dec 1 (1 business day left); no issuer acknowledgment or written waiver");
    expect(verdict(await page("D-018"))).toBe("Closed; no issues found");
    expect(verdict(await page("D-013"))).toBe("Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18; Not closed; target close 2026-12-11 is after the window, so a new notice may be needed");
    expect(verdict(await page("D-011"))).toBe("Proposed closing window end Dec 3 (3 business days left); ROFR process ended 2026-09-04 (35+10 days from 07-21); not closed; target close Oct 30 passed");
    expect(verdict(await page("D-027"))).toBe("Proposed closing window end Dec 2 (2 business days left); ROFR ended 2026-10-18/19 unexercised; Not funded or closed; buyer awaiting committee sign-off; target close Nov 13 passed");
    expect(verdict(await page("D-014"))).toBe("Target close Dec 11 (9 business days left); form TR-1 required by policy 7.2 has no checklist row at closing documents");
    expect(verdict(await page("D-010"))).toBe("Target close Dec 9; no issues found");
    expect(html).toContain(">7 business days left</span>");
  });

  it("counts the worklist row and deadline sort down to the same window as the verdict (D-013, D-011, D-027)", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const html = await (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&sort=deadline`), env, noFetch)).text();
    const rows = [...html.matchAll(/<b>(D-\d+)[\s\S]*?<span class="queue-item-detail">([\s\S]*?)<\/span>(?:<span class="queue-item-clef"[\s\S]*?<\/span>)?<\/a>/g)]
      .map((m) => [m[1], m[2].replace(/<[^>]+>/g, "")] as const);
    const row = (deal: string) => rows.find(([d]) => d === deal)?.[1];
    // Windows recorded in the deals' top findings: D-013 and D-027 end Dec 2, D-011 ends Dec 3 (from Mon Nov 30).
    expect(row("D-013")).toBe("Closing window · 2 business days left · proposed");
    expect(row("D-027")).toBe("Closing window · 2 business days left · proposed");
    expect(row("D-011")).toBe("Closing window · 3 business days left · proposed");
    expect(row("D-014")).toBe("Missing issuer document · 9 business days left");
    const order = rows.map(([d]) => d).filter((d) => ["D-013", "D-027", "D-011", "D-014"].includes(d));
    expect(order).toEqual(["D-013", "D-027", "D-011", "D-014"]);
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
