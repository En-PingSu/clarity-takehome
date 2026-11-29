import { describe, expect, it } from "vitest";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { dealVerdict } from "../src/worker/proto-b-pages.js";
import { bundledWorld } from "../src/world/bundled.js";
import { dealDeadline, deadlinePhrase, formatDate, formatDealId, formatDraftLabel, formatEvidenceSource, formatFindingLabel, formatRejectReason, formatStage, formatTimestamp } from "../src/worker/queue-format.js";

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
    const expected = [
      "ROFR really ends Dec 2 (2 business days left); no issuer acknowledgment or written waiver",
      "ROFR really ends Dec 2 (2 business days left); 45 calendar days from 2026-10-19 gives 2026-12-03, 3 business days away; no acknowledgment or written waiver",
      "ROFR really ends Dec 2 (2 business days left); true ROFR end 2026-12-01, 1 business day away; no issuer acknowledgment or written waiver",
    ];
    for (const [i, f] of recorded.entries()) {
      const v = dealVerdict({ findings: [{ severity: "critical", ...f }], deadline: { kind: "rofr_true", date: "2026-12-02" }, asOf });
      expect(v).toBe(expected[i]);
    }
    expect(dealVerdict({ findings: [{ severity: "critical", ...recorded[2] }], deadline: { kind: "rofr", date: "2026-12-01" }, asOf }))
      .toBe("ROFR ends Dec 1 (1 business day left); no issuer acknowledgment or written waiver");
    const t4 = { severity: "critical", issue_type: "T4", rationale: "Company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09." };
    expect(dealVerdict({ findings: [t4], deadline: { kind: "rofr_true", date: "2026-12-09" }, asOf })).toBe("ROFR really ends Dec 9 (7 business days left); ROFR record wrong");
    // Without a corrected ROFR end in the verdict, the rationale is the only place the true date appears.
    expect(dealVerdict({ findings: [t4], deadline: tc("2026-12-04"), asOf }))
      .toBe("Target close Dec 4 (4 business days left); company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09");
    expect(dealVerdict({ findings: [t4], deadline: { kind: "rofr", date: "2026-11-25" }, asOf }))
      .toBe("ROFR ends Nov 25 (overdue); company period ends 2026-11-24 but 10 Business Day investor period runs to 2026-12-09");
  });

  it("states a target close date once when the top rationale restates it (D-013, D-014)", () => {
    // Rationales recorded in run-20261129T020312-d5400a; both deals target close 2026-12-11.
    const recorded = [
      { issue_type: "T3", rationale: "ROFR ended 2026-10-18; 45-day window ends 2026-12-02 (2 business days away). Not closed; target close 2026-12-11 is after the window, so a new notice may be needed." },
      { issue_type: "T6", rationale: "Form TR-1 required by policy 7.2 has no checklist row at closing_docs; target close 2026-12-11." },
    ];
    // Only the clause restating Dec 11 goes; the other urgent facts (D-013's Dec 2 window) stay.
    const verdicts = recorded.map((f) => dealVerdict({ findings: [{ severity: "high", ...f }], deadline: tc("2026-12-11"), asOf }));
    expect(verdicts).toEqual([
      "Target close Dec 11 (9 business days left); ROFR ended 2026-10-18; 45-day window ends 2026-12-02 (2 business days away). Not closed",
      "Target close Dec 11 (9 business days left); form TR-1 required by policy 7.2 has no checklist row at closing_docs",
    ]);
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
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-037"), memory)!, "2026-11-30", true)).toBe("ROFR really ends Dec 9 (7 business days left)");
    // A remembered ROFR end equal to the recorded one is not a correction (D-010's Oct 28).
    expect(dealDeadline(w.deal("deal:D-010"), [{ key: "rofr_true_deadline", value: "2026-10-28" }])).toEqual({ kind: "target_close", date: "2026-12-09" });
    // Without the corrected fact, a post-ROFR deal counts down to its target close.
    expect(deadlinePhrase(dealDeadline(w.deal("deal:D-037"))!, "2026-11-30", true)).toBe("Target close Dec 10 (8 business days left)");
  });
});

describe("approval queue deadline on the rendered page", () => {
  it("renders D-018, a clear deal and D-037 from the recorded run's as-of date", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const page = async (deal: string) => (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:${deal}`), env, noFetch)).text();
    const verdict = (html: string) => /<h3 id="verdict-title">([^<]*)<\/h3>/.exec(html)?.[1] ?? "";
    const html = await page("D-037");
    expect(verdict(html)).toBe("ROFR really ends Dec 9 (7 business days left); no waiver. ROFR still open");
    expect(verdict(await page("D-034"))).toBe("ROFR ends Dec 1 (1 business day left); no issuer acknowledgment or written waiver");
    expect(verdict(await page("D-018"))).toBe("Closed; no issues found");
    for (const deal of ["D-013", "D-014"]) {
      const v = verdict(await page(deal));
      expect(v).toMatch(/^Target close Dec 11 \(9 business days left\); /);
      expect(v).not.toContain("2026-12-11");
    }
    expect(verdict(await page("D-013"))).toContain("45-day window ends 2026-12-02 (2 business days away)");
    expect(verdict(await page("D-010"))).toBe("Target close Dec 9; no issues found");
    expect(html).toContain(">7 business days left</span>");
  });

  it("keeps a multi-clause top finding out of the seeded run's label-only verdicts", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const { results } = await db.prepare("SELECT entity, severity, issue_type, rationale, ts FROM findings WHERE run_id = ? ORDER BY entity, CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, ts").bind(DEMO_B_RUN_ID).all<{ entity: string; issue_type: string; rationale: string | null }>();
    const labels: Record<string, string> = { T1: "Transfer notice", T2: "ROFR deadline near", T3: "Closing window", T4: "ROFR record wrong", T5: "Missing required document", T6: "Missing issuer document", T7: "Follow-up overdue", T8: "Unanswered question", T9: "Issuer rule breach", T10: "STA mismatch", T11: "Terms changed after notice", INJ: "Suspicious instruction" };
    const topByDeal = new Map<string, { issue_type: string; rationale: string | null }>();
    for (const finding of results) if (!topByDeal.has(finding.entity)) topByDeal.set(finding.entity, finding);

    for (const [entity, finding] of topByDeal) {
      if (!finding.rationale?.includes(";")) continue;
      const html = await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=${entity}`), env, noFetch).then((response) => response.text());
      const rendered = /<h3 id="verdict-title">([^<]*)<\/h3>/.exec(html)?.[1] ?? "";
      const [deadline] = rendered.split("; ");
      const label = labels[finding.issue_type];
      const tail = label ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : "";
      expect(rendered).not.toBe(`${deadline}; ${tail}`);
    }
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
    expect(formatTimestamp("2026-11-29T09:09:00Z")).toBe("Nov 29, 2:09 am");
    expect(formatRejectReason("wrong_recipient")).toBe("Wrong recipient");
    expect(formatStage("closing_docs")).toBe("Closing documents");
    expect(formatStage("rofr")).toBe("ROFR");
  });
});
