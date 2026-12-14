# Held-out re-grade under key v3

Post hoc. This re-grades the router round's saved held-out answers under key v3 and its written "stated" standard, blind, as pre-registered in `heldout-keyfix-prereg.md`. Nothing was re-run: the arms, the agent and the answers are unchanged. Every figure comes from `eval/realism/heldout-keyfix/summary.json`, written by `scripts/realism/heldout/keyfix-report.ts --unblind` only after every check of prereg section 9.3 passed.

**Status: exploratory, not adopted.** Key v3 is kept as an exploratory re-grade and was not adopted as the held-out key. The frozen key (key v1, `eval/realism/heldout/FROZEN.sha256`) remains the held-out key of record; key v2 (`heldout-fix.md`) is exploratory too. This is a retrospectively registered, arm-masked re-grade of saved answers. Its independent review reproduced the figures below and asked for the corrections made in this page: the HO-C44 bound (section 5), the agreement figures on actually-read pairs (sections 2 and 5) and the key v2 significance wording. Fixes it lists for the key's scope, citation coverage and replay checks would come before any adoption or further paid reuse.

## Result

Key v3 keeps the direction of the change-of-control result, with a larger p. Key v2's p was already above 0.05 (0.0503). On the 50 change-of-control positives (150 draws per arm), whole-agreement context completed 72 draws and BM25 59: Σd = 13, +8.7 points, exact sign-flip p = 0.20708466. As scored, with B's unread cells counted as absent, that conclusion, a lead with p ≥ 0.05, is the same under every reader rule. Key v3 is **exploratory only, not fit to adopt** under the adoption rule (section 5 below). The strictly read failing condition is a second-reader gap of 18 unread pairs. A post-hoc bound shows that the adjudicated primary stays above 0.05 however those pairs are read, but one mixed reading would take the "either credits" rule below 0.05. So the conclusion's invariance to the missing cells is not proven, and on actually-read pairs the agreement gate also falls just short (κ 0.7995).

### Frozen key, key v2 and key v3

| Measure | Frozen key | Key v2 | Key v3 |
|---|---|---|---|
| Change of control, terms complete (R vs C0) | 89 vs 73 of 153, p = 0.0933 | 104 vs 88 of 150, p = 0.0503 | **72 vs 59 of 150, p = 0.2071** |
| Whole router, terms complete | 208 vs 190 of 408, p = 0.1084 | 263 vs 238 of 405, p = 0.0263 | 228 vs 204 of 405, p = 0.0702 |
| Whole router, agreement level (69 agreements) | not computed | Σd 25, p = 0.0398 | Σd 24, p = 0.0665 |
| Strict citations, change of control | — | 147 vs 148 of 150, p = 1 | 147 vs 148 of 150, p = 1 |
| Strict citations, whole router | — | 399 vs 397 of 405, p = 0.875 | 399 vs 397 of 405, p = 0.875 |
| All groups (v2) / operative coverage (v3), change of control | — | 142 vs 124 of 150, p = 0.0391 | 133 vs 112 of 150, p = 0.0215 |
| All groups (v2) / operative coverage (v3), whole router | — | 390 vs 367 of 405, p = 0.0088 | 367 vs 337 of 405, p = 0.0020 |

The frozen and key v2 rows were recomputed from their own committed inputs and matched before the seal was opened (prereg 9.3, items 3 and 4). Complete-answer rates are not comparable across keys. The paired difference is.

**What moved from key v2 to key v3.** Completeness moved on 38 of 135 positives. On change of control, the 44 rows whose graded fact text did not change moved 34 R and 30 C0 draws down, and 2 R and 1 C0 up. The 6 change-of-control rows whose facts changed moved none. Over the whole router, the 9 fact-edited rows moved 1 R and 2 C0 draws up (all on HO-C17 assignment), and the 126 others moved 48 R and 41 C0 down, 12 R and 5 C0 up. So the drop falls on rows whose fact text did not change, where the standard is stricter on triggers, qualifiers and conditions. It falls on both arms. These counts do not isolate the standard's wording as the cause: the round also redrew the labels, took fresh reader verdicts on a different dual-read coverage pattern and changed the adjudication.

## 1. Primary and reader-rule sensitivity

| Reader rule | Change of control | p | Whole router | p | Agreement-level p |
|---|---|---|---|---|---|
| **Adjudicated** (registered) | 72 vs 59, Σd 13 | **0.20708466** | 228 vs 204, Σd 24 | 0.07020074 | 0.06648 |
| Reader A alone | 69 vs 57, Σd 12 | 0.24580383 | 222 vs 199, Σd 23 | 0.07871338 | 0.07619 |
| Reader B alone | 87 vs 70, Σd 17 | 0.06692505 | 268 vs 229, Σd 39 | 0.00084597 | 0.00217 |
| Both must credit | 68 vs 57, Σd 11 | 0.27793884 | 220 vs 197, Σd 23 | 0.07481139 | 0.07212 |
| Either credits | 88 vs 70, Σd 18 | 0.05888367 | 270 vs 232, Σd 38 | 0.00134671 | 0.00271 |

- **Primary:** as scored, every rule gives a positive Σd with p ≥ 0.05, so condition 5 of the adoption rule holds as scored. Section 5 bounds the unread cells.
- **Pooled whole router:** p = 0.0702, agreement-level p = 0.0665. Across reader rules the p runs from 0.00085 to 0.079. It is below 0.05 only under B alone and either, so the pooled inference depends on reader scoring.
- **Exact sign test:** change of control 13 vs 5 questions, p = 0.0963; whole router 27 vs 13, p = 0.0385.
- **Bootstrap 95% interval** for the per-draw rate difference (10,000 resamples of questions, seed `heldout-keyfix-v1`):
  - change of control: +8.7 points, −3.3 to +20.7;
  - whole router: +5.9 points, −0.2 to +12.1.
- **Halves:**
  - change of control: split A 36 vs 33 of 72, p = 0.80; split B 36 vs 26 of 78, p = 0.125;
  - whole router: split A 108 vs 101 of 198, p = 0.52; split B 120 vs 103 of 207, p = 0.067.

**By kind, with Holm across the three:**

| Kind | R vs C0 | Σd | p | Holm p |
|---|---|---|---|---|
| Change of control | 72 vs 59 of 150 | 13 | 0.2071 | 0.6213 |
| ROFR | 26 vs 21 of 54 | 5 | 0.5430 | 0.7783 |
| Assignment | 130 vs 124 of 201 | 6 | 0.3892 | 0.7783 |

HO-C53 change of control (scope disputed) is reported apart: 3 vs 3 of 3.

## 2. Readers, adjudication and quotes

**Fixtures (prereg 6.4).** 47 fixtures: key v2's 27 (four restated for key v3) and 20 new.
- Reader A (`claude-opus-5-5`): 46 of 47 right, 0 of 6 false positives credited, 16 of 16 contradictions caught, 16 of 16 pair fixtures. A passes.
- Reader B (`claude-fable-5-2`): 47 of 47, 0 of 6, 16 of 16, 16 of 16. B passes.
- A's one miss is `ok-c52-rofr`. A read `copyright-election` as partial because the answer gives "in writing" only for the invention track. In key v3 that "in writing" is unbracketed, so under S5 and S8 A's reading is defensible: the miss is in the carried-over fixture, not the reader.

**Adjudicator fixtures.** 12 of 12 right, none of the six expected "not stated" credited.

**Coverage.**
- Both readers read every one of the 136 questions (135 positives and HO-C53).
- Reader B left 18 pairs unread: three summaries × six facts on the second half of HO-C44 change of control. Both attempts stopped at `max_tokens` with no verdicts. As registered (and as in key v2), unread pairs are scored `absent`.
- No other pair is unread.

**Agreement:**

| Questions | Fact-level κ | Fact-level raw | Summary-level raw | Summary-level κ |
|---|---|---|---|---|
| Change of control (828 fact pairs, 300 summary pairs) | 0.804 | 90.7% | 89.0% | 0.782 |
| All doubly-read (2,220 fact pairs, 810 summary pairs) | 0.806 | 91.8% | 89.6% | 0.791 |

These figures count B's 18 unread pairs, scored `absent`, and their three summaries as paired observations. On the pairs both readers actually read, change of control has fact-level κ **0.7995** over 810 pairs and summary-level agreement 264 of 297 (88.89%). That κ is just under the 0.80 bar of condition 4 (section 5).

**Splits.** There are 182: 169 with A partial and B stated, 12 with A stated and B partial, and 1 with A stated and B absent. Reader B, the Fable model, is the more lenient reader.

**Adjudication.** The adjudicator decided 34 splits stated and 148 not stated, applying the unbracketed elements strictly. The most common reasons:
- written or "as soon as reasonably practicable" left outside brackets (S5);
- "or delayed" in a consent limit (S6);
- an asset-sale trigger without "all or substantially all" (S2).

**Quote provenance (prereg 6.5).** No quote failed for being non-verbatim. Many exceeded the 15-word limit:
- reader A: 290 of 2,018 quotes;
- reader B: 79 of 2,008;
- among the 182 splits: A 24, B 9.

The disagreement file shows each check to the adjudicator. Quotes do not enter the score.

**Contradicted summaries**, where both readers agree:

| Arm | Change of control | All positives |
|---|---|---|
| R | 4 | 4 |
| C0 | 9 | 13 |

**How the adjudicator ran.** It ran as four separate `claude-opus-5-5` agent sessions, one each for splits 1–46, 47–92, 93–138 and 139–182 in the view's shuffled order. Each session's only tool call was one Read of its input file, kept outside the repo. The file holds the instruction preamble, section 5 of the pre-registration and that session's share of `adjudicator-view.json`, with no label, arm or draw. The fixture run instead had its input pasted, with no tool call. Decisions were taken from each session's own transcript. Each decision is bound to its split's sha256, and `keyfix-adjudicate.ts --check` reports 0 problems. The adjudicator shares a model with reader A.

## 3. Citations under key v3

Legacy strict citation passes are unchanged from key v2. Operative coverage requires a faithful citation in every operative group and no retired citation, with no frozen union. Under it:
- change of control: 133 vs 112 of 150, p = 0.0215;
- whole router: 367 vs 337 of 405, p = 0.0020.

It is stricter than key v2's all-groups measure, which was 142 vs 124 and 390 vs 367, because the frozen accepted sections no longer count toward a group. The router keeps its citation lead. This measures section coverage: it does not show that a cited block covers each operative meaning, and it does not establish a gain on complete terms.

## 4. Spend

| Step | Calls | US$ |
|---|---|---|
| Reader fixtures (A and B) | 50 | 1.200003 |
| Stage 1: A and B on the change-of-control positives | 115 | 7.206271 |
| Stage 2: A and B on the ROFR and assignment positives | 195 | 11.084631 |
| **Total** | **360** | **19.490905** |

The guards held:
- stage 1 ended at $8.406274, under its $12 guard;
- the round ended at $19.490905, under the $25 stage-2 guard.

Bookkeeping:
- **Round ledger:** every call was reserved at its worst case before it was sent, and settled at its priced usage. No call was released or settled as unknown.
- **Shared ledger:** each call was also reserved and settled in the shared local spend ledger, with source `script` and ref `heldout-keyfix-<step>-<uuid>`. Its month total rose by exactly the round's spend.
- **Local cap:** for this round only, the worktree's top-level `MONTHLY_SPEND_CAP_USD` was 61. That change was never committed or deployed.
- **Outside the cap:** the adjudicator and corrector sessions were not billed to the project's key.

## 5. Is key v3 fit to adopt?

| Condition (prereg 10) | Holds? |
|---|---|
| 1. Build checks and regression tests | yes |
| 2. Both readers pass their fixtures | yes (A 46/47, B 47/47) |
| 3. The adjudicator passes its fixtures | yes (12/12) |
| 4. Change of control: fact-level κ ≥ 0.80 and summary-level agreement ≥ 85% | yes as computed (κ 0.804, 89.0%), counting the 18 unread pairs as `absent`; **no** on actually-read pairs (κ 0.7995, 88.89%) |
| 5. The primary's conclusion is the same under every reader rule | yes as scored (Σd > 0, p ≥ 0.05 under all five); not proven for the unread cells (bound below) |
| 6. Both readers read every change-of-control positive | **no**, strictly read: B left 18 pairs of HO-C44 unread |

**Verdict: exploratory only.**

Condition 6 is read strictly: no unread second-reader pair on change of control. That reading was fixed after stage 1's readings, once the gap was known, and before the seal was opened (commit e760894). Read at the question level instead, condition 6 holds (B returned a reading for all 50 questions). That alone would not make key v3 fit to adopt: on actually-read pairs condition 4's κ is 0.7995, under 0.80, and condition 5 is not proven for the unread cells.

**A post-hoc bound,** descriptive only. The three unread summaries are one R draw and two C0 draws on HO-C44. Completing them independently gives eight patterns; the exact p over all eight is:

| Scoring rule | Exact p range |
|---|---|
| A alone | 0.24580383 |
| B alone | 0.05230713 to 0.12078857 |
| Both | 0.27793884 |
| Either | **0.04606628** to 0.10617065 |
| Adjudicated | **0.17324448** to 0.30513763 |

The adjudicated primary stays above 0.05 under every pattern. If only the R answer became complete under B, "either credits" would give 89 vs 70, p = 0.04606628, and condition 5 would fail. A source check of that R answer makes that reading implausible (it omits acceleration and the election deadline), but the scored conclusion's invariance to the missing cells is not proven. The scored figures treat the unread cells as `absent`, and the primary is labelled as scored that way.

Reading that chunk again would settle condition 6. The two failed attempts cost US$0.176793 each, so a full retry could cost more than the US$0.15 first estimated, and it would be a further amendment made after unblinding.

## 6. Panel wording

In the review's shape, under section 11's rules:

> On saved answers from 72 held-out CUAD agreements, an exploratory arm-masked re-grade with a corrected key still under review gave whole-agreement context 72 of 150 complete change-of-control draws versus 59 of 150 for BM25 (+8.7 points, exact paired p = 0.207; it was 0.0503 under the previous corrected key and 0.093 under the frozen key). Across all positives the router led 228 to 204 of 405 (exploratory p = 0.070; agreement-level p = 0.066), and that inference depends on reader scoring (p from 0.00085 to 0.079 across reader rules). Reranking showed no clear improvement for ROFR or assignment. We kept BM25 because the synthetic retrieval gate failed in every draw.

The section 11 rules gave these outcomes:
- The lead is kept because Σd > 0. It is not called significant, because p ≥ 0.05.
- The ROFR and assignment line is kept, because each Holm p ≥ 0.05.
- The gate line is read from `eval/realism/router-round/synthetic.json`, whose sha256 and `gate.passes: false` were checked before unblinding.
- The key is "a corrected key still under review" because key v3 is exploratory only.

## 7. Deviations from the pre-registration

- **Fixtures:**
  - "20 new fixtures … plus two more" did not add up. The 20 are 16 S1–S8 pair fixtures and one pair each for S9 and S10.
  - `ok-c17-asg` was restated as well as HO-C13 and HO-C36, because key v3 made the Third Party scope essential.
  - `ok-c52-rofr` kept its expected "complete" (see section 2).
- **Order:** the adjudicator's fixtures ran while stage 1 was being read, before any split existed.
- **Adjudicator setup:**
  - it ran as four sessions, not one;
  - each session read its input with one Read call, where the pre-registration says no tools;
  - each session saw the question text once per kind, without fact ids.
- **Condition 6** is read strictly, a reading decided before unblinding (section 5).
- **Quote length:** the readers' quotes often exceeded the 15-word limit (section 2). The check reports this. It does not change any verdict.
- **Guards not built as registered.** None of these changes any reported value.
  - No test drives the whole local path to show that `keyfix-report.ts` exits before reading the seal; the tests cover `preflight()` and `checkSeal()` only.
  - `keyfix-report.ts` writes `summary.json` and `seal.json` without flag `wx`.
  - `rescore-report.ts` records `reproduced` but does not stop when it is false.

## 8. Limits

These are the limits of prereg section 13, unchanged:
- **Nothing re-runs.** The re-grade changes what saved answers are credited with, not what the arms did.
- **Every judge is a Claude model,** as is the answering model, so a shared family bias cannot be ruled out.
- **One corrector** wrote the facts and the standard.
- **The synthetic gate failed in every draw,** so no re-grade can make the router an adopt candidate.

## Files

- **Key and code:**
  - `eval/realism/heldout/fix3/` (key v3, facts v3);
  - `scripts/realism/heldout/keyfix-*.ts`;
  - `test/heldout-keyfix.test.ts`;
  - `test/heldout-keyfix-guard.test.ts`.
- **Re-grade records** in `eval/realism/heldout-keyfix/`:
  - `fixtures.json`, `fixtures-A.json`, `fixtures-B.json`;
  - `adjudicator-fixtures.json`, `adjudicator-fixtures-result.json`;
  - `blinded.json`;
  - `readings-A.jsonl`, `readings-B.jsonl`;
  - `disagreements.json`, `adjudicator-view.json`;
  - `adjudication.json`;
  - `summary.json`;
  - `seal.json`, copied in after the summary was written.
