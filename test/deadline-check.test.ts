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
import { confirmedEnd, rofrCheck } from "../src/worker/deadline-check.js";
import { deadlineEvidence } from "../src/worker/proto-b-pages.js";
import { dealDeadline, deadlineCountdown, deadlinePhrase, proposedRofrEnd } from "../src/worker/queue-format.js";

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
    expect(waived.confirm).toEqual(["A written waiver is on file (DOC-9999): the ROFR process may have ended early."]);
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
    expect(panel).toContain("Written waiver : none on file.");
    expect(panel).toContain("Recorded ROFR end : Nov 24 (deal record).");
    expect(panel).toContain("A later change of price, size or buyer restarts the periods");
    // The tour's D-034 (recorded date, no issuer acknowledgment) asks for confirmation.
    const d034 = plain(/<details class="panel deadline-evidence">[\s\S]*?<\/details>/.exec(await (await handle(new Request("http://x/b/queue?tour=1"), env)).text())?.[0] ?? "");
    expect(d034).toContain("gives the same date; points to confirm");
    expect(d034).toContain("The record has no issuer acknowledgment");
  });

  it("names a wrong proposed date, and lists superseded and unverified values it did not use", () => {
    const c = check037();
    const wrong = plain(deadlineEvidence({ kind: "rofr_true", date: "2026-12-14", basis: "proposed" }, c, [{ key: "rofr_true_deadline", value: "2026-12-14", verified: true }], label));
    expect(wrong).toContain("The policy arithmetic from the recorded notice gives Dec 9, not Dec 14: needs confirmation");
    const memory = [
      { key: "rofr_true_deadline", value: "2026-12-14", verified: false, trust: "counterparty", source_id: "msg:M-1" },
      { key: "rofr_true_deadline", value: "2026-12-09", verified: true, trust: "system", source_id: "policy:ISS-04" },
    ];
    const shown = dealDeadline(d037, memory, confirmedEnd(c))!;
    const panel = plain(deadlineEvidence(shown, c, memory, label));
    expect(panel).toContain('Not used (superseded by a later value): "2026-12-14" from msg:M-1, trust counterparty.');
    const lastUnverified = [memory[1], { ...memory[0] }];
    const fallback = plain(deadlineEvidence(dealDeadline(d037, lastUnverified, confirmedEnd(c)), c, lastUnverified, label));
    expect(fallback).toContain("Shown : Dec 10, from the deal record (target_close_date).");
    expect(fallback).toContain('Not used (unverified): "2026-12-14"');
    expect(deadlineEvidence({ kind: "closing_window", date: "2026-12-02" }, null, [], label)).toContain("Proposed by the agent; not recomputed in code");
    expect(deadlineEvidence({ kind: "closed", date: null }, c, [], label)).toBe("");
  });
});
