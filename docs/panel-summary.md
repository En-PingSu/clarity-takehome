# The Deal Monitor agent on one page

Long forms: [`business-case.md`](business-case.md) and [`evaluation/report.md`](evaluation/report.md). Live demo: https://clarity-takehome-demo.enpingsu555.workers.dev

## The problem

Between match and close, a direct secondary trade must clear a share transfer notice (STN), the issuer's right of first refusal (ROFR: the company's, and sometimes its investors', right to buy the shares first), issuer documents and restrictions, and counterparty replies. The ROFR runs for a period the issuer's policy sets, in business or calendar days; the notice and replies run on the firm's own targets in business days. The facts are spread across records, documents and emails, so a deal can look on track in the CRM while its real ROFR end date is a week later. A miss can kill or void a trade.

The Deal Monitor agent reads each open deal and the issuer's policy. It flags what an analyst must act on: each flag quotes its evidence, and a flag that depends on the policy also cites the clause. It drafts the follow-up, which waits for a person to approve, edit, reject or snooze it. The demo sends nothing.

## Four numbers, the failed one first

**Net score** adds up the issues found, weighting serious ones more, and subtracts a point for each flag the answer key lacks, so flagging everything scores zero.

| | Result | Source |
|---|---|---|
| **1. First holdout: 0.0%, fixed in advance, and it stands.** | 8 unseen deals, 5 known issues. The agent found all 5 and raised 10 flags the key lacked, so the score went to zero. Review judged 8 of the 10 real issues the key missed; a second key, written blind afterwards, scored 85.2%. The agent was not changed afterwards. | [`holdout-results.md`](evaluation/holdout-results.md) |
| **2. Second holdout: 95.8%.** | 9 unseen deals, key fixed before the runs: 11 of 11 issues found, 1 extra flag. | [`holdout-results.md`](evaluation/holdout-results.md) |
| **3. Real agreements: 52 of 58.** | 58 questions with a known answer clause, across 30 real public agreements (31 were indexed as issuer policies; one had no question): the right clause found and cited for 52. No citation was misquoted or invented; 16 verbatim citations outside the labelled clauses were counted without penalty. | [`realism.md`](evaluation/realism.md) |
| **4. About 6 cents and 25 seconds per deal.** | $0.058 of model cost per deal review, about $58 per 1,000. 95% of deals finish within about 25 seconds (averaged over three runs), against a 60-second target. | [`report.md`](evaluation/report.md), section 4 |

On the practice set (30 deals, answers in the repository) it scored 100% in 3 runs ([scorecard](../eval/scorecards/ts-visible-test.html)); it was tuned on a sibling set, so that is a ceiling.

## Two limits to say out loud

1. **The evidence is synthetic and small.** One invented world; holdouts of 8 and 9 deals, run once each, both written by one family of AI models; no connection yet to Clarity's systems ([`business-case.md`](business-case.md), section 8). The README states two security limits: document text reaches the agent's plan unmarked, and issuer counsel is recognised by sender address alone.
2. **Time saved is not measured.** The only figure is an illustrative estimate for one analyst reviewing five synthetic deals, nobody timed: about 65 to 80 minutes by hand against 10 to 15 minutes reviewing ([`business-case.md`](business-case.md), section 4).

## Rollout: shadow, then assisted, then measured

1. **Shadow**, 3 to 4 weeks: the agent runs read-only beside the team on live files and nobody acts on its output; a reviewer who does not know which side raised a flag settles what was real, and analyst time is measured on matched practice reviews with and without the agent ([`shadow-measurement-plan.md`](shadow-measurement-plan.md)).
2. **Assisted**, only if shadow clears its thresholds: analysts start the day from the agent's list and approve, edit or reject its drafts, sent from their own mailbox.
3. **Measured:** existing monitoring plus the shadow measures, ongoing ([`business-case.md`](business-case.md), section 7).
