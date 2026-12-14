# Router round: the query router on the held-out set

Pre-registration: `router-round-prereg.md` (committed before any run on the set), and its amendment 1 (committed after the smoke run, before any run on splits A or B).

**Verdict: no clear win. The agent keeps BM25 top 3 (C0) for every kind.**

Two of the adopt rule's six conditions fail:
- **Condition 1, the primary test.** On the 51 change-of-control positives, the router completes the terms in 89 of 153 draws and C0 in 73. That is +10.5 points. The exact sign-flip test gives p = 0.093, so the gain is not significant.
- **Condition 6, the synthetic gate.** In all 3 draws, the reranker drops a §3.3 deciding section that BM25 delivers on B's own ROFR checks.

The secondary analysis on all 136 graded positives is not significant either: +4.4 points, p = 0.108. Change of control contributes most of the gain (16 of the net 18 draws). The reranked routes (ROFR and assignment) show no clear improvement. Under the corrected key v2 this secondary became 263 vs 238 of 405, p = 0.026 (`heldout-fix.md`); key v2 is exploratory.

**Measured cohort.** The frozen set has 78 agreements; 6 are the smoke split, used for a single-draw check only. The measured runs cover 72 held-out CUAD commercial agreements, three draws per arm per measured question. "Complete" means all graded terms were stated, in a single-question citation harness.

## 1. What ran

| | |
|---|---|
| Set | The held-out set (`heldout-set.md`): 78 CUAD agreements, of which the 72 in splits A and B were measured (the 6 smoke agreements only in the smoke run); settled key and rubric, frozen. The corpus is loaded with `CLARITY_REALISM_CORPUS=heldout`, which checks it against `FROZEN.sha256` on every load. |
| Arms | **C0**: B's citation step on BM25 top 3. **R**: the frozen router. ROFR and assignment go to **A2** (Haiku listwise rerank of BM25 top 20, keeping 3). Change of control goes to **A1** (the whole agreement in one cached block, no search tool). Co-sale would go to C0, but the set has no co-sale questions. |
| Model | `claude-sonnet-5-5`, effort medium, rr-v2 rules. This is the miss analysis's fixed harness. |
| Draws | 3 per arm and question, in a rotating order. Each draw runs a fresh rerank with its own cache. |
| Stage 1 (primary) | The 72 change-of-control questions on A and B: 51 graded positives, 20 none, 1 disputed. The smoke re-pricing shrank the population to this, as below. |
| Stage 2 (amendment 1, secondary) | The 85 ROFR and assignment positives and their 5 disputed rows. It fit the budget left after stage 1. |
| Not run | The 51 ROFR and 3 assignment "none" questions, as registered. |

**Re-pricing.** The smoke run cost $0.77 and priced the main population as follows. The budget left was $22.23 ($24 − $0.77 − $1.00 kept back).

| Population | Price | Fits? |
|---|---|---|
| 162 questions | $23.17 | no |
| 156 questions | $22.27 | no, by $0.04 |
| 72 change-of-control questions | $10.77 | yes |

So the pre-registered shrink order made change of control the primary. Stage 2 was priced at $12.41 against $13.82 left after stage 1, and ran.

## 2. Results

All counts are draws: 3 per question. "Complete" means every graded rubric term is stated in the summary.
- Terms were graded in code (rubric-v1.3 prose grade). No term needed the judge, so no judge call was made.
- Strict and clause grades use the settled key.
- Cold cost re-prices each A1 draw that read the agreement cache as if it had written it. That is the price of a one-off question.

### 2.1 By kind and overall

| Kind | Arm | Positives: complete | Terms stated | Settled strict | Clause | Off-label cites | Correct none | Unfaithful | $/question (cold) | p50 / p95 s |
|---|---|---|---|---|---|---|---|---|---|---|
| Change of control (primary) | C0 | 73/153 (47.7%) | 346/495 | 142/153 | 145 | 4 | 59/60 | 0 | 0.0184 | 3.3 / 5.8 |
| | R (A1) | **89/153 (58.2%)** | 382/495 | 150/153 | 150 | 6 | 60/60 | 0 | 0.0204 (0.0487) | 2.6 / 5.1 |
| Assignment | C0 | 101/201 | 504/678 | 195/201 | 195 | 0 | — | 0 | 0.0098 | 2.3 / 4.6 |
| | R (A2) | 104/201 | 508/678 | 198/201 | 198 | 0 | — | 0 | 0.0095 | 2.8 / 5.4 |
| ROFR | C0 | 16/54 | 121/198 | 54/54 | 54 | 0 | — | 0 | 0.0107 | 2.5 / 5.0 |
| | R (A2) | 15/54 | 117/198 | 54/54 | 54 | 0 | — | 0 | 0.0093 | 3.1 / 4.2 |
| All 156 measured | C0 | 190/408 (46.6%) | 971/1371 | 391/408 | 394 | 4 | 59/60 | 0 | 0.0138 | 2.5 / 5.5 |
| | R | 208/408 (51.0%) | 1007/1371 | 402/408 | 402 | 6 | 60/60 | 0 | 0.0144 (0.0273) | 2.7 / 5.1 |

Notes on the table:
- **Off-label citations.** All of R's come from two questions, in every draw: `HO-C41` para-22 and `HO-C58` para-17. Each was cited beside the accepted sections, so strict still passes. C0's 4 come from `HO-C30` and `HO-C35`.
- **Verifier retries.** C0 needed 24 retries and R 15. The counter includes citation-verifier retries as well as format retries. Neither arm had a malformed answer or a no-answer.
- **Reranks.** The reranker had no errors. It was filled from BM25 29 times.

### 2.2 Exact paired tests (per question, d = router's complete draws − C0's, from −3 to +3)

| Test | n | Σd | Non-zero | Router ahead / C0 ahead | Sign-flip p | Sign-test p |
|---|---|---|---|---|---|---|
| **Primary: change of control, terms complete** | 51 | +16 | 19 | 13 / 6 | **0.093** | 0.167 |
| Settled strict, change of control | 51 | +8 | 5 | 4 / 1 | 0.375 | 0.375 |
| Correct none, change of control | 20 | +1 | 1 | 1 / 0 | 1 | 1 |
| Secondary: all 136 positives, terms complete | 136 | +18 | 34 | 21 / 13 | 0.108 | 0.229 |
| — agreement level (69 agreements) | 69 | +18 | 30 | 18 / 12 | 0.118 | 0.362 |
| — ROFR (Holm) | 18 | −1 | 1 | 0 / 1 | 1 (1) | 1 |
| — assignment (Holm) | 67 | +3 | 14 | 8 / 6 | 0.729 (1) | 0.791 |
| — change of control (Holm) | 51 | +16 | 19 | 13 / 6 | 0.093 (0.280) | 0.167 |
| — split A / split B | 67 / 69 | +6 / +12 | 16 / 18 | 10/6, 11/7 | 0.461 / 0.186 | — |
| Settled strict, all 136 | 136 | +11 | 7 | 6 / 1 | 0.156 | 0.125 |
| Settled clause, all 136 | 136 | +8 | 6 | 5 / 1 | 0.281 | 0.219 |

**Bootstrap intervals** (descriptive, not pre-registered): a 95% paired bootstrap over questions gives +10.5 points [−0.7, +21.6] for change of control and +4.4 [−0.5, +9.6] for the whole router.

**Draw by draw**, change of control, complete draws:

| Draw | R | C0 |
|---|---|---|
| 1 | 32 | 24 |
| 2 | 30 | 25 |
| 3 | 27 | 24 |

### 2.3 The adopt rule

| Condition | Result | Holds |
|---|---|---|
| 1. Primary: router ahead on terms complete, sign-flip p < 0.05 | Σd +16, p = 0.093 | **no** |
| 2. No citation loss: C0 not ahead on settled strict at p < 0.05 | R 150 vs C0 142, p = 0.375 | yes |
| 3. Correct none at least C0's − 3 | 60 vs 59 of 60 | yes |
| 4. Unfaithful citations at most C0's + 3 | 0 vs 0 | yes |
| 5. Cold cost at most 3× C0's, and p95 under 30 s | 2.65× on the 71 non-disputed change-of-control questions, p95 5.1 s (whole router 1.98×) | yes |
| 6. Synthetic gate: router ≥ BM25 on dev and visible-test in each draw | 102 vs 107 and 330 vs 340, in all 3 draws | **no** |

The whole-router analysis (amendment 1) also fails conditions 1 and 6.

### 2.4 Synthetic gate (`eval/realism/router-round/synthetic.json`)

Only the ROFR-family plan checks go through A2; every other check uses BM25.

| Split | BM25 deciding sections | Router | Change |
|---|---|---|---|
| Dev | 107 of 109 | 102 | 5 lost, 0 gained |
| Visible-test | 340 of 345 | 330 | 10 lost, 0 gained |

- **What is lost.** Every lost section is §3.3 on `rofr_watch` or `rofr_deadline_record`, the same loss the retrieval round found.
- **Repeatability.** The 3 draws agree exactly.
- **The T9 sensitivity** (sending `issuer_restrictions` to A2 as well) changes nothing.

### 2.5 Disputed rows (reported apart, under the yes reading)

The two arms agree on all six disputed rows, in every draw:
- **Both pass the yes reading:** `HO-C34`-change_of_control (11.17), `HO-C56`-rofr (preamble) and `HO-C78`-assignment (para-6 and para-7).
- **Both answer none:** `HO-C24`-rofr, `HO-C39`-rofr and `HO-C60`-assignment.

## 3. Reading

- **Change of control.** Giving the model the whole agreement keeps the direction the offline routing analysis found, and is a little larger: +10.5 points on terms complete, ahead in both halves (+7 on A, +9 on B), with 8 more strict passes. At 51 questions the round had about 39% power for a +10-point gain, and the interval runs from about 0 to +22 points. So the result neither confirms nor rules out a gain of the size seen.
- **ROFR and assignment.** The reranker shows no clear improvement on the held-out set: 15 vs 16 of 54 draws (ROFR) and 104 vs 101 of 201 (assignment). On B's synthetic ROFR plan checks it still drops §3.3. The reranker half of the router has no support.
- **Cost.**
  - Estimated cold agreement-context cost, on the 71 non-disputed change-of-control questions the cost guard averages (51 positives and 20 none): A1 $0.049 per question against C0's $0.018 (2.65×). On the 51 positives alone, where the primary effect was measured, the same estimator gives $0.054 against $0.011 (5.06×). Quote a ratio only with its population.
  - In this run, draws 2 and 3 read draw 1's cached agreement, so the measured cost was $0.020.
  - In the deal agent, the agreement would be written once per deal and read by each check.

## 4. Limits

The pre-registration's section 9 applies. In addition:
- **The primary population is 51 questions,** because the smoke run priced the 156-question scope $0.04 over the budget. Its power for +10 points is 0.39, not the whole router's 0.82.
- **Stage 2 was added after the smoke run** and before any measured result. It is secondary by registration.
- **No judge verdict was needed,** so terms the code could not see as broadened were all graded in code.

**Departures from the pre-registrations.** None of these changes any reported value.
- No exact McNemar per draw on settled strict was produced (`router-round-prereg.md`).
- The retrieval round's recorded A2 pass is not reported beside the fresh synthetic draws (`router-round-prereg.md` §5.3).
- Held-out build: `select.ts` carries the A/B turn across strata, where `heldout-prereg.md` says splits alternate within each stratum.
- Held-out build: `settle.ts` throws on a bad reading instead of rerunning it once, as `heldout-prereg.md` says.

## 5. Spend

The round spent **US$14.86** of its $24 cap. Every call was recorded; none was of unknown cost.

| Part | Calls | Cost |
|---|---|---|
| Smoke run | 92 | $0.77 |
| Synthetic gate (Haiku) | 129 | $0.03 |
| Stage 1 | 642 | $8.38 |
| Stage 2 | 702 Sonnet and 308 Haiku | $5.67 |
| Judge | 0 | $0 |

The round ledger is `eval/realism/router-round/ledger.jsonl` (1,873 lines).

**Shared ledger.**
- Each invocation reserved its share of the cap in the local D1 spend ledger and settled it at the end. This is the ownership ablation's node:sqlite path.
- The file is the DB binding's: `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/9ba2b04b….sqlite`. Its name is workerd's `idFromName` of the DB binding's `database_id`, which `localD1File` now computes and checks.
- To make room for the round, the local cap was raised from 25 to 36 in the working tree only, and put back after the round.

## 6. Files

| File | What it is |
|---|---|
| `scripts/realism/router-round-{lib,cite,synthetic,price,report,judge}.ts` and `scripts/realism/heldout/corpus.ts` | The round's code |
| `test/router-round.test.ts` | Its tests |
| `eval/realism/router-round/cite-{smoke,main,main-s2}.json` | The runs |
| `eval/realism/router-round/summary-main.json` | The primary and the adopt rule |
| `eval/realism/router-round/summary-main+main-s2.json` | The whole router (secondary) |
| `eval/realism/router-round/summary-smoke.json` | The smoke check |
| `eval/realism/router-round/price.json` and `price-stage2.json` | The re-pricing |
| `eval/realism/router-round/synthetic.json` | The synthetic gate |
| `eval/realism/router-round/power.json` | The power table |
| `eval/realism/router-round/ledger.jsonl` | The round ledger |
