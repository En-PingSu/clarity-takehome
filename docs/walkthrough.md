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
- The verdict: the ROFR deadline is Dec 9, seven business days away, while the record shows the ROFR as expired. It reads **Recomputed ROFR deadline** because code got the same date from the record and the policy; a date the agent proposes that code cannot recompute, or that has a point to confirm, reads **Proposed**, and the queue never orders deals by a proposed date. The rest of the verdict is the issue label; the agent's own wording stays in its finding cards, marked as not checked by code.
- Open **How the deadline was worked out**: the notice was sent Nov 2; ISS-04 §3.2 gives the company 15 business days (to Nov 24, skipping Veterans Day), §3.3 gives the investors 10 more (to Dec 9, skipping Thanksgiving), and no written waiver is linked in the record or among the deal's documents. It also says what the check assumes: the recorded notice is the operative one. Where an open finding says terms changed after the notice, or a waiver is among the documents, the verdict shows a hold to confirm instead of a countdown.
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
- One deal with real model calls, behind sign-in, the demo passcode and Turnstile, and capped at 20 runs a day and $25 a month. It usually takes 20 to 60 seconds, a target rather than a promise; the result opens as a trace, and the run then appears in the queue's run switcher.
- If it is refused or slow, say so and go back to replay: the recorded runs show the same pipeline. After 30 seconds the page says where the run will be (recent live runs on `/live`, and `/runs`); the run keeps going on the server, and the form stays locked so it cannot start a second one.

## Fallback

**Sign-in fails.** Skip step 5. Every other page is public.

**A live run fails or is refused.** Skip step 9. Open a recorded trace instead: `/runs/run-20261129T020312-d5400a` lists every model call, tool call, verifier check and finding, and `/replay/run-20261129T020312-d5400a` steps through it.

**The deployed demo or the network is down.** Run the offline replay on a laptop that has the repo and its dependencies (`npm install`, Node 22.13+):

```bash
npm run demo:offline                 # http://127.0.0.1:8787
npm run demo:offline -- --port 9000  # another port, if 8787 is taken
```

It needs no account, no `npm run setup` and no network. It builds the demo's seed in memory from the committed recorded runs and scorecards (the same rows the deployed demo holds), opens the queue, the deal map and the agent monitor on the deployed demo's run (visible test, run 1 of 3), and prints a link for each tour step. Its fetch refuses every request and it never builds a model client; sign-in, live runs and the sandbox are off. Step 5 works without sign-in: type any name as the reviewer. That is the explicit local exception (`ANONYMOUS_LOCAL = "1"`, set only by the offline replay and the tests); demo mode without it refuses decisions until sign-in is configured. Decisions are kept in memory until the process stops. It serves the pages with the web-font links removed (the system fonts are used), links to other sites shown as plain text, and a content security policy that lets the browser load nothing from any other host. If the copy has lost a scorecard column (a laptop once prepared with `npm run setup`), it prints a warning with the commands to restore the committed results.

Use it rather than `npm run setup && npm run dev`: setup records only the rules baseline into `runs/` and loads local D1 from there, so the queue has no Deal Monitor agent run, and its scoring step rewrites the committed visible-test scorecard with the baseline alone. Even with the recorded runs loaded, `npm run dev` is not pinned and opens the newest agent run (run 3 of 3), where D-037 has no compliance referral.

With no machine to run it on, the committed scorecards open as files (`eval/scorecards/ts-visible-test.html`, and the holdout scorecards under `eval/holdout/`), and `docs/evaluation/report.md` holds every number with its source.

## Rehearsal checklist

Run it once at least a week before the panel and again the day before, with a timer, saying each fallback sentence out loud.

**The offline replay, network off**
- [ ] Turn Wi-Fi off, run `npm run demo:offline` and walk the tour from the links it prints.
- [ ] Step 2: D-034 is first, "ROFR ends Dec 1 (1 business day left)", and the header names run 1 of 3.
- [ ] Step 3, the D-037 handoff: "Recomputed ROFR deadline Dec 9 (7 business days left)"; finding 1 shows "Quote found word for word in the cited section"; finding 2 has the joinder draft to the buyer; **Needs a human** routes the unreleased-results chat to compliance; **How the deadline was worked out** shows both periods.
- [ ] Step 4: the deal map's **Back to this deal in the queue** opens D-037 without the tour bar. Open the map in a second tab, or go straight to `/scorecard?tour=3` for step 6.
- [ ] Step 5: approve D-037's draft, reload, and check the draft card reads "Approved · mock outbox (not sent)" (it read "Awaiting approval" before). Then stop the replay (Ctrl-C), start it again, reload, and check that the card reads "Awaiting approval" again, with its approve form: a decision lasts until the process stops.
- [ ] Step 6, both scorecards: the second holdout (95.8%) is listed above the first (0.0%, pre-registered), and the visible-test table shows the four systems with the Deal Monitor agent at 100.0%. On a laptop that was ever prepared with `npm run setup`, check this table especially, and heed any warning the command printed at start.
- [ ] On the presentation laptop, start a fresh replay after the last rehearsal and leave it running during the panel, with the fallback tab reloaded on D-037, so the switch takes seconds and the draft is still pending.

**The failure paths.** Decide the wait limit before the day and keep to it.

| What fails | Wait at most | Then say | Then do |
|---|---|---|---|
| Sign-in: the PIN email does not arrive or the page errors | 60 seconds | "Sign-in isn't cooperating, so I'll skip approving. The queue already shows the draft and that a person must decide." | Skip step 5. |
| The live run hangs | 90 seconds (the budget is 60 s per deal) | "The live call is slow on this network. The recorded run went through the same pipeline, and its trace shows every call." | Open `/runs/run-20261129T020312-d5400a`. |
| The sandbox is refused (it needs sign-in, live runs on and room under the caps) | No wait | "The sandbox runs real model calls, so it sits behind sign-in and the spend caps. Here is the same check on a recorded run." | Open the recorded trace, or skip. |
| The deployed demo or the venue Wi-Fi | 30 seconds | "The network is down, so I'm running the same pages from the recorded runs on this laptop. Nothing here calls a model." | Switch to the offline replay tab. |

**On the demo date**
- [ ] The queue still counts from the synthetic world date, Mon 30 Nov 2026, whatever today is; the header and the verdict say so, and every countdown matches this script.
- [ ] `/monitor` shows only the number of drafts awaiting a human, with no "Oldest pending" age. `/api/monitor` still reports `oldest_pending_age_h`, which grows with the calendar because the seeded drafts date from late November 2026: over 1,000 hours by 11 January 2027. Do not open `/api/monitor` on stage; if asked, the drafts are seeded with the recorded runs, not a neglected queue.
- [ ] The tab icon: the demo serves no favicon, so tabs show the browser's default blank icon. Expected; nothing to fix on the day.
- [ ] The footer's build id: note which commit the deployed demo runs. A redeploy of main follows `docs/deploy.md` and needs the author's word.

## Likely questions, with the short answer

- **"The first holdout scored 0%?"** Yes, pre-registered, and it stands. The agent found all 5 labelled issues and raised 10 more; review judged 8 of the 10 real. The second holdout's key was checked against $0 dry runs before any paid run, and the agent scored 95.8% (`docs/evaluation/holdout-results.md`).
- **"11 of 30 deals are critical. Is that alarm fatigue?"** (The pinned run has 12 critical findings on 11 deals.) The visible test is seeded with 32 issues across 30 deals, 8 of which are clean; it is not a production mix. On the clean deals the agent raised 0 flags in all 3 runs (`docs/evaluation/report.md`, section 3, row 5). The queue shows 7 deals as clear, not 8: the eighth, D-015, is a decoy whose seller is out of office, and the agent's correct action there is a snooze, which the queue lists under snoozed deals until its date.
- **"Why do live runs on `/b` cost more per deal than $0.058?"** The $0.058 is the mean over the 30-deal visible-test runs; a live run reviews one deal on its own, and its cost is on `/b` and in its trace. Check the trace's model calls before quoting a reason.
- **"Did you tune on the test set?"** The agent was tuned on dev. The visible test shares dev's generator and its key is in the repo, so its 100% is an upper bound; the holdouts are the unseen numbers (`docs/evaluation/report.md`, section 1).
- **"What changes for real deal files?"** The world is synthetic, the holdouts are small and written by one model family, and there are no real integrations yet (`docs/evaluation/report.md`, section 8). Shadow mode on live files is the next step (`docs/business-case.md`, section 7).
