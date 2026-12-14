# Held-out key correction and blind rescore of the router round

Pre-registration: `heldout-fix-prereg.md`. It was committed before any arm-level result through the corrected key was seen, and its section 10 records the amendments made before blinding.
Results: `eval/realism/heldout-fix/summary.json`, from `npx tsx scripts/realism/heldout/rescore-report.ts --unblind`.
Everything here is post hoc relative to the router round (`router-round.md`).

**Status: exploratory.** Key v2 is kept for exploratory comparison and was not adopted as the held-out key. Its independent review found remaining citation and entailment defects, which key v3 (`heldout-keyfix.md`) addressed; key v3 is exploratory too. The frozen key (key v1, `eval/realism/heldout/FROZEN.sha256`) remains the held-out key of record.

## Summary

**The change-of-control result does not move.**

| | Router (R) | C0 | Of | Questions R better / C0 better | Exact p |
|---|---|---|---|---|---|
| Frozen key | 89 | 73 | 153 | 13 / 6 | 0.093 |
| Corrected key | 104 | 88 | 150 | 12 / 4 | 0.0503 |

- The net gain is the same +16 draws.
- The point estimate barely moves: from +10.5 to +10.7 points.
- p falls to the threshold but does not cross it.
- It is still not significant at the pre-registered 0.05. It is one question away from being so, so quote the exact p.

**The secondary on all positives does move.** On the frozen key it was 208 vs 190 of 408 (+4.4 points, p = 0.108). On the corrected key it is 263 vs 238 of 405 (+6.2 points, p = 0.026). The agreement-level sensitivity, which is post hoc, gives p = 0.040. Change of control supplies 16 of the 25 net draws. ROFR and assignment remain individually unclear (Holm p 0.84 and 0.69). So the router report's sentence "The secondary analysis on all 136 graded positives is also null" no longer holds.

**The decision does not change.** The router is not adopted, because the synthetic gate failed on every draw, and no key correction touches that. The panel wording's lead and its reranking line hold under the pre-registered conditions, with corrected numbers and the review's wording fixes (section 6).

## 1. What changed in the key (prereg section 3)

The rubric's grading terms were replaced by atomic facts. Each fact has an actor, a trigger and a consequence, and a deadline is a fact of its own. There are 139 rows and 583 facts, of which 371 are graded. 63 rows were re-read against the whole agreement: every change-of-control positive and every row the review names. The files are `eval/realism/heldout/fix/facts.src`, `facts.json` and `key-v2.json`, with hashes in `FIX.sha256`.

**Verdict moves:**
- HO-C53 change of control: positive → scope-disputed. It is reported apart: R 3, C0 3 of 3 on its "yes" reading.
- HO-C24 and HO-C39 ROFR: disputed → none. Both arms are correct on "none" on every draw.
- HO-C60 assignment: disputed → none. Both arms are correct on "none" on every draw.
- HO-C34 change of control, HO-C56 ROFR and HO-C78 assignment stay disputed.

**Sections and conventions.**
- The nine defective keys get required-section groups. Every other row keeps its frozen sections.
- The conventions the prereg left open (ROFR exercise periods, termination rights in assignment clauses, bracketed context) are stated at the top of `facts.src`.

**No newly eligible question lacks saved answers.** The measured set spans 72 agreements. The 135 corrected positives span 69 of them.

## 2. Readers and adjudication (prereg section 4)

**Readers.** No other model family can run in this environment, so both readers are Claude models. They see only the labels S1–S6, which are shuffled per question. They never see arm or draw.

| Reader | Model | Fixtures right | False positives credited | Contradictions caught | Read | Cost |
|---|---|---|---|---|---|---|
| A | `claude-opus-5-5` | 26 of 27 | 0 of 6 | 13 of 13 | all 136 questions | $5.15 |
| B | `claude-fable-5-2` | 27 of 27 | 0 of 6 | 13 of 13 | 44 of 51 change-of-control questions | $3.81 |

- **Reader A's fixture miss** is a defect in the fixture: it leaves out "in good faith".
- **Reader B's coverage.** The $10 guard stopped reader B before it finished change of control. It read the questions in shuffled order, but the 7 it missed are the end of that order and the cutoff depended on spend, so the 44 are not a simple random sample. Under reader A, the 7 it missed contribute 9 R vs 12 C0 complete draws. On the 7 it did not read, reader A's verdict stands. ROFR and assignment were read by reader A only, as section 7 of the prereg provides.
- **Interruption.** The provider's usage limit paused the run after 50 questions. The author raised the limit, and the run resumed unchanged.

**Agreement where both read:**
- per answer and fact: raw 0.86, κ 0.68 (720 pairs);
- per answer "complete": raw 0.77, κ 0.55 (264 answers).

**Adjudication.** All 101 splits were adjudicated blind, before the seal was opened (`eval/realism/heldout-fix/adjudication.json`). In 98 of them reader A said `partial` and reader B said `stated`, so reader A is the stricter reader.

The rule, which is written in that file: an answer states a fact when it asserts the actor, the trigger (at least its change-of-control events) and the operative effect, with any deadline's terms. Procedure does not defeat this: written form, an officer's signature, how an effective date is set. A missing condition, limit or actor does.

92 splits were decided "stated" and 9 "not":
- six answers mention conditions without stating them;
- two drop a limit on the right;
- one has no actor.

## 3. Results on the corrected key (prereg sections 5 and 6)

"Complete" means every graded fact is stated. All counts are draws, three per arm and question.

| Test | R | C0 | Of | Σd | Questions R / C0 better | Exact p | Sign p |
|---|---|---|---|---|---|---|---|
| **Primary: change of control** | 104 | 88 | 150 | +16 | 12 / 4 | **0.0503** | 0.077 |
| Whole router (all positives) | 263 | 238 | 405 | +25 | 24 / 11 | 0.026 | 0.041 |
| ROFR | 28 | 26 | 54 | +2 | 4 / 2 | 0.84 (Holm 0.84) | |
| Assignment | 131 | 124 | 201 | +7 | 8 / 5 | 0.35 (Holm 0.69) | |
| Change of control, Holm | | | | | | 0.15 | |

**Bootstrap** (10,000 resamples, seed `heldout-fix-v1`), descriptive 95% intervals:
- change of control: +10.7 points [+1.3, +20.7];
- whole router: +6.2 [+1.0, +11.4].

**Agreement level** (post hoc):
- change of control: 50 agreements, p = 0.0503;
- whole router: 69 agreements, p = 0.040.

**Halves:**

| | Split A | Split B |
|---|---|---|
| Change of control | 49 vs 44 of 72, p = 0.52 | 55 vs 44 of 78, p = 0.027 |
| All positives | 118 vs 114 of 198 | 145 vs 124 of 207 |

The gain sits mostly in split B.

**Facts stated:**
- change of control: R 313, C0 293 of 414;
- all positives: R 836, C0 803 of 1,110.

**Contradictions** (change of control):

| Arm | Reader A | Reader B | Both |
|---|---|---|---|
| C0 | 9 | 7 | 7 |
| R | 2 | 0 | 0 |

**Citations, settled strict on key v2** (unchanged by the readers):
- change of control: 147 vs 148 of 150, p = 1.0;
- whole router: 399 vs 397 of 405, p = 0.88.

Requiring a faithful citation in every required section group, which is new and descriptive:
- change of control: 142 vs 124, p = 0.039;
- whole router: 390 vs 367, p = 0.009.

**Correct "none"** on the 20 change-of-control "none" questions: 60 vs 59 of 60.

## 4. How much the result depends on the readers (prereg 6, sensitivities)

| Change of control | R | C0 | Of | Exact p |
|---|---|---|---|---|
| Consensus (primary) | 104 | 88 | 150 | 0.0503 |
| Reader A alone | 74 | 62 | 150 | 0.23 |
| Reader B alone (its 43 positives) | 93 | 77 | 129 | 0.026 |
| Both readers must credit | 63 | 49 | 129 | 0.12 |
| Either reader credits | 95 | 78 | 129 | 0.018 |
| With HO-C53 on its "yes" facts | 107 | 91 | 153 | 0.0503 |

The direction is the same under every reading, with +12 to +17 draws. Whether p clears 0.05 depends on how strictly "stated" is read, and that is exactly what the readers disagree on. The adjudication was blind to arm, but a lenient rule can still be applied more often to one arm's content without seeing its labels, so blinding does not make arm favour impossible. Its leniency sets where p lands.

**Frozen grader vs corrected readers.** Mapping frozen terms one to one onto facts gives 248 terms, or 1,488 term-draw pairs:
- in 120, the frozen grader credited a term the corrected readers do not;
- in 101, the reverse.

## 5. Does the change-of-control result move? (prereg section 7 terms)

| Criterion | Frozen | Corrected | Moves? |
|---|---|---|---|
| Σd | +16 | +16 | no |
| Sign | positive | positive | no |
| p crosses 0.05 | 0.093 | 0.0503 | no |
| Point estimate | +10.5 | +10.7 | no (the criterion is a move of 5 points or more) |

**It does not move.** The corrected key raises both arms by about 15 draws and leaves the gap where it was, with fewer, larger disagreements: 16 questions differ, against 19 before.

## 6. The router report's panel wording

The router review (an independent review of the router round, outside this repository) found three problems with the slide, separate from the key:
- **Cohort.** The slide says 78 agreements, but the measured cohort is 72.
- **Cost population.** The slide pairs 2.65× (estimated cold cost on stage 1's non-disputed change-of-control questions, positives and none) with an effect measured on positives. On the measured change-of-control positives the estimated cold ratio per draw is 5.05×; the measured ratio, with the cache reads that happened, is 2.13×.
- **Wording.** "No difference" for reranking should be "no clear improvement".

Under the pre-registered conditions:
1. **"Leads on change of control, not significant": holds.** Σd > 0 and p = 0.0503 ≥ 0.05. Give the exact p; it is on the threshold.
2. **Reranking for ROFR and assignment: holds as "no clear improvement".** Holm p 0.84 and 0.69. The counts become +2 and +7 of 255 draws.
3. **"Not adopted": holds,** because of the synthetic gate.

A wording within the corrected numbers, keeping the review's scope:

> We evaluated a frozen query router in a single-question citation harness on 72 held-out CUAD commercial agreements, with three draws per arm per measured question, scored by blind readers against a corrected key. On 50 change-of-control positives, whole-agreement context completed all graded terms on 104 of 150 draws (69%) versus 88 of 150 (59%) for BM25: +10.7 points, exact paired p = 0.0503, against a pre-registered threshold of p < 0.05. Reranking showed no clear improvement for ROFR or assignment, and dropped §3.3 that BM25 retrieved on the synthetic ROFR checks in every draw. We kept BM25. Whole-agreement context for change of control is a hypothesis for a larger test.

If cost is shown, label it by population: 5.05× is the estimated cold agreement-context cost per measured change-of-control-positive draw (measured 2.13×); 2.65× is the estimated cold ratio on stage 1's mixed change-of-control questions.

## 7. Spend

Round ledger: 233 calls, **$9.86 of the $10 cap**, with no call of unknown cost.

| Item | Cost |
|---|---|
| Fixtures | $0.90 (A $0.28, B $0.62) |
| Reader A | $5.15 |
| Reader B | $3.81 |

**How the guard works.** It adds the ledger's total to each call's worst case before sending. It stopped reader B cleanly at $9.86, with exit code 3.

**The local D1 ledger.** Nothing was written to it. That ledger belongs to the `DB` binding; its file name is derived by `localD1File` in `scripts/realism/router-round-lib.ts`. It already stands above its $25 monthly cap. A backfill is left to the author.

## 8. Limits

- **Shared model family.** The readers, the corrector and the arms' answering model are all Claude models. Blinding hides the arm, not a shared family bias.
- **Second reader's coverage.** Reader B read change of control only: 44 of 51 questions. ROFR and assignment rest on reader A alone.
- **One corrector.** The same person wrote the facts, the fixtures and the adjudications. The adjudication rule is written down, and every decision has its reason in `adjudication.json`.
- **Citation measures computed early.** Because the run was paused, the reader-free citation measures were computed before adjudication (`partial-summary.json`). They show arm-level citation results, not term results, and the seal stayed closed until the decisions were committed.
- **Quote length.** Reader A's quotes exceeded 15 words 269 times, and reader B's 45 times. Quotes are evidence for the adjudicator and are not scored.
