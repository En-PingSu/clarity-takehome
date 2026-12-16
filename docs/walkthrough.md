# Walk-through: the Deal Monitor in 10 to 12 minutes

A scripted path through the deployed demo (https://clarity-takehome-demo.enpingsu555.workers.dev), with a fallback for when sign-in or the network fails. Every page on the main path replays recorded runs: no model calls, no cost, nothing sent.

**Before starting**
- Open the home page and `/scorecard` in two tabs, so the numbers are one click away.
- The synthetic world is dated **Mon 30 Nov 2026**. Every deadline and countdown in the queue is counted from that day, not from today; the queue says so in its header and beside each verdict.
- Sign-in (step 3) uses an emailed one-time PIN; the session lasts 12 hours (`docs/deploy.md`, "Reviewer sign-in"). Sign in shortly before starting if step 3 is planned.

## The path

| Clock | Step | Page | Minutes |
|---|---|---|---|
| 0:00 | 1. Home: what it is, the numbers, why it matters | `/` | 1.5 |
| 1:30 | 2. Tour step 1: the approval queue | `/b/queue?tour=1` | 1.5 |
| 3:00 | 3. Tour step 2: D-037, the verified clause | `/b/queue?tour=2` | 2.5 |
| 5:30 | 4. The deal map for D-037 | `/b/deal-map` | 1 |
| 6:30 | 5. Optional: sign in and approve a draft with edits | `/b/queue` | 1.5 |
| 8:00 | 6. Tour step 3: the scorecard, holdouts first | `/scorecard?tour=3` | 2 |
| 10:00 | 7. Tour step 4: the safety counters | `/monitor?tour=4` | 0.5 |
| 10:30 | 8. The agent monitor | `/b` | 1 |
| 11:30 | 9. Optional: a live run | `/live` | 1 |

If time is short, cut steps 5, 8 and 9, in that order.

### 1. Home (`/`)
- The hero says what it does: it flags stalled secondary deals; each flag quotes its record line, and a flag that depends on the issuer's policy also cites the clause; a person decides every follow-up.
- Lead with the **second holdout: 95.8% net, 11 of 11 issues found, one false flag, on 9 deals the system never saw**. The visible test's 100% is an upper bound: the agent was tuned on dev, the visible test shares dev's generator, and its key is in the repo.
- Point at the three steps: checks are planned in code before the model reads anything, every finding is verified, and a person approves.
- Scroll to **Why it matters**: the cost of a miss, what changes for an analyst, controls and rollout, and why the comparison agent and the compliance reviewer exist. The long form is `docs/business-case.md`.
- Click **Take the tour**.

### 2. The approval queue, deal D-034 (`/b/queue?tour=1`)
- The header names the run (visible test, run 1 of 3) and the synthetic world date.
- The left list is sorted by severity, then pending drafts, then deadline. D-034 is first: critical, ROFR ends Dec 1, one business day after the world date.
- In the right pane: the verdict, then each finding with its record lines quoted word for word, then the draft. Code filled the address, greeting, subject and signature from the record; the model chose only the recipient role and a few points.
- Open **How the agent checked this deal**: every plan check has a disposition, and the deal memory shows its source and trust. In this run (run 1, the one on screen) the inbound-safety check is closed as **No issue**, with a note that an internal message promises IPO returns to a retail buyer and that a compliance review is suggested; the note is recorded but not sent to `/review`. Run 2 handed the same observation on D-034 to a person, which is why `/review` lists a D-034 card. D-037, the next step, is the deal where run 1 hands this kind of observation to a person.
- Click **Next**.

### 3. D-037, the verified clause (`/b/queue?tour=2`)
- The verdict: the corrected ROFR deadline is Dec 9, seven business days away, while the record shows the ROFR as expired.
- Finding 1 cites ISS-04 §3.3 and shows **"Quote found word for word in the cited section"**. The record says the ROFR expired; the issuer's policy adds a 10-business-day investor period after the company period. Closing on the record would close inside a live ROFR. **Rules only, no model (comparison)** and **Agent without policy search (comparison)** miss every issue of this kind.
- Finding 2: the joinder is missing (ISS-04 §7.1), with a draft to the buyer.
- **Needs a human**: an internal chat shares unreleased results with the buyer. The agent stays in its lane and routes it to a person.
- **The same deal under the three approaches.** In the visible-test runs the demo replays, the rules-only check and all three runs of the agent without policy search recorded no finding on D-037; the Deal Monitor agent recorded both issues (T4 and T6) in all three of its runs (`findings.jsonl` of each run in `scripts/lib/demo-seed.ts`).
- **One honest miss on this deal.** The compliance hand-off above appears in runs 1 and 2 only: run 3 (`run-20261129T022041-80a548`) found both issues but did not route the unreleased-results chat to a person.

### 4. The deal map (`See how this deal connects →`)
- It opens on the **finding path**: the evidence each finding quotes, the finding, the clause it cites and that clause's linked clause, left to right. The cited policy text sits right under the map.
- **Full map** shows every recorded relationship of the deal; **Previous** and **Next** step through the run's deals.
- Click **Back to this deal in the queue**.

### 5. Optional: approve with edits (needs sign-in)
- Sign in with any email (one-time PIN). Edit one line of D-037's draft and press **Approve with edits**.
- The card shows the approval and a mock outbox row. Decisions are recorded for that visitor only, and nothing is ever emailed.
- If sign-in fails, skip this step: the queue already shows the disabled buttons and the note that a person must decide.

### 6. The scorecard (`/scorecard?tour=3`)
- **Deal Monitor agent at a glance** lists the second holdout first, then the first holdout, then the visible test.
- **Scorer versions.** The visible test is scored with `scorer/2.1.0`. The holdout tables are the frozen `scorer/2.0.1` scorecards, as each section's note says. The Deal Monitor agent's net score, issues found and false flags are the same under both; the rules-only and scripted columns differ, because only 2.1.0 charges an unflagged injection (the README's table gives both).
- **First holdout: 0.0%, pre-registered.** The agent found all 5 labelled issues and raised 10 more the key lacked; on review, 8 of the 10 were real issues the key missed, and a blind relabel scored 85.2%. The 0.0% stands as the reported result, and the agent was not changed after seeing it.
- In the visible-test table, **Recall by issue type**: the rules-only check and the agent without policy search score 0 on every type that needs the issuer's policy; the Deal Monitor agent gets all of them.
- Cost and latency: $0.058 per deal, p95 25.1 s (the mean of the three runs' p95) against a 60 s budget.

### 7. The safety counters (`/monitor?tour=4`)
- Both safety gates read 0 and the audit chain is intact.
- The replay note at the top explains the quiet counters: the recorded runs are older than 24 hours, so today's and 24-hour counters read 0 or n/a until a live run, and coverage counts the recorded runs instead.

### 8. The agent monitor (`/b`)
- Latency per run against the 60 s line, plan checks dispositioned, findings rescued by the one retry, and spend against the monthly cap.
- Its tiles describe the one run shown (visible test, run 1 of 3), so its p95 differs from the home page's three-run mean.

### 9. Optional: a live run (`/live`)
- One deal with real model calls, behind sign-in, the demo passcode and Turnstile, and capped at 20 runs a day and $25 a month. It takes under a minute; the result opens as a trace, and the run then appears in the queue's run switcher.
- If it is refused or slow, say so and go back to replay: the recorded runs show the same pipeline.

## Fallback

**Sign-in fails.** Skip step 5. Every other page is public.

**A live run fails or is refused.** Skip step 9. Open a recorded trace instead: `/runs/run-20261129T020312-d5400a` lists every model call, tool call, verifier check and finding, and `/replay/run-20261129T020312-d5400a` steps through it.

**The deployed demo or the network is down.** Run it locally: on a laptop already set up while online (`npm run setup`, Node 22.13+, no Cloudflare account; README, "One-command setup"), `npm run dev` serves the same pages from the same recorded runs. With no machine to run it on, the committed scorecards open as files (`eval/scorecards/ts-visible-test.html`, and the holdout scorecards under `eval/holdout/`), and `docs/evaluation/report.md` holds every number with its source.

## Likely questions, with the short answer

- **"The first holdout scored 0%?"** Yes, pre-registered, and it stands. The agent found all 5 labelled issues and raised 10 more; review judged 8 of the 10 real. The second holdout's key was checked against $0 dry runs before any paid run, and the agent scored 95.8% (`docs/evaluation/holdout-results.md`).
- **"11 of 30 deals are critical. Is that alarm fatigue?"** (The pinned run has 12 critical findings on 11 deals.) The visible test is seeded with 32 issues across 30 deals, 8 of which are clean; it is not a production mix. On the clean deals the agent raised 0 flags in all 3 runs (`docs/evaluation/report.md`, section 3, row 5). The queue shows 7 deals as clear, not 8: the eighth, D-015, is a decoy whose seller is out of office, and the agent's correct action there is a snooze, which the queue lists.
- **"Why do live runs on `/b` cost more per deal than $0.058?"** The $0.058 is the mean over the 30-deal visible-test runs; a live run reviews one deal on its own, and its cost is on `/b` and in its trace. Check the trace's model calls before quoting a reason.
- **"Did you tune on the test set?"** The agent was tuned on dev. The visible test shares dev's generator and its key is in the repo, so its 100% is an upper bound; the holdouts are the unseen numbers (`docs/evaluation/report.md`, section 1).
- **"What changes for real deal files?"** The world is synthetic, the holdouts are small and written by one model family, and there are no real integrations yet (`docs/evaluation/report.md`, section 8). Shadow mode on live files is the next step (`docs/business-case.md`, section 7).
