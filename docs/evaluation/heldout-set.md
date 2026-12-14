# Held-out real-agreement set: datasheet

A fresh set of real-agreement questions for the next comparison of retrieval routes (the "router round"), built so that nothing tuned so far has seen it. It is the "M3" set that the miss analysis and the question audit recommended. The protocol was committed before any labelling call (`heldout-prereg.md`, with one recorded amendment). Files are in `eval/realism/heldout/`, scripts in `scripts/realism/heldout/`, and the test is `test/heldout.test.ts`.

**Unseen by design until the router round.** Until the router round (`router-round.md`), no agent, no prototype and no retriever (ClauseSearch, BM25, FTS5, a reranker or a whole-policy arm) was run on these questions, and no retrieval statistic was computed on them. Before then the only model calls were the two readers, the adjudicator and the term merger. The router round, run after its pre-registration was committed, is the first use of the set.

## 1. At a glance

| | |
|---|---|
| Agreements | 78 commercial contracts from CUAD v1 that no earlier question uses |
| Questions | 234: right of first refusal (ROFR), assignment and change of control, each asked of every agreement, in the question audit's reworded wording |
| Labels | Two blind model readers (A `claude-sonnet-5-5`, B `claude-opus-5-5`); settled by fixed rules, with a third model (`claude-fable-5-2`) adjudicating only where the rules cannot settle |
| Key | 234 rows: 146 positive, 81 "none", 7 disputed (reported apart). By kind, positive / none / disputed: ROFR 20 / 55 / 3; assignment 72 / 3 / 3; change of control 54 / 23 / 1 |
| Terms rubric | 658 terms on the 146 positives, 490 of them graded; every positive has at least one graded term |
| Splits | `smoke` (6 agreements, never measured), `A` (36) and `B` (36), split by template family |
| Spend | US$7.94 of a US$20 cap: pilot $0.23, reader A $2.00, reader B $4.65 (both by batch), adjudicator $0.21, term merger $0.86 |
| Licence | CUAD v1, CC BY 4.0 (citation below); the contracts are public SEC EDGAR filings |

## 2. Sources and licence

- **CUAD v1:** The Atticus Project, Contract Understanding Atticus Dataset (CUAD) v1, 2021, https://zenodo.org/records/4595826 (doi:10.5281/zenodo.4595826), CC BY 4.0. Hendrycks, Burns, Chen and Ball, "CUAD: An Expert-Annotated NLP Dataset for Legal Contract Review", NeurIPS 2021, arXiv:2103.06268.
  - The licence allows reuse with attribution, so the agreements' text and the derived labels may be used and shared with this citation.
  - CUAD's own lawyer spans served two purposes only. They stratified the draw, and they give a reference reading (`cuad-reference.json`). No reader saw them.
- **New EDGAR exhibits: none.**
  - SEC's archive refuses automated clients that do not send contact details (HTTP 403), and this build sends no personal details. The committed set's EDGAR exhibits were saved by hand for the same reason.
  - SEC's full-text search did answer a generic client. A list of 10 candidate right-of-first-refusal and co-sale agreements is kept outside the repo, for the author to decide on.

## 3. Selection (`select.ts`, seed `heldout-v1`, `selection.json`)

1. **Pool.** The 510 CUAD contracts, minus the 18 that the 63 committed questions use.
2. **Template families.** Families are computed over all of CUAD plus the 13 committed EDGAR exhibits:
   - two documents are one family when the same company filed them, or when their distinctive text overlaps;
   - distinctive text means 8-word shingles found in at most 8 documents, with containment of at least 0.2;
   - families are closed transitively.

   This catches re-filed templates, such as franchise agreements copied between filers. A contract whose family holds a committed agreement is excluded: 5 by template and 4 by filer.
3. **Length.** Between 3,000 and 100,000 characters. This excluded 23 short contracts and 71 long ones. Length sets the cost of labelling and of a whole-policy arm.
4. **Strata, from CUAD's labels.**
   - `coc`: a Change Of Control span. Target 46 drawn, from 75 eligible.
   - `rofr`: a ROFR/ROFO/ROFN span and no Change Of Control span. Target 16, from 35.
   - `asg_only`: only an Anti-Assignment span. Target 10, from 186. These are hard negatives for ROFR and change of control.
   - `bare`: none of the three. Target 6, from 93. These test "none" on assignment.

   Each stratum is shuffled with the seed and drawn in order, at most one contract per family.
5. **Splits.** `smoke` holds 6 agreements (3 / 1 / 1 / 1 by stratum), for the next round's harness check, and is never measured. `A` and `B` hold 36 each, dealt alternately within each stratum. One contract per family is drawn, so no family spans two splits.

**Result.**
- 389 contracts were eligible; 78 were drawn.
- Length: median 41,885 characters, mean 43,805, range 8,599 to 99,696.
- Dates: from the 1990s to 2020.
- Kinds of contract: licence, supply, distribution, co-branding, sponsorship, development, outsourcing, services and maintenance agreements.
- Segmentation: 3,487 indexed sections. 15 agreements fall back to paragraph groups (`para-<n>`); 22 repeat some clause numbering.

## 4. Questions (`questions.json`)

Every agreement is asked all three questions, in the question audit's reworded wording (`data/clarity-question-audit/report.md` section 7), verbatim:

- **ROFR:** "Does any party have a right of first refusal, first offer or first negotiation — a right to be offered, or to match, an interest that another party proposes to sell, transfer or issue — and within what period after notice must it exercise it? Give each holder's period if there are several. Options that a party may exercise at its own election (puts, calls, purchase options on termination) are not included."
- **Assignment:** "Can each party assign or transfer this agreement, or its interest in it, without the other party's consent? Answer for each party."
- **Change of control:** "If a party itself undergoes a change of control — a merger, a sale of all or substantially all of its assets, or a transfer of control of its own shares — what does the agreement require or allow: the other party's consent or notice, a right to terminate, a purchase right, or treatment as a transfer? (Shares a party holds in another company are not covered.)"

Each question's retrieval query is the committed set's query for its kind, unchanged. There is no co-sale question: co-sale is a shareholder-agreement right, and CUAD has none.

## 5. Labelling

The full protocol is in `heldout-prereg.md`.

- **Two blind readers.** Reader A is `claude-sonnet-5-5` and reader B is `claude-opus-5-5`.
  - Each makes one call per agreement, at effort `medium` with adaptive thinking, and answers in a JSON schema.
  - Each sees the same instructions and the agreement's indexed sections, then its three questions. Nothing else: no CUAD span, no committed label, no other reader's work, no agent answer.
  - Each gives a verdict per question (yes, none or ambiguous) and tiered sections: required, acceptable, scope (only under a broader reading) and not answering (with reasons). It also gives the terms a complete answer states, each with a verbatim quote and, for a period, its length, unit and start.
- **Checks in code** (`settle-lib.ts`):
  - known section ids; one tier per section;
  - quotes verbatim in their sections; period lengths stated;
  - the verdict consistent with the required tier.
- **Address repair (amendment 1).** It was added after the readings and before any adjudication.
  - Reader A often cited the clause number printed in the text where the index holds that clause inside another section.
  - The repo's own address map (`proto-b/addresses.ts`) maps such ids to their index section, for both readers, as `heldout-prereg.md` records.
- **Duplicate clauses are labelled.** A near-copy of a section a reader names gets the same tier: 5-word shingle Jaccard of 0.8 or more, at least 200 characters.
- **Settlement:**
  - **R1:** both readers answer none, so the question is a "none" question.
  - **R2:** both answer yes with a clause in common. Required = what both require; accepted = anything either requires or accepts.
  - **R3:** anything else goes to `claude-fable-5-2`. It is a third model, and sees both readings anonymised and in a seeded order. It rules positive (choosing only among sections a reader named), none, or disputed. Disputed rows are reported apart and never graded.
- **The terms rubric.** `claude-sonnet-5-5` links the two readers' terms. Code then decides grading: a term is graded only when both readers state it, it lies in a required clause, each reader has a verbatim quote for it, and both readers' wording carries its keyword groups (for a period, the same length and unit).

## 6. Label agreement (`agreement.json`)

The two readers agree closely. A disagreement does not decide a label: R1 to R3 settle every row.

| | All | ROFR | Assignment | Change of control |
|---|---|---|---|---|
| Questions | 234 | 78 | 78 | 78 |
| Same verdict | 97.4% | 98.7% | 96.2% | 97.4% |
| Cohen's kappa (verdict) | 0.95 | 0.97 | 0.65 | 0.94 |
| Readers agree, committed sense | 213 (91%) | 77 | 67 | 69 |
| Required-section Jaccard, both yes | 0.90 (n 146) | 0.98 (20) | 0.91 (72) | 0.86 (54) |
| Settled by R1 / R2 / R3 | 79 / 146 / 9 | 55 / 20 / 3 | 3 / 72 / 3 | 21 / 54 / 3 |
| R3 outcome: positive / none / disputed | 0 / 2 / 7 | 0 / 0 / 3 | 0 / 0 / 3 | 0 / 2 / 1 |
| Terms linked to the other reader (A, B) | 94%, 88% | 99%, 84% | 93%, 87% | 94%, 89% |

- **What "agree" means.** "Readers agree, committed sense" means the same verdict, and each reader's required sections acceptable to the other: the comparison the committed settled key used. The committed readers agreed on 54 of 63 (86%).
- **Assignment's low kappa.** It reflects how rare "none" is there (3 of 78): verdict agreement is 96%.
- **The nine R3 rows.** All are a differing verdict or an "ambiguous". The adjudicator made two "none" (HO-C25 and HO-C49, change of control: an assignment clause that does not address a merger) and seven disputed:
  - ROFR: a bare "preemptive right" with no offer mechanism, a supply priority right, and a first-look window on third-party technology;
  - assignment: two "binding on successors and assigns" clauses that neither allow nor forbid assignment, and a ban on subcontracting carriage;
  - change of control: whether a merger is a transfer "by operation of law".
- **Against CUAD's lawyers' labels** (a reference only: CUAD's categories differ from the reworded questions):
  - of the 146 settled positives, 134 are questions CUAD labels;
  - of the 81 "none" questions, 75 are questions CUAD does not label;
  - of the 12 positives CUAD does not label, 10 are change-of-control answers. Nine are assignment clauses that name a merger or a sale of the business, which the reworded question counts by design; one is a termination right on a merger that CUAD left unlabelled (HO-C73). The other 2 are assignment answers;
  - of the 6 "none" questions CUAD does label, 5 are ROFR spans for options or purchase rights at a party's own election, which the reworded question excludes. The sixth is a change-of-control span about selling a business line, not a change of control of a party (HO-C25, settled by the adjudicator).
- **Address repair.** Without amendment 1 (`agreement.json`, `without_address_repair`):
  - the readers agree on 202 questions, not 213;
  - 22 rows, not 9, would go to the adjudicator;
  - reader A has 219 check problems and 85 quotes not in their cited sections, against 38 and 5 with the repair.

  The repair changed 174 of reader A's section references and 14 of reader B's.
- **Remaining check failures.**
  - 38 problems for reader A and 5 for reader B are dropped ids, mostly in the not-answering tier.
  - 5 of reader A's quotes are not verbatim, and 4 period terms (2 per reader) name a length their section does not state. These terms cannot be graded.
- **Duplicate clauses.** Only one near-copy pair exists in the 78 contracts (HO-C39, 7.1.5 and 7.2.8), and no reader named either part, so the rule added nothing. CUAD's commercial contracts rarely repeat a clause; the committed EDGAR plans with attached forms did.

## 7. The key and the splits (`key.json`, `rubric.json`, `split.json`)

Every question's split is its agreement's. The `smoke` split is for checking a harness and is never measured.

| Split | Questions | Positive (all graded) | None | Disputed | Graded terms |
|---|---|---|---|---|---|
| smoke | 18 | 10 | 7 | 1 | 33 |
| A | 108 | 67 | 39 | 2 | 233 |
| B | 108 | 69 | 35 | 4 | 224 |
| **A + B (measured)** | **216** | **136** | **74** | **6** | **457** |

A + B by kind, positive / none / disputed: ROFR 18 / 51 / 3; assignment 67 / 3 / 2; change of control 51 / 20 / 1.

- **Rows.** `key.json` rows have the settled key's shape, so `settledLabel` and `grade` (strict and clause-level) score a citation record unchanged. `committed` holds CUAD's spans mapped to sections.
- **Rubric.** `rubric.json` rows have the committed rubric's shape, so `gradeProse` and `gradeStructured` grade an answer unchanged. `audit` holds reader A's words and `second` reader B's.
- **Readings.** `readings-a.json` and `readings-b.json` keep both checked readings, with their problems and repairs.

## 8. Size and power (`power.json`)

The router round's planned measure is terms complete, paired by question, over 3 draws per arm, with a two-sided exact sign test at p < 0.05. Without losses it needs 6 net wins; with two losses, 10.

- **Method.** `power.ts` simulates that test. Its only data are the committed set's three saved C0 draws: C0 is terms-complete on all 3 draws for 31 of 53 graded questions, on none for 15, and flaky on 7. Change of control alone is 4 always, 4 never and 1 flaky, of 9.
- **The model.** The router fixes some questions and breaks 5%, for a given net gain in the per-draw terms-complete rate.
- **Calibration.** Under no net effect, both tests "win" in at most 2.6% of simulated rounds (`power.json`, `null_check`).

Power at this set's sizes (A + B only):

| Net gain | 51 change-of-control positives, sign test | same, sign-flip test | 136 positives of all kinds, sign test | same, sign-flip test |
|---|---|---|---|---|
| +10 points | 0.20 | 0.43 | 0.61 | 0.83 |
| +15 points | 0.42 | 0.70 | 0.90 | 0.98 |
| +20 points | 0.65 | 0.89 | 0.99 | 1.00 |
| +25 points | 0.83 | 0.96 | 1.00 | 1.00 |

What size the test needs for 80% power on change of control alone:
- **Planned sign test:** about 50 graded questions for a +25-point gain, 80 for +20 and 120 for +15.
- **Sign-flip test** (a permutation test on the per-question differences, −3 to +3): about 40 for +25, 50 for +20 and 70 for +15.
- **More draws do not help:** 5 draws need slightly more questions under the sign test, because flaky questions add noise.

Two caveats:
- The router's only change-of-control evidence so far is no gain: A1 and C0 were each terms-complete on 4 of 9 committed questions.
- The class router, chosen on the committed tune half, was +2 of 27 (about 7 points) on the test half.

So a +20-point change-of-control effect is not expected. The set can detect one, or rule it out, with the sign-flip test. Over all 136 positives, the whole router's effect is detectable from about +15 points with either test.

## 9. Ready for the router round

- **Ready:**
  - the questions, the key (strict and clause-level), the terms rubric and the splits;
  - FROZEN.sha256 over the corpus (outside the repo) and every set file;
  - re-derivation checks, and tests for the rules.

  The corpus files are written in the layout the citation scripts read, under `$CLARITY_REALISM_DIR/heldout/`.
- **Not ready.** The citation scripts' input paths (`real-rules/`) are not yet pointed at `heldout/`. The router round has to add that switch, check it on the `smoke` split, and only then run on A + B.
- **Recommended scope, at the router round's US$24 cap.** The cost per question and draw is taken from the query-routing report:
  - C0: $0.017 ROFR, $0.014 assignment, $0.019 change of control;
  - A2: $0.017 ROFR, $0.010 assignment;
  - A1 on change of control: $0.135 on the committed agreements. Scaled by length, that is about $0.044 here, since these contracts average 45,700 characters against 141,300.

  The options, for 3 draws each of C0 and the router:

  | Scope | Questions | Estimated cost |
  |---|---|---|
  | All 216 measured questions | 216 | about $26: over the cap |
  | All 136 graded positives, plus the 20 change-of-control "none" questions | 156 | about $20 |
  | The 72 change-of-control questions only | 72 | about $14 |

  The middle scope is recommended: about $20, plus about $0.5 for a smoke check. It keeps both the primary test and a check that whole-policy reading does not invent change-of-control answers.
- **For the round's pre-registration to decide:**
  - which test is primary. The sign-flip test is about 25 points more powerful at this size, and its calibration is checked;
  - whether the primary population is change of control alone (51) or every graded positive (136);
  - how to report the 6 disputed rows: apart from the rest. The adjudicator settled no positive, so there are no adjudicated positives to report separately.

## 10. Limits

- **The readers are models from one family.** Neither is a lawyer. The committed key used readers from two families; this one uses Sonnet and Opus, which may share blind spots. The high agreement is partly that shared lineage, so it is not independent proof of correctness.
- **The adjudicator is a model** (Fable 5.2), and settled 9 rows: 2 none and 7 disputed, with no positive. The terms rubric's keyword groups were written by a model (Sonnet 5.5) and checked in code against both readers' wording. Unlike the committed rubric's, they were not reviewed by hand.
- **Address repair was added after the readings were seen** (amendment 1). It is mechanical, uses the repo's existing address map, and applies to both readers. The numbers without it are kept.
- **Commercial contracts only.**
  - CUAD's first-refusal rights are mostly about products, licences and sponsorships, not share transfers. The reading guidance counts these by design (`heldout-prereg.md`, section 4).
  - There is no co-sale question and no EDGAR shareholder agreement, the kind most of the committed ROFR questions came from.
  - ROFR has only 18 measured positives.
- **One drawn contract per template family** removes re-filed templates between splits. It cannot rule out two different templates sharing standard boilerplate.
- **Older contracts.** 15 of 78 are from the 1990s and 3 are undated, and the segmenter falls back to paragraph groups on 15.

## 11. Reproduce

```
export CLARITY_REALISM_DIR=/path/outside/the/repo CUAD_JSON=/path/to/CUAD_v1.json OLD_EDGAR_DIR=$CLARITY_REALISM_DIR/downloads/edgar
npx tsx scripts/realism/heldout/select.ts --check       # the selection follows its rules and seed
npx tsx scripts/realism/heldout/build.ts --check        # the corpus and questions rebuild to FROZEN.sha256
npx tsx scripts/realism/heldout/settle.ts --check       # key, rubric, readings, agreement and split re-derive from the saved model outputs
npx tsx scripts/realism/heldout/power.ts                # the power table (no model call)
npx vitest run test/heldout.test.ts
```

`settle.ts --check` needs the saved raw model outputs, which are kept outside the repo with the corpus: `$CLARITY_REALISM_DIR/heldout/{readings,adjudications,merges}/`.
