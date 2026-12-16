/**
 * The queue's deadline evidence (src/worker/deadline-check.ts, deadlineEvidence in proto-b-pages.ts):
 * both ROFR periods recomputed from the record and the policy text, agent-supplied dates labelled
 * proposed unless that recomputation agrees with nothing left to confirm, superseded and unverified
 * memory never driving the deadline, and zero business days kept as zero.
 */
import { describe, expect, it } from "vitest";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { bundledWorld } from "../src/world/bundled.js";
import { confirmedEnd, dealClock, rofrCheck, type DealClock } from "../src/worker/deadline-check.js";
import { deadlineEvidence } from "../src/worker/proto-b-pages.js";
import { dealDeadline, deadlineCountdown, deadlinePhrase, proposedRofrEnd, rejectedRofrReason } from "../src/worker/queue-format.js";

const w = bundledWorld();
const text = (doc: string, section: string) => w.sectionText(doc, section);
const d037 = w.deal("deal:D-037")!;
const check037 = () => rofrCheck(d037, "policy:ISS-04", text)!;
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&ldquo;|&rdquo;/g, '"').replace(/\s+/g, " ");
const label = (id: string) => id;

describe("ROFR recomputation from the record and the policy", () => {
  it("recomputes both of D-037's business-day periods and names the holidays they skip", () => {
    const c = check037();
    // Sent Mon Nov 2. 15 business days skip Veterans Day (Wed Nov 11): Nov 24. 10 more skip Thanksgiving (Thu Nov 26): Dec 9.
    expect(c.company).toMatchObject({ section: "3.2", days: 15, day_type: "business", from: "2026-11-02", end: "2026-11-24", skipped: [{ date: "2026-11-11", name: "Veterans Day" }] });
    expect(c.investor).toMatchObject({ section: "3.3", days: 10, day_type: "business", from: "2026-11-24", end: "2026-12-09", skipped: [{ date: "2026-11-26", name: "Thanksgiving Day" }] });
    expect(c.company!.quote).toBe(w.policy("policy:ISS-04")!.sections.find((s) => s.section === "3.2")!.text);
    expect(c.end).toBe("2026-12-09");
    expect(c.recorded).toBe("2026-11-24");
    expect(c.confirm).toEqual([]);
    expect(confirmedEnd(c)).toBe("2026-12-09");
  });

  it("counts calendar-day periods without skipping weekends or holidays", () => {
    const deal = { issuer_id: "x", stn_sent_at: "2026-11-02", issuer_ack_at: "2026-11-03" };
    const policy = (s32: string, s33: string) => (_: string, section: string) => section === "3.2" ? `3.2 Company ROFR period\n${s32}` : section === "3.3" ? `3.3 Investor secondary right\n${s33}` : null;
    const c = rofrCheck(deal, "policy:X", policy(
      "The Company may exercise its right of first refusal by written notice to the stockholder within 20 calendar days after delivery of a complete Transfer Notice (the \"Company ROFR Period\").",
      "If the Company does not exercise its right in full, each Major Investor has a secondary right of first refusal over the remaining shares, exercisable within 15 calendar days after the end of the Company ROFR Period (the \"Investor ROFR Period\")."))!;
    expect(c.company).toMatchObject({ day_type: "calendar", end: "2026-11-22", skipped: [] });
    expect(c.investor).toMatchObject({ day_type: "calendar", end: "2026-12-07", skipped: [] });
    expect(c.end).toBe("2026-12-07");
  });

  it("ends at the company period when the policy reserves the investor right", () => {
    const d001 = w.deal("deal:D-001")!; // ISS-07: 25 business days, investor right reserved
    const c = rofrCheck(d001, w.issuer(d001.issuer_id)!.policy_doc_id, text)!;
    expect(c.investor).toBeNull();
    expect(c.end).toBe(c.company!.end);
  });

  it("asks a person to confirm a missing delivery receipt, a written waiver, a missing notice or an unreadable period", () => {
    expect(rofrCheck({ ...d037, issuer_ack_at: null }, "policy:ISS-04", text)!.confirm).toEqual(["The record has no issuer acknowledgment: confirm the notice was delivered and when."]);
    expect(confirmedEnd(rofrCheck({ ...d037, issuer_ack_at: null }, "policy:ISS-04", text))).toBeNull();
    const waived = rofrCheck({ ...d037, waiver_doc_id: "DOC-9999" }, "policy:ISS-04", text)!;
    expect(waived.end).toBe("2026-12-09");
    expect(waived.confirm).toEqual(["A written waiver is linked in the record (DOC-9999): the ROFR process may have ended early."]);
    expect(confirmedEnd(waived)).toBeNull();
    const unsent = rofrCheck({ ...d037, stn_sent_at: null }, "policy:ISS-04", text)!;
    expect(unsent.end).toBeNull();
    expect(unsent.company).toBeNull();
    const vague = rofrCheck(d037, "policy:ISS-04", (doc, s) => s === "3.2" ? "3.2 Company ROFR period\nThe Company has a reasonable time to decide." : text(doc, s))!;
    expect(vague.end).toBeNull();
    expect(vague.confirm[0]).toMatch(/section 3\.2\) is not stated in the expected form/);
    expect(rofrCheck(d037, null, text)).toBeNull();
  });
});

describe("the queue's deadline label", () => {
  const mem = (value: string, verified = true, trust = "system") => ({ key: "rofr_true_deadline", value, verified, trust, source_id: "policy:ISS-04" });

  it("labels an agent's ROFR date proposed unless code recomputes the same date with nothing to confirm", () => {
    const asOf = "2026-11-30";
    expect(deadlinePhrase(dealDeadline(d037, [mem("2026-12-09 (15 BD + 10 BD)")], confirmedEnd(check037()))!, asOf, true)).toBe("Recomputed ROFR deadline Dec 9 (7 business days left)");
    expect(deadlinePhrase(dealDeadline(d037, [mem("2026-12-09")])!, asOf, true)).toBe("Proposed ROFR deadline Dec 9 (7 business days left)");
    // No delivery receipt: the same arithmetic, but the date stays proposed.
    const noAck = rofrCheck({ ...d037, issuer_ack_at: null }, "policy:ISS-04", text);
    expect(deadlinePhrase(dealDeadline(d037, [mem("2026-12-09")], confirmedEnd(noAck))!, asOf, true)).toBe("Proposed ROFR deadline Dec 9 (7 business days left)");
    // Wrong arithmetic behind a word-for-word quote: still only proposed, and the countdown row says so.
    const wrong = dealDeadline(d037, [mem("2026-12-14")], confirmedEnd(check037()))!;
    expect(wrong).toEqual({ kind: "rofr_true", date: "2026-12-14", basis: "proposed" });
    expect(deadlineCountdown(wrong, asOf, true)).toBe("10 business days left · proposed");
    expect(deadlineCountdown(dealDeadline(d037, [mem("2026-12-09")], "2026-12-09")!, asOf, true)).toBe("7 business days left");
  });

  it("uses the last recorded value, and never an unverified one", () => {
    // Memory replaces a fact by key: the later verified Dec 9 supersedes an earlier unverified Dec 14.
    expect(proposedRofrEnd([mem("2026-12-14", false, "counterparty"), mem("2026-12-09")])).toBe("2026-12-09");
    expect(dealDeadline(d037, [mem("2026-12-14", false, "counterparty"), mem("2026-12-09")])?.date).toBe("2026-12-09");
    expect(dealDeadline(d037, [mem("2026-12-14"), mem("2026-12-09")])?.date).toBe("2026-12-09");
    // The latest value is unverified: it never becomes the deadline; the record's date stands.
    expect(proposedRofrEnd([mem("2026-12-09"), mem("2026-12-14", false, "counterparty")])).toBeNull();
    expect(dealDeadline(d037, [mem("2026-12-09"), mem("2026-12-14", false, "counterparty")])).toEqual({ kind: "target_close", date: "2026-12-10" });
  });

  it("keeps zero business days at zero and still marks today and the past", () => {
    const rofr = (date: string) => ({ kind: "rofr" as const, date });
    // Fri Dec 4 -> Sat Dec 5: no business day in between.
    expect(deadlinePhrase(rofr("2026-12-05"), "2026-12-04", true)).toBe("ROFR ends Dec 5 (0 business days left)");
    expect(deadlineCountdown(rofr("2026-12-05"), "2026-12-04", true)).toBe("0 business days left");
    // Wed Nov 25 -> Thu Nov 26 (Thanksgiving): zero; Wed Nov 25 -> Fri Nov 27: one.
    expect(deadlinePhrase(rofr("2026-11-26"), "2026-11-25", true)).toBe("ROFR ends Nov 26 (0 business days left)");
    expect(deadlinePhrase(rofr("2026-11-27"), "2026-11-25", true)).toBe("ROFR ends Nov 27 (1 business day left)");
    // Fri Dec 4 -> Mon Dec 7: one.
    expect(deadlineCountdown(rofr("2026-12-07"), "2026-12-04", true)).toBe("1 business day left");
    expect(deadlinePhrase(rofr("2026-12-04"), "2026-12-04", true)).toBe("ROFR ends Dec 4 (due today)");
    expect(deadlinePhrase(rofr("2026-12-03"), "2026-12-04", true)).toBe("ROFR ends Dec 3 (overdue)");
    expect(deadlineCountdown({ kind: "rofr_true", date: "2026-12-05", basis: "proposed" }, "2026-12-04", true)).toBe("0 business days left · proposed");
  });
});

describe("the deadline evidence panel", () => {
  it("shows both periods, the holidays, the waiver position and the policy wording for D-037", async () => {
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) });
    const env: Env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off" };
    const html = await (await handle(new Request(`http://x/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`), env)).text();
    const panel = plain(/<details class="panel deadline-evidence">[\s\S]*?<\/details>/.exec(html)?.[0] ?? "");
    expect(panel).toContain("The policy arithmetic from the recorded notice gives the same date");
    expect(panel).toContain("Shown : Dec 9, from the agent's deal memory (rofr_true_deadline).".replace("agent's", "agent&#39;s"));
    expect(panel).toContain("Transfer notice : sent Nov 2 (deal record); issuer acknowledgment Nov 3.");
    expect(panel).toContain("Company period (§3.2) : 15 business days after the notice sent Nov 2 → ends Nov 24 ; skips Veterans Day (Nov 11).");
    expect(panel).toContain("Investor period (§3.3) : 10 business days after the company period ending Nov 24 → ends Dec 9 ; skips Thanksgiving Day (Nov 26).");
    expect(panel).toContain("within 10 Business Days after the end of the Company ROFR Period");
    expect(panel).toContain("Written waiver : none linked in the record; none among the deal's documents.");
    expect(panel).toContain("Recorded ROFR end : Nov 24 (deal record).");
    expect(panel).toContain("A later change of price, size or buyer restarts the periods");
    // The tour's D-034 (recorded date, no issuer acknowledgment) asks for confirmation.
    const d034 = plain(/<details class="panel deadline-evidence">[\s\S]*?<\/details>/.exec(await (await handle(new Request("http://x/b/queue?tour=1"), env)).text())?.[0] ?? "");
    expect(d034).toContain("gives the same date; points to confirm");
    expect(d034).toContain("The record has no issuer acknowledgment");
  });


  const clock037 = (memory: Record<string, unknown>[], findings: { issue_type: string; rationale: string | null }[] = []) =>
    dealClock({ deal: d037, policyId: "policy:ISS-04", sectionText: text, memory, findings, asOf: "2026-11-30" });

  it("names a wrong proposed date, orders by the code's date, and lists values it did not use with the reason", () => {
    const wrong = clock037([{ key: "rofr_true_deadline", value: "2026-12-14", verified: true }]);
    expect(wrong.shown).toEqual({ kind: "rofr_true", date: "2026-12-14", basis: "proposed", conflict: "2026-12-09" });
    expect(wrong.sort_date).toBe("2026-12-09");
    const panel = plain(deadlineEvidence(wrong, [], label));
    expect(panel).toContain("The policy arithmetic from the recorded notice gives Dec 9, not Dec 14: needs confirmation");
    expect(panel).toContain("Queue order uses : Dec 9, the date code supports, not the proposed one.");
    const memory = [
      { key: "rofr_true_deadline", value: "2026-12-14", verified: false, trust: "counterparty", source_id: "msg:M-1" },
      { key: "rofr_true_deadline", value: "2026-12-09", verified: true, trust: "system", source_id: "policy:ISS-04" },
    ];
    expect(plain(deadlineEvidence(clock037(memory), memory, label))).toContain('Not used (superseded by a later value): "2026-12-14" from msg:M-1, trust counterparty.');
    const lastUnverified = [memory[1], { ...memory[0] }];
    const fallback = plain(deadlineEvidence(clock037(lastUnverified), lastUnverified, label));
    expect(fallback).toContain("Shown : Dec 10, from the deal record (target_close_date).");
    expect(fallback).toContain('Not used (unverified): "2026-12-14"');
    for (const [value, verified, why] of [["2026-02-31", true, "not a real calendar date"], ["2026-12-09", undefined, "no verification flag"], ["about Dec 9", true, "no leading date"]] as const) {
      const m = [{ key: "rofr_true_deadline", value, ...(verified === undefined ? {} : { verified }) }];
      expect(rejectedRofrReason(m[0])).toBe(why);
      expect(plain(deadlineEvidence(clock037(m), m, label))).toContain(`Not used (${why})`);
    }
    expect(deadlineEvidence({ ...wrong, shown: { kind: "closed", date: null } }, [], label)).toBe("");
  });

  it("states what is missing when it cannot recompute: no notice date, an unreadable section, no policy", () => {
    const shownRofr = { kind: "rofr" as const, date: "2026-11-24" };
    const base = (check: ReturnType<typeof rofrCheck>): DealClock => ({ shown: shownRofr, sort_date: shownRofr.date, underlying: null, check, window: null, open_types: [] });
    const unsent = plain(deadlineEvidence(base(rofrCheck({ ...d037, stn_sent_at: null }, "policy:ISS-04", text)), [], label));
    expect(unsent).toContain("Not recomputed: an input is missing (below)");
    expect(unsent).toContain("Transfer notice : sent no date");
    expect(unsent).toContain("Not recomputed: the calculation stopped at the missing input listed above.");
    expect(unsent).not.toContain("Recomputed in code");
    const vague = plain(deadlineEvidence(base(rofrCheck(d037, "policy:ISS-04", (doc, s) => s === "3.3" ? "3.3 Investor secondary right\nInvestors may also buy." : text(doc, s))), [], label));
    expect(vague).toContain("Not recomputed: an input is missing (below)");
    expect(vague).toMatch(/section 3\.3\) is not stated in the expected form/);
    expect(vague).toContain("Recomputed in code from policy:ISS-04 §3.2 only");
    const noPolicy = plain(deadlineEvidence(base(null), [], label));
    expect(noPolicy).toContain("From the deal record; no issuer policy to recompute it from");
    expect(noPolicy).toContain("Not recomputed: the deal's issuer has no policy to recompute it from.".replace("deal's", "deal&#39;s"));
    const window = plain(deadlineEvidence({ shown: { kind: "closing_window", date: "2026-12-02" }, sort_date: null, underlying: null, check: null, window: null, open_types: [] }, [], label));
    expect(window).toContain("Proposed by the agent; code could not compute the window");
  });
});

describe("the deal's clock", () => {
  const clockOf = (id: string, findings: { issue_type: string; rationale: string | null }[] = [], memory: Record<string, unknown>[] = []) => {
    const deal = w.deal(`deal:${id}`)!;
    return dealClock({ deal, policyId: w.issuer(deal.issuer_id)?.policy_doc_id, sectionText: text, documents: w.documentsOf(deal.deal_id), memory, findings, asOf: "2026-11-30" });
  };

  it("holds the countdown for a signed ROFR waiver among the deal's documents (D-029)", () => {
    const c = clockOf("D-029");
    expect(c.check!.waiver_docs).toEqual([{ doc_id: "DOC-0184", date: "2026-11-25" }]);
    expect(confirmedEnd(c.check)).toBeNull();
    expect(c.shown).toMatchObject({ kind: "rofr", date: "2026-12-02", hold: "waiver on file: confirm its effect" });
    expect(c.sort_date).toBeNull();
    expect(deadlineCountdown(c.shown!, "2026-11-30", false)).toBe("Waiver on file: confirm its effect");
  });

  it("words a conflicting row by where the date came from: the record or the agent", () => {
    // D-037 records Nov 24; the code recomputes Dec 9. With an open T4 and no usable proposal, the record's date shows.
    const recorded = clockOf("D-037", [{ issue_type: "T4", rationale: null }]);
    expect(recorded.shown).toMatchObject({ kind: "rofr", date: "2026-11-24", conflict: "2026-12-09" });
    expect(recorded.sort_date).toBe("2026-12-09");
    expect(deadlineCountdown(recorded.shown!, "2026-11-30", true)).toBe("Recorded date conflicts: confirm");
    const proposed = clockOf("D-037", [{ issue_type: "T4", rationale: null }], [{ key: "rofr_true_deadline", value: "2026-12-14", verified: true }]);
    expect(deadlineCountdown(proposed.shown!, "2026-11-30", true)).toBe("Proposed date conflicts: confirm");
  });

  it("holds the countdown while terms changed after the notice are open, whichever finding ranks first (D-031)", () => {
    const top = { issue_type: "T9", rationale: "Issuer rule breach." };
    for (const findings of [[{ issue_type: "T11", rationale: null }], [top, { issue_type: "T11", rationale: null }]]) {
      const c = clockOf("D-031", findings);
      expect(c.shown?.hold).toBe("notice may have lapsed: confirm new delivery");
      expect(c.sort_date).toBeNull();
    }
    expect(clockOf("D-031", [top]).shown?.hold).toBeUndefined();
  });

  it("recomputes a closing window from section 4.1 and flags a proposed end that differs (D-013)", () => {
    // ISS-03 §4.1: closes within 45 calendar days after the end of the ROFR process; the record ends ROFR on Oct 18.
    const agrees = clockOf("D-013", [{ issue_type: "T3", rationale: "ROFR ended 2026-10-18; 45-day window ends 2026-12-02 (2 business days away)." }]);
    expect(agrees.window).toMatchObject({ section: "4.1", days: 45, end: "2026-12-02" });
    expect(agrees.shown).toEqual({ kind: "closing_window", date: "2026-12-02", basis: "recomputed" });
    const differs = clockOf("D-013", [{ issue_type: "T3", rationale: "45-day window ends 2026-12-03, 3 business days away." }]);
    expect(differs.shown).toEqual({ kind: "closing_window", date: "2026-12-03", basis: "proposed", conflict: "2026-12-02" });
    expect(differs.sort_date).toBe("2026-12-02");
    // A rationale date that is not a real day is not a window.
    expect(clockOf("D-013", [{ issue_type: "T3", rationale: "45-day window ends 2026-12-32." }]).shown?.kind).toBe("target_close");
  });

  it("accepts only a verified, real calendar date as a proposed ROFR end", () => {
    const mem = (value: string, verified?: boolean) => [{ key: "rofr_true_deadline", value, ...(verified === undefined ? {} : { verified }) }];
    expect(proposedRofrEnd(mem("2026-12-09", true))).toBe("2026-12-09");
    expect(proposedRofrEnd(mem("2028-02-29", true))).toBe("2028-02-29");
    expect(proposedRofrEnd(mem("2026-02-29", true))).toBeNull();
    expect(proposedRofrEnd(mem("2026-02-31", true))).toBeNull();
    expect(proposedRofrEnd(mem("2026-12-09"))).toBeNull();
    expect(proposedRofrEnd(mem("2026-12-09", false))).toBeNull();
  });
});
