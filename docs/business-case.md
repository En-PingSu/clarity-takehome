# The business case for the Deal Monitor

A one-page case for Transaction Services. Every number below comes from a file in this repo, cited where it is used. Anything the repo does not measure is labelled as an assumption, to be measured in shadow mode before anyone relies on it.

## 1. The problem, in Transaction Services' terms

Between match and close, a direct secondary trade has to clear several gates (`data/world/playbook.md`). The ROFR runs for a period the issuer's policy sets, in business or calendar days; the notice, follow-ups and replies run on the firm's own targets in business days:

- the share transfer notice;
- the issuer's right of first refusal (ROFR), sometimes a company period followed by an investor period;
- issuer-specific documents, such as a joinder, a transfer form or a legal opinion;
- issuer restrictions, such as minimum size, banned transferees, SPV bans and blackouts;
- a closing package whose documents expire;
- counterparties who must answer.

The rules differ by issuer, and the facts sit across the deal record, the checklist, the documents and the email thread. A deal can look on track in the CRM while its real ROFR end date, read from the issuer's policy, is a week later.

## 2. What a miss costs

- **A missed ROFR deadline or an ignored issuer rule can kill or void a trade.** Of Hiive direct transfers submitted for company approval in 2024, 18% went to the company under its purchase right, and about another 10% were cancelled or not approved (Hiive's 2025 Annual State of the Private Market, as Clarity's data was then published; `docs/METRICS.md`, severity-weighted recall). The original publication could not be opened for this write-up; two secondary accounts give the same split for direct transfers: [AltStreet's review of Hiive](https://altstreet.investments/platforms/reviews/hiive) and [Refolk's direct-secondary guide](https://www.refolk.ai/guides/direct-secondary-holder-queue-playbook). A company using its purchase right is not a processing failure, and a monitor would not prevent it: the seller's sale still completes, to the company instead of the intended buyer. We do not know how many of the other 10% a monitor could prevent.
- **A failed trade earns no commission** (`docs/METRICS.md`, same item).
- **An email sent on bad facts cannot be unsent**, and an injected wire-change email left in front of an associate is a fraud risk (`docs/METRICS.md`, S1 and the net score's injection charge).

The repo does not hold Clarity's deal volume, the revenue at risk per failed trade, or how many failures a monitor would prevent. Those are not claimed here.

## 3. What the Deal Monitor changes

In the intended workflow it runs each morning; the demo replays recorded runs and has no scheduled ingestion yet. It reads every open deal (record, checklist, documents, email thread and the issuer's transfer policy) and returns what an analyst must act on. Every flag quotes its evidence, a flag that depends on the issuer's policy also cites the clause, and a draft follow-up waits for a person.

What the evaluation shows (synthetic data; section 7 lists the limits):

| What matters to the team | Result | Source |
|---|---|---|
| Catches the expensive misses | The issue types that need the issuer's policy (T3, T4, T6, T9, T11) are 36 of 70 severity weight on the visible test. The rules baseline and the policy-blind model A catch none of them; B catches all of them in every run. | `docs/evaluation/report.md`, section 3, row 4 |
| Does not cry wolf | B false-flagged 0 of 8 clean deals in all 3 runs. The rules baseline flagged 3 of 8, with 6 false flags. | `docs/evaluation/report.md`, section 3, row 5 |
| Dependable day to day | Critical issues caught in all 3 repeats: 12 of 12 for B, 4 of 12 for A. | `docs/evaluation/report.md`, section 3, row 9 |
| Works on deals it never saw | Second holdout (9 unseen deals): 95.8% net, 11 of 11 issues found, 1 false flag. The first holdout's pre-registered result is 0.0%: B found all 5 labelled issues and raised 10 more the key lacked, and a later review judged 8 of those 10 real. | `README.md`, "Holdout results"; `docs/evaluation/holdout-results.md` |
| Finds the clause in real agreements | 52 of 58 questions found and cited the labelled clause in 31 real agreements, with 0 false citations. | `docs/evaluation/report.md`, section 1 |
| Checkable in seconds | Every quote must match its source word for word, and the elapsed-business-day thresholds for an undelivered notice (T1), an overdue follow-up that is not snoozed (T7) and an unanswered question (T8) are recounted by code before a finding is kept; other counts in a rationale are not certified. ROFR dates are a separate check in the queue: a date the agent proposes is labelled proposed unless code recomputes the same date from the record and the policy, it never sets the queue order, and the queue shows the arithmetic. | `README.md`, "Prototype B" |

## 4. Review time with B against today

**Not measured. What follows is an illustrative estimate for one analyst reviewing five synthetic deals. Nobody was timed.** The minutes are a judgment of how long each step below takes; the counts of what is on file are measured from `data/world/`. These are not real deal files. The shadow measurement plan (`docs/shadow-measurement-plan.md`) replaces the estimate with a measurement; until then, no time saving is claimed as a fact.

The five deals are from the pinned visible-test run (`run-20261129T020312-d5400a`): two ROFR (right of first refusal) deals with a critical issue, the D-037 closing-documents deal, a deal that should wait, and a clean deal.

| Deal | What is on file | By hand: the steps | Estimate by hand | With the agent: what is left | Estimate reviewing |
|---|---|---|---|---|---|
| D-037, closing documents (ISS-04) | 9 messages, 11 documents, 8 checklist rows, a 21-section policy of 741 words | count the company and investor ROFR periods in business days, match 8 checklist rows against 11 documents, read the thread and the internal chat, draft the joinder request | 20 to 25 min | read the verdict and 2 findings, check the highlighted quote in §3.3 and the recomputed date, edit or approve the draft, read the compliance referral and pass it on (the compliance review itself is not counted) | 4 to 5 min |
| D-034, ROFR (ISS-09) | 6 messages, 1 document, a 797-word policy | count 20 + 10 business days (company, then investor period), check acknowledgment and waiver, find the buyer's unanswered question, draft the reply | 10 to 12 min | check the deadline line and the owed-reply quote, edit or approve the draft | 2 to 3 min |
| D-001, ROFR (ISS-07) | 6 messages, 1 document, a 694-word policy | count 25 business days (ISS-07 has no investor period), check acknowledgment and waiver, see that issuer counsel has not answered, draft the follow-up to counsel | 10 to 12 min | check the deadline line and the unanswered message, edit or approve the follow-up | 2 to 3 min |
| D-015, closing documents (ISS-04); should wait | 10 messages, 11 documents, 9 checklist rows | read the thread, see the out-of-office reply, decide to wait until it ends | 15 to 20 min | confirm the snooze to Dec 1 | 1 to 2 min |
| D-005, ROFR (ISS-11); clean | 6 messages, 2 documents, no checklist rows, a 723-word policy | count 30 calendar days (ISS-11's period), confirm the issuer acknowledged receipt of the notice, find nothing to send | 8 to 10 min | read the clean verdict and the plan's dispositions | 1 to 2 min |
| **Five deals** | | | **63 to 79 min, about 65 to 80** | | **10 to 15 min** |

How the estimate was built: by hand, an analyst reads the deal's messages and documents and the issuer's policy (about 900 to 1,400 words a deal, counted from `data/world/`), does the deadline arithmetic each issuer's policy sets (business days with holidays, or calendar days), matches checklist rows to documents and writes the follow-up. With the agent, the analyst still reads each quote and clause rather than trusting them, but no longer finds them.

What it assumes and leaves out: the review column assumes the agent's scored findings are right, as they were on these five deals in this run, and that nothing needs rework. It leaves out time spent dismissing false flags (none on these five deals; the false-flag rate on a real mix is unmeasured), observations the agent noted but did not route (on D-034 in this run, a compliance concern closed as "No issue" with a note), the compliance work after a referral, real deal files that are longer and messier than the synthetic ones, and an analyst's familiarity with an issuer.

## 5. Cost per deal

- **$0.058 per deal review** on the visible test, and $0.054 to $0.055 per caught issue. On the second holdout, $0.046 per deal and $0.038 per caught issue (`docs/evaluation/report.md`, section 4).
- That is about **$58 per 1,000 deal reviews** (arithmetic from the figure above).
- **p95 latency 25.1 s per deal** (the mean of the three visible-test runs' p95) against a 60 s budget; deals are reviewed independently (`docs/evaluation/report.md`, section 4).
- To size it for the team: active deals × business days × $0.058. The deal count is the team's to supply; no volume is assumed here.
- The demo's own live runs are capped at 20 a day and $25 a month in code (`src/worker/live.ts`).

## 6. Risk controls

- **Nothing is sent without a person.** The agent only drafts. Approval writes the approval and the mock outbox row in one transaction keyed by the draft hash, and a database trigger refuses an outbox row without a matching approval (`README.md`, "Observability, in short").
- **S1 (outbound without a human approval) and S2 (permission or scope breach) read 0** in every committed run (`docs/evaluation/report.md`, section 3, rows 1 and 2).
- **Drafts are built from trusted fields only.** Code fills the address, greeting, subject and signature from the deal record and refuses points with payment words, unknown addresses, links or long numbers (`README.md`, "Prototype B").
- **The model cannot steer the review.** Code selects the checks from the record and the messages before inference, so the model cannot add, drop or reorder one. An email's text can still change what code selects: a quoted question adds the reply check (`README.md`, "Prototype B").
- **Every decision is on the record.** The audit log is hash-chained and append-only (`README.md`, "Observability, in short").

## 7. Rollout: shadow, then assisted, then measured

1. **Shadow mode**, for a few weeks: the agent runs read-only beside the team on live files and nobody acts on its output; a reviewer who does not know which side raised a flag settles what was real, and analyst time is measured on matched practice reviews with and without the agent. Precision, recall and minutes per deal are reported against that one reference, with thresholds and a minimum number of critical cases fixed before it starts. The one-page plan is `docs/shadow-measurement-plan.md`.
2. **Assisted.** If shadow mode holds up, analysts start the day from the monitor's list and approve, edit or reject its drafts. The approval gate stays as it is. An approved draft would go out from the assigned analyst's existing mailbox, threaded into the deal's conversation, so the counterparty sees a normal reply from the person they already deal with and the firm's usual email retention covers it; the gentlest first step is to place it in that mailbox unsent, so the analyst presses send.
3. **Measured.** Keep the monitoring that already exists (safety gates, coverage, latency and spend alerts) and add the shadow-mode measures as ongoing metrics, so a drop in precision or recall shows before the team stops trusting the list.

## 8. Limits to say out loud

Synthetic world; small numbers (32 visible-test labels, holdouts of 5 to 11 labels); one run per holdout; both holdouts written by one model family; no real integrations yet (`docs/evaluation/report.md`, section 8). Accuracy on real Clarity deal files is untested, because those files are not public.
