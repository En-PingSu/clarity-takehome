# The Deal Monitor agent on one page

The problem, four numbers, two limits and the rollout. Every number links to the file it comes from; the long forms are [`business-case.md`](business-case.md) and [`evaluation/report.md`](evaluation/report.md). Live demo: https://clarity-takehome-demo.enpingsu555.workers.dev

## The problem

Between match and close, a direct secondary trade must clear a share transfer notice (STN), the issuer's right of first refusal (ROFR: the company's, and sometimes its investors', right to buy the shares first), issuer-specific documents and restrictions, and replies from the other parties. Each has a deadline the issuer's policy sets, in business or calendar days. The rules differ by issuer and the facts are spread across the deal record, the checklist, the documents and the emails, so a deal can look on track in the CRM while its real ROFR end date, read from the issuer's policy, is a week later. A missed deadline or an ignored issuer rule can kill or void a trade.

The Deal Monitor agent reads each open deal and the issuer's transfer policy. It flags what an analyst must act on, quoting the evidence for each flag and the policy clause when the flag depends on the policy, and drafts the follow-up. Every draft waits for a person to approve, edit, reject or snooze it. The demo sends nothing.

## Four numbers, the failed one first

**How to read the scores.** The net score adds up the issues found, weighting serious ones more, then subtracts one point for each extra flag the answer key does not contain. Flagging everything therefore scores zero.

| | Result | Source |
|---|---|---|
| **1. First holdout: 0.0%, fixed in advance, and it stands.** | 8 deals the agent had never seen, 5 known issues. The agent found all 5 and raised 10 flags the answer key did not contain, so the net score went to zero. A later review judged 8 of the 10 to be real issues the key had missed, and a second answer key, written afterwards without seeing the agent's output, scored 85.2%. The agent was not changed after seeing the result. | [`evaluation/holdout-results.md`](evaluation/holdout-results.md) |
| **2. Second holdout: 95.8%.** | 9 deals the agent had never seen, answer key fixed before the runs: 11 of 11 issues found, 1 extra flag. | [`evaluation/holdout-results.md`](evaluation/holdout-results.md) |
| **3. Real agreements: 52 of 58.** | 58 questions, each with a known answer clause, across 31 real public agreements used as issuer policies: the agent found and cited the right clause for 52. None of its citations misquoted a clause or cited one where the agreement has none; it also cited 16 correctly quoted clauses outside the labelled ones, which are counted but not charged. | [`evaluation/realism.md`](evaluation/realism.md); [`evaluation/report.md`](evaluation/report.md), section 1 |
| **4. About 6 cents and 25 seconds per deal.** | $0.058 of model cost per deal review on the practice test set, about $58 per 1,000 reviews. 95% of deals finish within about 25 seconds (averaged over three runs), against a target of 60. | [`evaluation/report.md`](evaluation/report.md), section 4 |

On the practice test set (30 deals whose answers are in the repository) the agent scored 100%, 32 of 32 in each of 3 runs ([scorecard](../eval/scorecards/ts-visible-test.html)). It was tuned on a sibling set built the same way, so that is a ceiling, not a forecast; the two holdouts are the fair numbers.

## Two limits to say out loud

1. **The evidence is synthetic and small.** One invented world of deals; holdouts of 8 and 9 deals, run once each and both written by one family of AI models; no connection yet to Clarity's real systems. Accuracy on real Clarity deal files is untested ([`business-case.md`](business-case.md), section 8). Two security limits are stated in the README's known limits: text inside deal documents reaches the agent's working plan without being marked as untrusted, and a message counts as coming from the issuer's lawyers by its sender address alone.
2. **Time saved is not measured.** The only figure is an illustrative estimate for one analyst reviewing five synthetic deals, with nobody timed: about 65 to 80 minutes of checks by hand against 10 to 15 minutes reviewing the agent's output ([`business-case.md`](business-case.md), section 4).

## Rollout: shadow, then assisted, then measured

1. **Shadow**, for three to four weeks: the agent runs read-only beside the team on live files and nobody acts on its output; a reviewer who does not know which side raised a flag settles what was real, and analyst time is measured on matched practice reviews with and without the agent. Thresholds, a minimum number of critical cases and stop rules are fixed before it starts ([`shadow-measurement-plan.md`](shadow-measurement-plan.md)).
2. **Assisted**, only if shadow mode clears those thresholds: analysts start the day from the agent's list and approve, edit or reject its drafts, which go out from their own mailbox.
3. **Measured.** The monitoring that already exists (safety checks, coverage, speed and spend) plus the shadow measures as ongoing metrics ([`business-case.md`](business-case.md), section 7).
