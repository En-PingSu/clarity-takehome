# Held-out key correction and blind rescore: interim report

**Status: stopped before the term-level rescore could finish.** On 2026-12-14 the provider refused reader A's 51st question: "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC." That limit is on the project's only model key, so reader B cannot run either. The round had spent $2.78 of its $10 cap.

What is finished:
- the corrected facts and key v2;
- the readers' fixture test;
- the blinding;
- reader A's readings of 50 of the 136 questions;
- every measure that needs no reader.

The seal that maps blinded labels to arm and draw has **not** been opened, so the rescore can resume exactly as pre-registered (`heldout-fix-prereg.md`). **Whether the change-of-control result moves on the corrected key cannot be said yet.**

All results here are post hoc.

## 1. The corrected facts and key v2 (prereg section 3)

The files are `eval/realism/heldout/fix/facts.src`, `facts.json` and `key-v2.json`, with sha256 values in `FIX.sha256`. They were frozen in commit `6331a57`; a wording-only fix followed in `1296d7a`, before blinding.

**Coverage.** There are 139 rows: all 136 measured positives, plus the 3 rows whose verdict moved to none. They hold 583 atomic facts, 371 of them graded. 63 rows were re-read against the whole agreement: every change-of-control positive and every row the review names.

**What a fact contains.** Each fact has an actor, a trigger and a consequence. A deadline is its own fact, with duration, unit, direction, start event and clock time, or "a period the filing redacts", or "the agreement states no period".

**Mapping from the frozen rubric.** Every frozen graded term is either mapped onto a fact or dropped with a reason. `fix-build.ts` checks this.

**Sections.**
- The nine defective keys get corrected required sections, split into one group per independent consequence.
- Every other row keeps its frozen required and accepted sections. A test checks this.

**Verdicts.** The corrector's reading agreed with the review on four moves:
- HO-C53 change of control: positive → scope-disputed;
- HO-C24 and HO-C39 ROFR: disputed → none (priority rights to perform or to be supplied, not rights to be offered an interest);
- HO-C60 assignment: disputed → none (a bare successors clause).

HO-C34 change of control, HO-C56 ROFR and HO-C78 assignment were re-read and stay disputed.

**Conventions the prereg left open**, stated in `facts.src`:
- **Assignment, termination rights.** A termination right that the assignment clause attaches to a consent-free assignment is graded. A breach remedy is optional.
- **ROFR.** The right and its exercise period are graded. For a right of first negotiation, the election window and the exclusive negotiation period both count as the exercise period. The seller's constraints after the right lapses are optional, as are stand-still promises and what follows exercise.
- **Square brackets** in a fact are context: an answer need not state them.

## 2. Readers and fixtures (prereg sections 4.3 and 4.4)

No other model family can run in this sandbox. Both readers are therefore Claude models, blind to arm: reader A is `claude-opus-5-5` and reader B is `claude-fable-5-2`. Both pass the 27 fixtures, which include the review's six reproduced false positives:

| Reader | Right | False positives credited | Contradictions caught |
|---|---|---|---|
| A | 26 of 27 | 0 of 6 | 13 of 13 |
| B | 27 of 27 | 0 of 6 | 13 of 13 |

Reader A's one miss is a defect in the fixture: it leaves out "in good faith", which is part of the fact. Amendment 1, made before blinding, reads a question with more than 24 answer-fact pairs in two calls, so a reply fits `max_tokens` (prereg section 10).

## 3. What could be computed without readers (`eval/realism/heldout-fix/partial-summary.json`)

**The frozen figures reproduce** from the saved records with the frozen grader:
- change of control: 89 vs 73 of 153 complete draws;
- whole router: 208 vs 190 of 408.

**Citations, settled strict, frozen key and key v2 side by side.** Router (R) vs control (C0) draws that pass, with the exact sign-flip p:

| Population | Frozen key | Key v2 | Key v2, every required group cited (new, descriptive) |
|---|---|---|---|
| Change of control | 150 vs 142 of 153, p 0.38 | 147 vs 148 of 150, p 1.0 | 142 vs 124 of 150, p 0.039 |
| Whole router | 402 vs 391 of 408, p 0.16 | 399 vs 397 of 405, p 0.88 | 390 vs 367 of 405, p 0.009 |
| ROFR | 54 vs 54 of 54 | 54 vs 54 of 54 | — |
| Assignment | 198 vs 195 of 201 | 198 vs 195 of 201, Holm p 1.0 | — |

On key v2's own strict measure, citing one required section is enough, and the arms are level. The all-groups measure is new and descriptive. It asks for a faithful citation in every independent consequence's section group. On that measure whole-agreement context cites more of the clause set on change of control. These p values are not pre-registered tests of the router.

**Other rows:**
- Correct "none" on the 20 change-of-control "none" questions is unchanged: 60 vs 59 of 60.
- The three rows moved to "none" (HO-C24 and HO-C39 ROFR, HO-C60 assignment) got correct "none" on every draw of both arms.
- All four disputed rows that were run pass their "yes" reading on every draw.

**Population:**
- No question became eligible without saved answers.
- The 135 positives on key v2 (136 frozen) span 69 agreements.
- The 162 run questions span 72 agreements, as does the held-out set's measured split. The router report's "78 agreements" includes the smoke split.

**Cost per answer, router vs control** (cold: the router's whole-agreement draws priced without the prompt cache):

| Population | Measured | Cold |
|---|---|---|
| The 51 change-of-control positives | 2.13× | 5.06× |
| All 135 positives | 1.41× | 2.54× |
| Stage 1's 72 questions (the round's own figure) | 1.11× | 2.65×, the round's "2.7×" |

## 4. What is not yet known

None of these can be answered until every question is read, the readers' splits are adjudicated and the seal is opened:
- the corrected terms-complete figures;
- the primary test (change of control) and the whole-router test;
- the Holm-adjusted tests by kind;
- the reader sensitivities and agreement;
- the contradiction counts;
- whether the router report's panel wording holds.

## 5. Resuming

These commands continue where the run stopped. A question already read is skipped, and the guard counts the $2.78 already spent.

```
export CLARITY_REALISM_DIR=<data>/realism CLARITY_ENV_FILE=<anthropic env>
npx tsx scripts/realism/heldout/rescore-read.ts --reader A                       # the remaining 86 questions
npx tsx scripts/realism/heldout/rescore-read.ts --reader B --kinds change_of_control
npx tsx scripts/realism/heldout/rescore-read.ts --reader B --kinds rest          # runs only if its projection fits
npx tsx scripts/realism/heldout/rescore-adjudicate.ts --build                    # then decide every split, blind
npx tsx scripts/realism/heldout/rescore-adjudicate.ts --check
npx tsx scripts/realism/heldout/rescore-report.ts --unblind
```

From the fixture calls' token use, the remaining reads should cost about:
- reader A: $3.3;
- reader B on change of control: $4.75.

Together with the $2.78 already spent, that is about $10.8. The $10 guard may therefore stop reader B before it finishes change of control. Questions B does not read keep reader A's verdict.
