# Router round: pre-registration

Written and committed before any agent, retriever or reranker has run on the held-out set, and before this round's run scripts exist. Base: main `9886d23` plus the held-out set's four commits (`heldout-prereg.md`, `heldout-set.md`). The only code in this commit is the round's statistics and spend library (`scripts/realism/router-round-lib.ts`) and a $0 power script that reads only the committed set's saved draws (`scripts/realism/router-round-power.ts`, `eval/realism/router-round/power.json`).

## 1. Why this round

The query-routing scout scored every class router over the four retrievers the retrieval round measured, offline and post hoc, on the 63 committed real-agreement questions. A class router sends every question of one kind to one retriever. The best router on the committed tune half was ROFR → A2, assignment → A2, change of control → A1, co-sale → C0. On the test half it tied the control on citations (27 of 27). On terms complete it scored 18 of 27 against the control's 16, inside the control's own spread of 15 to 19 across repeat draws. It cost about 2.4 times as much per question. That router was frozen on 2026-12-13, before the held-out set existed. This round tests it once, on 72 agreements that nothing so far has been tuned on.

## 2. Hypotheses

- **H1 (primary).** On the held-out set's graded positives, the frozen router gives terms-complete answers on more draws than the control, paired by question.
- **H2 (by route, secondary).** The gain, if any, comes from the whole-policy route on change of control (A1) and from the reranker on ROFR and assignment (A2).
- **H3 (guards).** The router loses no citations, does not invent change-of-control answers where there are none, stays within 3 times the control's cost with p95 under 30 s, and loses no synthetic deciding section on B's own plan checks.
- **H0 (expected).** The held-out build's power note (`heldout-set.md` section 8) and the offline estimate both point to no difference beyond noise, or a small one.

## 3. The router, frozen

| Question kind | Route | Arm as run in the retrieval round (`retrieval-round.md` section 2) |
|---|---|---|
| ROFR | **A2** | BM25 top 20 → Claude Haiku 5.5 listwise rank → first 3, on the first message and on every search; the none check's second look uses plain BM25 |
| Assignment | **A2** | as above |
| Change of control | **A1** | every section of the agreement in document order, in one cached block ahead of the question; no search tool and no none check; the first rule of the prompt replaced as in `retrieval-round.ts` (`SYSTEM_A1`) |
| Co-sale | C0 | not exercised: the held-out set has no co-sale question |

**Control, C0:** B's citation step today. BM25 top 3 for the kind's fixed query in the first message, the search tool, the none check, the verifier with address hints, and one retry.

**Common to every arm:**
- `claude-sonnet-5-5` at effort medium, `max_tokens` 8,000, and the `rr-v2` rules, checked byte for byte against `scripts/realism/real-rules-eval.ts` at start-up;
- a turn budget of 4, plus 1 after a retry and 1 after a none check;
- the retrieval round's reranker code: `RERANK_SYSTEM`, `rerankPrompt`, `parseRankedId`, `PULL_DEPTH` 20;
- the miss analysis's fixed harness (`miss-analysis-cite.ts`, after the retrieval round's review findings 2 and 5): one answer per model response, the answer's shape validated, a malformed answer rejected like a verifier failure, and accepted citations keeping their quotes.

**One difference from the retrieval round.** That round's citation run reused the rankings of a retrieval-only pass. Here no retrieval-only pass runs on the set, and each draw reranks afresh, with one rerank cache per draw. So each draw samples the whole system, as a deployed router would.

## 4. Population

- **Corpus.** `$CLARITY_REALISM_DIR/heldout/`, copied byte for byte from the held-out build's data folder. Its sha256 is checked against `eval/realism/heldout/FROZEN.sha256` every time it loads, and a mismatch stops the script.
- **Measured: splits A and B.** Nothing is tuned in this round, so both halves are measured together. A and B are also reported separately, as description.
  - **Primary population: the 136 graded positives**, of which 18 are ROFR, 67 assignment and 51 change of control. A + B have no other positives.
  - **The 20 change-of-control "none" questions,** for correct "none". They check that whole-policy reading does not invent change-of-control answers.
  - **The 6 disputed rows** (HO-C24 ROFR, HO-C39 ROFR, HO-C56 ROFR, HO-C60 assignment, HO-C78 assignment, HO-C34 change of control) are run and **reported apart**: what each arm answered, against the broader ("yes") reading. They are in no test. The adjudicator settled no positive, so no positive needs a separate adjudicated-row split.
  - **Total: 162 questions,** the held-out report's recommended 156 plus the 6 disputed.
- **Not run:** the 51 ROFR and 3 assignment "none" questions. They are left out for cost, as the held-out report recommends.
- **Smoke split** (18 questions on 6 agreements): used only to check the corpus switch and the harness, and to re-price the round. It is never measured.

## 5. Measures

### 5.1 Primary

- **Terms complete.** The answer's summary states every graded term of its question. This is the rubric-v1.3 prose grade (`gradeProse` in `rubric-lib.ts`) against `eval/realism/heldout/rubric.json`.
  - Terms that code cannot decide go to the existing Haiku judge (`JUDGE_SYSTEM`, `judgePrompt`, `parseVerdict` in `rubric-judge.ts`). The judge is called for every such term before grading, and its verdicts are cached.
  - A term still undecided counts as not stated, and is listed apart.
- **Per question:** k_R and k_C, the number of complete draws of 3 for the router and the control, and d = k_R − k_C, between −3 and +3.
- **Test:** the **exact two-sided sign-flip (paired permutation) test** on d over the 136 graded positives, at α = 0.05 (`signFlipExact` in `router-round-lib.ts`). Under the null, each question's |d| takes either sign with chance ½. The distribution of Σ d is enumerated exactly, and p = P(|S*| ≥ |S|).
- **Why sign-flip, and why all positives.** The held-out report left both choices to this pre-registration (`heldout-set.md` section 9).
  - The router is adopted or rejected as a whole, so its primary population is every question it routes.
  - The sign-flip test uses the size of each paired difference, where the sign test uses only its sign.
- **Power** (`eval/realism/router-round/power.json`). This uses the held-out build's model, with the exact tests, two-sided, p < 0.05, 2,000 simulations:

  | Net gain in per-draw complete rate | 136 positives, sign-flip (primary) | 136, sign test | 51 change of control, sign-flip | 51, sign test |
  |---|---|---|---|---|
  | 0 (false win) | 0.012 | 0.014 | 0.022 | 0.014 |
  | +5 points | 0.33 | 0.20 | 0.13 | 0.08 |
  | +10 points | **0.82** | 0.63 | 0.39 | 0.20 |
  | +15 points | 0.98 | 0.91 | 0.68 | 0.44 |
  | +20 points | 1.00 | 0.99 | 0.85 | 0.63 |

  The primary test can detect a +10-point gain. A gain the size of the offline estimate (about +7 points) has about a coin's chance. Change of control alone is powered only for +20 points or more, and ROFR (18) for nothing short of very large effects.

### 5.2 Secondary (none of these is an adopt condition except where section 6 says so)

- **Terms complete by kind,** with the same exact test, and Holm across the three kinds. Also:
  - the exact sign test on the primary population (the test the held-out build planned);
  - an agreement-level sign-flip test on d summed over each agreement's graded positives, because questions share agreements;
  - terms stated (a count);
  - split A and split B separately.
- **Settled strict found-and-cited** on the positives (`grade` with `settledLabel`, strict), and its clause-level form. This uses the same exact test on per-question pass counts, plus exact McNemar per draw as description.
- **Correct "none"** on the 20 change-of-control "none" questions, per draw.
- **Off-label citations:** faithful citations, on positives, of a section outside the settled key's accepted set.
- **False citations:** unfaithful citations in final answers.
- **Cost per question** (Sonnet plus reranks), as measured and **cold**.
  - The cold figure re-prices each A1 draw as though it paid its agreement's cache write itself, at 1.25 times input instead of the cache-read rate. With 3 draws back to back, later draws read a cache that the first wrote.
  - Inside the deal agent, the write would be paid once per deal, so the true cost lies between the two figures.
- **Latency:** p50 and p95 per question-draw, reranks included.
- **Behaviour:** turns, searches, none checks, retries, rerank fills, malformed answers and missing answers.
- All of the above **per kind and overall**, and the route actually used for each record.

### 5.3 The synthetic gate (B's own plan checks, retrieval only)

- **Why.** In the retrieval round, A2 lost synthetic deciding sections, mostly §3.3 on the ROFR checks: 13 lost and 7 gained over both splits. The query-routing design makes passing this a condition: "A2 must clear the §3.3 loss to pass."
- **What runs.** On the synthetic dev and visible-test plan checks, the router's plan-step retrieval:
  - the ROFR-family checks (`rofr_watch` T2, `rofr_deadline_record` T4, `post_rofr_window` T3) go through A2;
  - every other check keeps BM25.

  Each deal's deciding sections delivered are counted against BM25's, in **3 fresh rerank draws**. The retrieval round's recorded A2 pass is reported beside them.
- **Sensitivity.** The same with `issuer_restrictions` (T9) also sent to A2, reported only.

## 6. Adopt rule

The router **clearly wins**, and the change to the agent is designed for the author's decision, only if **all** of these hold:

1. **Primary.** The router is ahead on terms complete over the 136 graded positives, with the exact sign-flip test at two-sided p < 0.05.
2. **No citation loss.** On settled strict over the 136 positives, the control is not ahead with exact sign-flip p < 0.05.
3. **No invented change-of-control answers.** Over the 20 "none" questions × 3 draws, the router's correct "none" count is at least the control's minus 3.
4. **No new false citations.** Unfaithful citations in final answers, over all measured draws: the router's count is at most the control's plus 3.
5. **Cost and latency.** The router's cold cost per question over the 156 measured questions is at most 3 times the control's, and its p95 is under 30 s.
6. **Synthetic gate.** In each of the 3 fresh draws, the router's deciding sections delivered are at least BM25's on dev and on visible-test.

**Verdicts:**
- **Adopt candidate:** all six hold. The agent change is designed (size, re-validation and its cost, demo risk) and held for the author. Nothing is built.
- **Content gain, gate failed:** condition 1 holds and another fails. No build; the report names the failed condition.
- **No clear win:** condition 1 fails. The router stays a panel talking point, with this round's numbers on the backup slide.

A single kind's route that wins after Holm, while the whole router does not, is reported as a candidate for a later round, not as an adoption. It would be a sub-router chosen after seeing these results.

## 7. Spend and guard

- **Cap: US$24 for all model calls of the round,** as approved: the smoke run, the synthetic gate, the main run and the judge.
- **The round's guard** is `router-round-lib.ts`, the retrieval round's per-call design with graph round 3's additions:
  - before each call, the round ledger's spend so far plus the call's worst case must stay within $24. The worst case takes input at 2.4 characters per token plus 10%, times 1.25 where a cache may be written, and output at `max_tokens`. Otherwise the run stops before sending;
  - calls run one at a time, and one invocation holds the round at a time (a lock file);
  - a ledger line that does not parse stops the round;
  - a call that may have been billed without a usable answer is written at its worst case.

  The ledger is `$CLARITY_REALISM_DIR/ledger.jsonl`, outside the repo; it is copied into `eval/realism/router-round/` at the end.
- **The shared spend ledger.** Each paid invocation reserves the round's remaining headroom in the local D1 `spend_ledger` and settles at what it spent.
  - It writes through node:sqlite on the local D1 file, as the ownership ablation did, because wrangler's local proxy cannot listen in this sandbox.
  - December already counts $10.91 in this checkout's ledger, including an open $4.40 reservation from 2026-12-11 that this round did not make and leaves as it is. So, as the author decided, the checkout's local `MONTHLY_SPEND_CAP_USD` is raised from 25 to 36 for this round only. That edit is never committed, exported or deployed. The round's own guard stays at $24.
- **Expected cost,** from the held-out report's per-question figures: about $20 for 156 questions, about $0.6 for the 6 disputed rows, about $0.5 for the smoke run, under $0.2 for the synthetic gate and under $0.2 for the judge.
- **Re-pricing after the smoke run.** The smoke run is 18 questions × C0 and the router × 1 draw.
  1. The main run is priced from the smoke records' mean cost per question by kind and route (A1 at its cold cost), times 3 draws, times 1.15.
  2. It runs at 162 questions only if that price fits within $24 less the spend so far less $1.00 (kept for the synthetic gate, the judge and overshoot).
  3. Otherwise the 6 disputed rows are dropped (156).
  4. Then the round shrinks to the 72 change-of-control questions: 51 positives, 20 "none" and 1 disputed. The primary population then becomes the 51 change-of-control positives, under the same test and adopt rule, and the cost condition is judged on change of control.
  5. If even that does not fit, nothing more runs and the report says so.
- **Stopping rule.** If the guard stops the main run, the analysis uses only questions with all 3 draws of both arms (`completeSets`), and says so.

## 8. Procedure, in this order

1. Commit this file (with the statistics library and the power script).
2. Commit the run code, with tests, and no model call on the set:
   - the corpus switch (`CLARITY_REALISM_CORPUS=heldout` in `loadCorpus`);
   - the citation runner with arms C0, A1, A2 and R (the router);
   - the synthetic gate script;
   - the report script.
3. Copy the corpus into the round's data folder and check its sha256.
4. **Smoke** (smoke split, 1 draw, C0 and R). It checks that:
   - the switch loads the held-out corpus (78 agreements, 234 questions, issuers `HO-*`) and that hashes match;
   - every record has an answer or a recorded reason;
   - A1's first message holds the whole agreement;
   - grading (strict, clause, terms, judge) runs end to end.

   A harness fault found here is fixed and the smoke run repeated. Any fix that changes an arm is recorded as an amendment, committed before step 6.
5. **Synthetic gate,** 3 fresh draws.
6. **Main run:** C0 and R × 3 draws × the re-priced population.
   - Questions are grouped by agreement.
   - Within a question, draws and arms are interleaved in a rotating order (C0, R; R, C0; C0, R), as in the miss analysis.
7. **Grading and report,** with no model call except judge calls for undecided terms. The output is `eval/realism/router-round/summary.json` and `docs/evaluation/router-round.md`.

## 9. What this round cannot show

- **It is the single-question citation harness, not B's deal agent.** The deal agent has another prompt and tool set and several checks per policy. There, A1's cache write would be paid once per deal.
- **The terms grade is a prose grade** of a short summary. It understates content the model knew but left out.
- **The labels are two model readers and a model adjudicator** (`heldout-set.md` section 10), not lawyers.
- **CUAD's commercial contracts are not shareholder agreements.** There is no co-sale question, and ROFR has 18 measured positives, so the co-sale route and most of the ROFR route are untested.
- **The power is modest.** A null result rules out a gain of +10 points or more for the whole router (82% power) and of +20 points or more on change of control (85%). It does not rule out smaller gains.

## Amendment 1: re-pricing result and a cost-only second stage

Committed after the smoke run and before any run on splits A or B. The smoke run's answers are not measured, and only its costs informed this amendment.

**The pre-registered re-pricing** (`scripts/realism/router-round-price.ts`, `eval/realism/router-round/price.json`):

| | |
|---|---|
| Spent | $0.77 on the smoke run |
| Budget left for the main run | $24 − $0.77 − $1.00 = $22.23 |
| 162 questions | priced at $23.17 |
| 156 questions | priced at $22.27, $0.04 over the budget |
| The 72 change-of-control questions | priced at $10.77, which fits |

**So the pre-registered rule applies as written:**
- the main run is the 72 change-of-control questions;
- the primary population is the 51 change-of-control positives;
- the test and adopt rule are unchanged, with the cost and latency condition judged on change of control.

**The verdict is decided on this stage alone.**

The price is high for ROFR and assignment because the smoke split's means for those kinds are dominated by "none", missed and disputed questions. These take three or four turns and the none check. Those kinds' measured questions are almost all positives, which answer in one or two turns.

**Stage 2, added here: the ROFR and assignment questions,** run only if they fit.
1. **When it runs.** After stage 1, stage 2 is priced by the same rule: the smoke means × 3 draws × 1.15, against $24 less the spend so far less $1.00. It runs whatever stage 1's results are.
   - No stage-1 grade, test or summary is computed until stage 2 has been run or ruled out on price.
   - The runner's per-record console line is not read for this decision.
2. **Population:**
   - the 18 ROFR and 67 assignment graded positives, plus the 5 ROFR and assignment disputed rows: 90 questions;
   - if that does not fit, the 85 positives;
   - if that does not fit either, stage 2 does not run.
3. **Run.** The same arms, draws, order and harness as stage 1, in its own run file (`--tag main-s2`).
4. **Analysis, all secondary:**
   - the whole router on the 136 graded positives (stage 1's 51 plus stage 2's 85): the exact sign-flip test, the per-kind and agreement-level tests, and the six conditions of section 6 on the 156 measured questions;
   - it is reported beside the primary, and cannot by itself produce an "adopt candidate";
   - if it clears all six conditions while the primary does not, it is reported as a candidate for a confirmatory round.

**A measurement fix in the cold cost (no arm changes).**
- **The problem.** The smoke records show that turn 1 of an A1 call also reads the cached system prompt (840 tokens), warmed by earlier calls. Taking an agreement's block as turn 1's write plus read would re-price that system prompt as a write too.
- **The fix.** The block is now the largest turn-1 cache write among the question's A1 draws (`agreementBlocks`), falling back to write plus read only if no draw wrote. This lowered the smoke A1 cold mean from $0.0284 to $0.0267 per question.

**Smoke checks passed:**
- the corpus switch loads 78 held-out agreements, hash-checked;
- 36 of 36 records answered, with no malformed answers;
- every A1 first message holds the whole agreement;
- 18 Haiku reranks, with no errors and 1 BM25 fill;
- grading ran end to end, with no undecided term;
- the shared ledger reserved and settled at $0.7714.
