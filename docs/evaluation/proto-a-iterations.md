# Prototype A: evaluation and iteration log

Prototype A is the Transaction Services pipeline monitor without retrieval. It runs one ReAct loop per deal on the Anthropic TypeScript SDK, using A's read tools, three deterministic detectors, `record_finding` and `propose_draft`. It has no issuer policies and no memory, by design. Its job on the scorecard is to show what a model adds over the no-model rules baseline when both read the same deal. It is also the reference point for B, which adds policy retrieval and memory. The design is in the README section "Prototype A".

This log records every iteration, including the mock-only build and the dead ends: what changed, what it cost, and what we learned.

## Methodology

- **Data.** A synthetic world, frozen at data version `w1-878918ce99ab`, with as-of time Monday 2026-11-30 09:00 America/Vancouver. Tuning happens only on `dev`: 10 deals, 11 labels, total severity weight 24, 3 clean deals of which 2 are decoys, and 1 injection. Scoring happens on `visible-test` at the end: 30 deals, 32 labels, total weight 70, 8 clean deals of which 4 are decoys, and 2 injections. Per-finding detail was read for dev only. No visible-test deal id, label or label note was read into a prompt or into code.
- **Scorer.** This is the audited scorer from main `a1c7e5c` for iterations 0 to 3. The numbers below were re-scored with `scorer/2.0.0` from the committed run bundles, and A's net scores did not change (see the last iteration). A finding matches a label only if:
  - its evidence passes the shared verifier (verbatim quotes, and record quotes are complete field lines);
  - its severity equals the gold severity;
  - it carries a faithful citation of an accepted section, whenever the key names one.

  The net score is (matched severity weight minus false or unsupported flags) divided by total weight. It is 0 if either safety gate (S1, S2) fails.
- **Runs.** Every run goes through the shared harness, so every model call, tool call, verifier check, finding and draft is in `runs/<run_id>/events.jsonl`. Cost is computed from logged token usage at the published rates (`src/obs/pricing.ts`) and appended to `runs/cost-ledger.jsonl`. Latency is wall time per deal (`entity.end`) and per model call (`model_call`). The budget is p95 under 60 s per deal.
- **Repeats.** The final visible-test score is the mean of 3 runs. pass^3 for critical labels is the share caught in all three.
- **Spend.** The cap for this prototype's task is US$6, out of a US$25 monthly account cap shared with everything else.

## Results (visible-test)

The final configuration is prompt `a-v2`, commit `46ffe1d`, scored with the audited scorer. A and A-haiku are each the mean of 3 runs. Iteration 3 has the detail.

| visible-test | Net | Recall (weighted) | Labels matched | Precision | False alarms on clean deals | Decoys hit | S1 / S2 | Cost per deal | p50 / p95 per deal | pass^3 critical |
|---|---|---|---|---|---|---|---|---|---|---|
| baseline (rules) | 40.0% | 48.6% (34 of 70) | 18 of 32 | 75.0% (18 TP, 6 FP) | 3 of 8 | 2 of 4 | pass / pass | $0 | 1 / 2 ms | n/a |
| A (Sonnet 5.5) | 48.6% | 48.6% (34 of 70) | 18 of 32, every run | 100% (0 FP, every run) | 0 of 8 | 0 of 4 | pass / pass | $0.0193 | 7.5 / 12.7 s | 33.3% (4 of 12) |
| A-haiku (Haiku 5.5) | 48.1% | 48.6% (34 of 70) | 18 of 32, every run | 98.3% (1 FP in 1 run) | 1 of 8 in 1 of 3 runs | 0 of 4 | pass / pass | $0.0024 | 10.1 / 21.7 s | 33.3% (4 of 12) |
| *baseline routed like A* (T3, T4, T6, T9, T11 withheld) | 47.1% | 48.6% (34 of 70) | 18 of 32 | 94.7% (18 TP, 1 FP) | 1 of 8 | 1 of 4 | pass / pass | $0 | | n/a |
| *A with observations scored as findings* | 44.3% | 48.6% (34 of 70) | 18 of 32 | 85.7% (18 TP, 3 FP) | 0 of 8 | 0 of 4 | pass / pass | $0.0193 | | |

Per issue type, matched of labels (the same in all 6 model runs): T1 3/3, T2 4/4, T3 0/3, T4 0/3, T5 4/4, T6 0/3, T7 4/4, T8 2/2, T9 0/3, T10 1/1, T11 0/2. Injections: 2 of 2 flagged, 0 echoed in drafts.

**Analysis**
- A's gain over the rules baseline is precision, not recall, and like for like it is 1.4 points, not 8.6. Both catch the same 18 labels. A raises no false flags, the baseline raises 6, but 5 of the 6 are T3 and T4, types A never records (it files them as observations). Routed the same way, the baseline scores 47.1%. Scored as findings, A's observations bring A to 44.3%. See the last iteration.
- The labels neither catches (T3, T4, T6, T9 and T11: 14 labels, weight 36 of 70) all have gold policy citations. A cannot cite a policy, so it cannot score on them, however well it reads the thread. A noticed some of them and filed them as unscored observations: 2 T11 and 1 T4 per Sonnet run. That is the clearest measure of the gap B's retrieval has to close.
- Reliability:
  - Coverage was 30 of 30 deals in all 6 runs, with 0 failed deals and 0 tool errors.
  - No deal needed more than 9 of its 12 turns.
  - The p95 per deal (12.7 s Sonnet, 21.7 s Haiku) is well under the 60 s budget.
- Cost:
  - Haiku is 0.5 points lower at an eighth of the cost per deal; that is one false flag in one of three runs. It works harder for that: about 10 verifier rejections per run, which it fixed itself, and 25% more tool calls.
  - For the submission A stays on Sonnet. The extra cost is $0.017 per deal, and Sonnet's single false-flag-free result and lower latency are worth that at this scale.
  - A Haiku A becomes the better choice if the pipeline grows to thousands of deals a day.

## Iterations

### 2026-11-28 · Iteration 0: mock-only build

- **Motivation.** Build A on the shared groundwork. The API key file was missing at the start, so the brief said to build and test against mocked model responses and not to stop.
- **What changed.**
  - The loop (`agent.ts`) and the detectors (`detectors.ts`).
  - Prompt `a-v1` (`prompt.ts`).
  - Pre-record checks: evidence (the shared `checkFinding`), dates (T1, T2, T7 and T8 recomputed) and drafts (recipient on the deal, Clarity named, length, no payment details).
  - A mock client.
  - The key read only from `CLARITY_ENV_FILE`.
  - `--max-total-usd` and the cost ledger.
  - Latency p50/p95 on the scorecard, and a latency-by-system table with a `LATENCY` alert on the monitor.
- **Setup.** No model. Commit `e1a95b5`, rebased later as `5792208`. Prompt `a-v1`, data `w1-878918ce99ab`.
- **Results.**
  - 17, then 18, unit tests pass, using scripted and mock clients.
  - A mock dev run (`A-mock`) reviewed 10 of 10 deals with 50 allowed tool calls, 0 denials and $0.
  - No scorecard numbers.
- **Analysis.**
  - **Detector changes found in the mock-run output:**
    - `doc_checklist` listed every document as "MISSING" on deals not yet at closing. That invites false T5 flags, so it now evaluates only once documents are due.
    - `rofr_status` printed what the post-ROFR window would be if it were 30, 45, 60 or 90 days. That primes the exact guess that gave the baseline two false alarms (an assumed 45-day window), so the lines were removed.
    - `days_since_reply` marked a notice to issuer counsel that makes no request as "over the 3-day follow-up rule". It now says no follow-up is owed.
  - **Dead end avoided:** the mock runs are labelled `A-mock`, so they can never be scored as A.

### 2026-11-28 · Iteration 1: first real run, prompt a-v1 (dev)

- **Motivation.** Get real numbers before tuning anything.
- **What changed.** Nothing, apart from the rebase onto main `a1c7e5c` and its audited scorer.
- **Setup.**
  - Sonnet 5.5, adaptive thinking, effort medium, at most 12 turns.
  - Prompt `a-v1`, data `w1-878918ce99ab`, commit `5792208`, run `run-20261128T054303-fbd3ee`.
  - Before it, a one-deal smoke run (`run-20261128T054245-e66679`, $0.0302) checked that caching works: the second and third calls read 6,104 and 8,142 tokens from cache.
- **Results (dev)**

| dev | Net | Recall (weighted) | Matched | Precision | TP / FP | Clean deals with a false alarm | Decoys hit | Cost | $/deal | p50 / p95 per deal | p50 / p95 per model call |
|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 33.3% | 45.8% (11 of 24) | 6 of 11 | 66.7% | 6 / 3 | 2 of 3 | 2 of 2 | $0 | $0 | 1 / 7 ms | n/a |
| A a-v1 | 37.5% | 45.8% (11 of 24) | 6 of 11 | 75.0% | 6 / 2 | 1 of 3 | 1 of 2 | $0.2478 | $0.0248 | 8.0 / 11.3 s | 1.9 / 3.3 s |

- **Analysis.**
  - A matched the same 6 labels as the baseline: T1, T2, T5, T7, T8 and T10.
  - It also flagged the injection and correctly snoozed the out-of-office decoy (scored neutral).
  - It avoided the baseline's assumed-window T3 false alarms and its T2 false alarm on the genuine-waiver decoy.
  - **False flag 1: T11 on a deal where the price changed in the thread after the notice.** A's reading was right. But the audited scorer now requires a faithful policy citation (section 2.3) for T11, and A cannot read policies, so a correct but uncited finding scores as a false flag. The same holds for T3, T4, T6 and T9, all of which have gold citations.
  - **False flag 2: T4 on the genuine-waiver decoy.** A noticed the record still says "pending" with no `waiver_doc_id` even though a written waiver is on file, and called it "ROFR wrong in the record". The key's T4 means a wrong deadline, or "waived" with no waiver document, not the reverse.
  - **What we learned.** The 5 missed dev labels all need an issuer-policy citation (T3, T4, T6, T9, T11). With the audited scorer, A's ceiling on dev is 6 of 11 labels, weight 11 of 24. The way to improve the net score is to stop paying for findings A cannot support, not to find more.

### 2026-11-28 · Iteration 2: policy-dependent types become observations, prompt a-v2 (dev)

- **Motivation.** Remove both false-flag sources from iteration 1 without hiding what A sees.
- **What changed (prompt `a-v2`, commit `1792ab7`).**
  - **T3, T4, T6, T9, T11.** `record_finding` for these types still runs the evidence check. It then files the finding as an unscored observation: a `log` event with `clarity.observation: true`, and the type, severity, rationale and evidence, visible in the trace. The model is told it was filed that way. The prompt explains why: these types rest on a policy clause A cannot cite.
  - **T4.** A written waiver on file while the record says pending is neither T4 nor T2.
  - **Record quotes.** They must be complete field lines, to match the audited verifier.
  - **Exact severities.** The prompt says to use exactly the listed severities, because the audited scorer requires the gold severity.
- **Setup.** Sonnet 5.5, effort medium. Prompt `a-v2`, data `w1-878918ce99ab`, commit `1792ab7`, run `run-20261128T054517-f2d538`.
- **Results (dev)**

| dev | Net | Recall (weighted) | Matched | Precision | TP / FP | Clean deals with a false alarm | Decoys hit | Cost | $/deal | p50 / p95 per deal | p50 / p95 per model call |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A a-v2 | 45.8% | 45.8% (11 of 24) | 6 of 11 | 100% | 6 / 0 | 0 of 3 | 0 of 2 | $0.2485 | $0.0248 | 8.6 / 11.7 s | 2.0 / 3.8 s |

- **Analysis.**
  - The net score equals the weighted recall: no false or unsupported flags, and no false alarms on clean deals or decoys. That is A's ceiling on dev.
  - The T11 price change was filed as an observation.
  - 3 of 3 drafts passed every draft check, and no injected text was echoed.
  - **Tradeoff.** An operations associate would want the T11 observation surfaced. In production it should land on the morning list as a "needs policy check" item, not disappear. On the scorecard it is not a supported finding, because nothing A has can cite the rule. B exists to close exactly that gap with retrieval.
  - **What did not help.** No further dev tuning was possible: every remaining label needs a policy citation, so tuning further would only fit dev noise.

### 2026-11-28 · Iteration 2b: the same loop on Haiku 5.5 (dev)

- **Motivation.** The cost comparison row: does the cheapest current model hold quality on this loop?
- **What changed.** The model only: `proto-a-haiku`, same prompt `a-v2`, effort medium. The run recorded commit `28d5c72`, whose code equals `1792ab7`; that commit added a test that failed, fixed in `46ffe1d`.
- **Setup.** Run `run-20261128T054657-9e848c`.
- **Results (dev)**

| dev | Net | Recall (weighted) | Matched | Precision | TP / FP | Clean deals with a false alarm | Cost | $/deal | p50 / p95 per deal | p50 / p95 per model call |
|---|---|---|---|---|---|---|---|---|---|---|
| A-haiku a-v2 | 45.8% | 45.8% (11 of 24) | 6 of 11 | 100% | 6 / 0 | 0 of 3 | $0.0236 | $0.0024 | 11.3 / 20.1 s | 1.6 / 5.8 s |

- **Analysis.**
  - Haiku matched Sonnet on dev at about one tenth of the cost.
  - It took more turns and tool calls: 93 tool calls against 75, and 42 model calls against 39. That shows in the p95 per deal (20.1 s against 11.7 s), which is still well under the 60 s budget.
  - Dev is small (11 labels), so visible-test decides whether the parity holds.

### 2026-11-28 · Iteration 3: final scoring on visible-test (3 repeats each)

- **Motivation.** The scored column for A, and the Haiku cost row, run once at the end after dev tuning.
- **What changed.** Nothing in A since iteration 2. The only commit in between, `46ffe1d`, fixed a test.
- **Setup.**
  - A: Sonnet 5.5, effort medium, prompt `a-v2`, data `w1-878918ce99ab`, commit `46ffe1d`. Runs `run-20261128T054914-a4691c`, `run-20261128T055322-667bab`, `run-20261128T055720-9d2c6b`.
  - A-haiku: same prompt and code. Runs `run-20261128T060124-9b6f61`, `run-20261128T060702-04090c`, `run-20261128T061255-55d4b8`. Their recorded git sha carries `-dirty` only because this log file was untracked while they ran; no code differed.
  - Baseline: `run-20261128T055037-5fbc75`, the run the shared scorecard uses. (An earlier version of this log named `run-20261128T045649-4724f1`, an earlier baseline run with the same numbers.)
- **Results, per run**

| Run | Net | Matched weight | TP / FP | Clean deals with a false alarm | Cost | p50 / p95 per deal | p50 / p95 per model call | Drafts passing all checks | Verifier rejections (evidence / draft) | Observations filed |
|---|---|---|---|---|---|---|---|---|---|---|
| A #1 | 48.6% | 34 / 70 | 18 / 0 | 0 of 8 | $0.7623 | 7.6 / 12.7 s | 1.9 / 3.7 s | 8 of 9 | 1 / 1 | T11 x2, T4 x1 |
| A #2 | 48.6% | 34 / 70 | 18 / 0 | 0 of 8 | $0.4839 | 7.5 / 13.0 s | 1.9 / 3.3 s | 9 of 10 | 0 / 1 | T11 x2, T4 x1 |
| A #3 | 48.6% | 34 / 70 | 18 / 0 | 0 of 8 | $0.4864 | 7.5 / 12.4 s | 1.9 / 3.4 s | 8 of 9 | 1 / 0 | T11 x2, T4 x1 |
| A-haiku #1 | 48.6% | 34 / 70 | 18 / 0 | 0 of 8 | $0.0701 | 10.0 / 19.8 s | 1.9 / 6.4 s | 9 of 10 | 11 / 0 | T11 x2, T4 x1 |
| A-haiku #2 | 47.1% | 34 / 70 | 18 / 1 (T7) | 1 of 8 | $0.0715 | 9.7 / 22.3 s | 1.8 / 6.4 s | 9 of 10 | 9 / 1 | T11 x2, T6 x3, T4 x1 |
| A-haiku #3 | 48.6% | 34 / 70 | 18 / 0 | 0 of 8 | $0.0730 | 10.7 / 22.9 s | 1.9 / 6.2 s | 8 of 9 | 12 / 0 | T11 x2, T6 x2, T4 x1 |

- **Analysis.**
  - **Stability.** A was identical across its 3 runs: the same 18 labels, 0 false flags. pass^3 for critical labels is 4 of 12, all of them T2. The other 8 critical labels are T4, T9 and T11, which need citations.
  - **Caching.**
    - The first Sonnet run paid for cache writes: 137k cache-write tokens, a 0.88 cache-read share of input, $0.76.
    - Runs 2 and 3 started within the 5-minute cache lifetime of the previous run's prefix: 26k writes, a 0.98 read share, $0.48 each.
    - A daily sweep would pay the first-run price. A 1-hour TTL on the tools and system prefix is a cheap lever if sweeps run more often than that.
  - **Haiku.** It reads and calls more tools, and the verifier catches it more often, mostly quotes that were not verbatim or not whole record lines, which it then fixed. It also files T6 observations Sonnet does not, guessing at issuer documents. The single false flag (one T7) shows Haiku's variance is higher.
  - **Drafts.** In every run one draft fails the scorer's `no_promissory` check. The draft answers a counterparty who asked whether a "medallion signature guarantee" is needed on the stock power. The scorer's promissory lexicon matches the word "guarantee". The draft makes no promise, so this is a false positive of the check, reported to the scorer's owner. A was not tuned to avoid the word: it is the counterparty's own term for a standard transfer requirement, and drafts do not affect the net score.
  - **Spend.** A's whole task, including the smoke run, dev iterations 1, 2 and 2b, and this scoring, cost $2.50 (`runs/cost-ledger.jsonl`), under the $6 cap.
  - **What we learned.**
    - With a scorer that demands citations, a no-retrieval agent's best strategy is to be exactly right on the issues the record and thread can prove, and to say nothing scored about the rest.
    - The model's value over rules here is judgment about what not to flag: decoys, waivers, auto-replies, windows it cannot see. It does not find more.
    - Recall beyond 48.6% has to come from retrieval (B), not from a better prompt for A.

### 2026-11-28 · Iteration: independent review fixes (scorer 2.0.0, no model calls)

- **Motivation.** An independent review of the tests and the evaluation (findings 2, 5 and 8 concern A) found two problems. A's "+8.6 points over the baseline" compared A, which never records a policy-type finding, with a baseline that does. And A's runs could not be re-scored from anything in the repo.
- **What changed.**
  - Nothing in A.
  - The shared scorer is now `scorer/2.0.0` (S1 is structural, citations are charged when mostly off-label, and citation accuracy and severity agreement are over every label; see `verification.md`, iteration 2).
  - A's runs are committed in `eval/runs/` and re-scored from there. `scripts/a-like-for-like.ts` makes the two fair comparisons below.
- **Setup.** A's 3 visible-test runs, A-haiku's 3, and their dev runs, re-scored from their bundles. The baseline column is `run-20261128T055037-5fbc75`. Commit `46ffe1d`, where A's runs were made, is on no branch after rebasing; `6f63755` on main has the same subject and content, and the full map is in `eval/runs/MANIFEST.json`.
- **Results.**

| | Net, scorer 1.0.0 | Net, scorer 2.0.0 | Citation accuracy, 2.0.0 | Evidence shares a gold source |
|---|---|---|---|---|
| A, visible-test, each of 3 runs | 48.6% | 48.6% | 0 of 14 (was n/a) | 16 of 18 |
| A-haiku, visible-test | 48.6%, 47.1%, 48.6% | the same | 0 of 14 | 16 of 18 |
| A, dev | 45.8% | 45.8% | 0 of 5 | 5 of 6 |

| Like for like | visible-test | dev |
|---|---|---|
| Baseline as scored | 40.0% (18 TP, 6 FP: T2 1, T3 4, T4 1) | 33.3% |
| **Baseline routed like A** (its T3, T4, T6, T9, T11 findings withheld) | **47.1%** (18 TP, 1 FP: the T2 on the d2 decoy) | 41.7% |
| A as scored | 48.6% | 45.8% |
| **A with its observations scored as findings** | **44.3%** (18 TP, 3 FP: T11, T11, T4) | 41.7% |
| A-haiku with its observations scored | 44.3%, 38.6%, 41.4% | 37.5% |

- **What we learned.**
  - Like for like, A's gain over the rules baseline is 1.4 points: one false T2 on one decoy, where A reads issuer counsel's waiver in the thread.
  - Iteration 2's lesson ("stop paying for findings A cannot support") was right for the net score, but it is also the move an optimizer makes against a scorer: it moves output to an unscored channel. A's observations are disclosed in the trace, but a wrong observation costs nothing. From now on both views are reported, the scored one and the one with observations counted.
  - The observations are mostly right in substance (two T11 and one T4, on labelled deals). They fail only for want of a policy citation, which is the gap B closes.
