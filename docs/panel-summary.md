# The Deal Monitor agent on one page

The problem, four numbers, two limits and the rollout. Every number links to the file it comes from; the long forms are [`business-case.md`](business-case.md) and [`evaluation/report.md`](evaluation/report.md). Live demo: https://clarity-takehome-demo.enpingsu555.workers.dev

## The problem

Between match and close, a direct secondary trade must clear a transfer notice, the issuer's right of first refusal (sometimes a company period followed by an investor period), issuer-specific documents and restrictions, and counterparty replies, each on a business-day clock. The rules differ by issuer and the facts are spread across the deal record, the checklist, the documents and the email thread, so a deal can look on track in the CRM while its real ROFR end date, read from the issuer's policy, is a week later. A missed deadline or an ignored issuer rule can kill or void a trade.

The Deal Monitor agent reads each open deal and the issuer's transfer policy, flags what an analyst must act on with the quoted evidence (and the clause, when the flag depends on the policy), and drafts the follow-up. A person approves every draft; nothing is sent without one.

## Four numbers, the failed one first

| | Result | Source |
|---|---|---|
| **1. First holdout: 0.0%, pre-registered, and it stands.** | 8 unseen deals, 5 labels. The agent found all 5 and raised 10 findings the key lacked, so the net score went to zero. A later review judged 8 of the 10 real issues the key missed, and a blind relabel scored 85.2%. The agent was not changed after seeing the result. | [`evaluation/holdout-results.md`](evaluation/holdout-results.md) |
| **2. Second holdout: 95.8% net.** | 9 unseen deals, key frozen before the runs: 11 of 11 issues found, 1 false flag. | [`evaluation/holdout-results.md`](evaluation/holdout-results.md) |
| **3. Real agreements: 52 of 58.** | The right clause found and cited in 31 real public agreements used as issuer policies, with 0 false citations. | [`evaluation/report.md`](evaluation/report.md), section 1 |
| **4. $0.058 per deal, p95 25.1 s.** | Model cost per deal review on the visible test, about $58 per 1,000 reviews; p95 latency is the mean of three runs' p95, against a 60 s budget. | [`evaluation/report.md`](evaluation/report.md), section 4 |

The visible test's 100% (32 of 32 in each of 3 runs) is an upper bound: the agent was tuned on dev, which shares its generator, and its key is in the repo. Quote it only beside the holdouts.

## Two limits to say out loud

1. **The evidence is synthetic and small.** One synthetic world; holdouts of 8 and 9 deals, one run each, both written by one model family; no real integrations yet. Accuracy on real Clarity deal files is untested ([`business-case.md`](business-case.md), section 8). Two trust limits are stated in the README's known limits: text from deal documents reaches the agent's code-written plan outside any data block, and a message is trusted as issuer counsel by its From address alone.
2. **Time saved is not measured.** The only figure is the author's estimate, not a timing, on five synthetic demo deals: about 65 to 80 minutes of checks by hand against about 10 to 15 minutes reviewing the agent's output ([`business-case.md`](business-case.md), section 4).

## Rollout: shadow, then assisted, then measured

1. **Shadow.** Read-only, beside two or three analysts for three to four weeks; their decisions are the labels; time is measured on matched deals in alternating order, with stop rules fixed before it starts ([`shadow-measurement-plan.md`](shadow-measurement-plan.md)).
2. **Assisted.** Only if shadow mode holds up: analysts start the day from the list and approve, edit or reject the drafts, which go out from their own mailbox.
3. **Measured.** The safety gates, coverage, latency and spend monitoring that already exist, plus the shadow measures as ongoing metrics ([`business-case.md`](business-case.md), section 7).
