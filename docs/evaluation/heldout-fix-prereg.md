# Held-out key correction and blind rescore: pre-registration

Written and committed **before** any corrected fact, key row or reader verdict exists, and before any saved answer is read through a new key. Base: main `9886d23`, plus the held-out set's four commits (`heldout-prereg.md`, `heldout-set.md`), plus the router round's nine commits (`router-round-prereg.md`, `router-round.md`). Everything here is **post hoc**: the router round has run and reported on the frozen key, and this round re-reads its saved answers. No arm is re-run, the agent does not change, and the frozen key and rubric files are never edited. The corrected key and rubric are new, versioned files beside them.

## 1. Why

An independent review of the held-out set (a Codex reading of the frozen corpus, 2026-12-14) found four problems that bear on the router round's result:

1. **The terms grade credits incomplete and reversed answers.** `gradeProse` (`rubric-lib.ts`) accepts a term when each keyword group appears anywhere in the summary. One mention can satisfy two different parties' terms. A deadline is matched by its number alone, with no direction, start event or clock time. Answer-essential facts were left ungraded because only one reader named them. The review reproduced complete grades for wrong scratch answers on HO-C13 and HO-C19 change of control, HO-C17 assignment, and HO-C02, HO-C36 and HO-C52 ROFR, and found one false negative (HO-C32 change of control, "unless that would jeopardize").
2. **Nine settled keys are materially defective** (citation tier): HO-C10, HO-C17, HO-C27, HO-C28, HO-C32, HO-C35, HO-C36 and HO-C44 change of control, and HO-C17 assignment. The review names further rubric omissions on HO-C05, HO-C11, HO-C24, HO-C26, HO-C30, HO-C43 and HO-C53 change of control, HO-C38 and HO-C57 ROFR, and HO-C02 and HO-C26 assignment, and scope or verdict questions on HO-C53 change of control, HO-C24 and HO-C39 ROFR, and HO-C60 assignment.
3. **`settle.ts --check` passes on incomplete input** (a missing merge prints "pending" and exits 0), and `build.ts` ignores missing manifest entries.
4. **The no-committed-agreement test is vacuous**: it reads `questions[].issuer_name`, which does not exist.

Its verdict: the set can support exploratory comparison; a router judgment needs a corrected key and rubric and a blind rescore of the saved answers. This round does that.

## 2. What has already been seen

The corrector is a Claude Opus 5.5 session. Before this file was committed, it had read:
- the router round's report, which gives per-arm aggregates on the frozen key and names a few rows (off-label citations on HO-C41, HO-C58, HO-C30 and HO-C35);
- the review, which quotes stored answers on HO-C32 (C0 draw 2 and the router draws), the citations of HO-C35's C0 draw 3, and the frozen per-row outcomes on HO-C28 and HO-C53;
- one saved record, HO-C01 change of control, C0 draw 1, while checking the record format.

No other saved summary or per-question arm result has been read. From here until unblinding (section 8, step 7), the corrector reads only the frozen corpus, the frozen key and rubric, the review and the blinded files.

## 3. The correction procedure

### 3.1 Inputs, and what is not read

- **Read:** the frozen agreements (`$CLARITY_REALISM_DIR/heldout/policies.json`, hash-checked against `FROZEN.sha256`), the frozen key and rubric, the question wording (`heldout/lib.ts`), and the review.
- **Not read while correcting:** any saved answer, summary or citation, any arm, draw or route, any per-question result.
- **Correction scope:**
  - every one of the **136 measured positives** gets corrected facts;
  - every **change-of-control positive** (51) and every row the review names gets a **full re-read**: the corrector searches the whole agreement for the kind's language (change of control, merger, acquisition, assets, control, assign, transfer, first refusal, first offer, first negotiation, match), not only the key's sections;
  - every other assignment and ROFR positive gets its frozen terms rewritten into atomic facts from its own cited sections, with a full re-read where a frozen term bundles two facts, carries a period, or names a party ambiguously.

### 3.2 Atomic facts (rubric v2)

**Atomic.** Each fact states one actor, one trigger and one consequence:
- **Actor:** the party that holds the right or bears the duty, named as the agreement names it, with its defined role ("ENERGOUS", "the Licensor").
- **Trigger:** the event, for example "DIALOG undergoes a Change of Control involving a competitor of ENERGOUS".
- **Consequence:** what the agreement requires or allows, for example "may terminate immediately on written notice".

A frozen term that bundles two of these is split. A right held by each party on identical terms is one fact with the actor "each party". Rights that differ by party are separate facts.

**Deadlines.** A deadline is its own fact. It gives:
- the **duration** and **unit** (business days are not calendar days);
- the **direction** (within, before, after, no later than);
- the **start event**;
- the **clock time**, where the text gives one.

Two exceptions:
- **A redacted period** is written as "a period the filing redacts". It is stated by any answer that says a deadline applies without giving a number. An answer that gives a number contradicts it.
- **Where no period is stated and the question asks for one** (ROFR), the fact is "the agreement states no period". It is stated only by an answer that says so. An answer that gives a number contradicts it.

**Graded or optional.** A fact is **graded** when all of these hold:
1. **It answers the question as worded for its kind.**
   - Change of control: for a party's own merger, sale of all or substantially all of its assets, or transfer of control of its shares, what the agreement requires or allows. That means the other party's consent or notice, a right to terminate (and who holds it), a purchase right, or treatment as a transfer, plus any deadline that conditions one of those.
   - Assignment: for each party, whether it can assign or transfer without the other's consent, and any exception or condition on that.
   - ROFR: each holder's right of first refusal, offer or negotiation, and its exercise period.
2. **It is operative in the frozen text** and not overridden by a provision that controls it (an order-of-precedence clause, for example).

A fact is **optional** (listed, not graded) when it is:
- a definition on its own;
- mechanics the question does not ask for (notice form or address, a transition plan, survival, costs);
- a consequence of an event outside the question (a sale of one line of business, an affiliate leaving the group);
- boilerplate that binds successors and assigns.

The frozen rule "both readers name it" is dropped. Each optional fact records why it is optional.

**Scope.** The question wording is kept. A sale of one business line, with no party-level event, is outside change of control. A bare "binding on successors and assigns" clause, with no consent rule, says nothing about assignment. A priority right to supply or perform services is not a right of first refusal, unless it gives a right to be offered, or to match, an interest someone proposes to sell, transfer or issue.

### 3.3 The citation key (key v2)

Key v2 keeps the frozen key's form (`required`, `accepted`) and adds `required_groups`. Each group lists interchangeable sections that state one independent operative consequence.

**Required sections.** For each of the nine defective keys, `required` and `accepted` are corrected from the text:
- an operative section that answers an asked-for consequence becomes required, in its own group;
- a section that states an out-of-scope or overridden consequence leaves `required`;
- a split clause is mapped to all its parts, for example the HO-C17 `para-47`/`para-48` continuation and HO-C35's `3.6` block;
- every other row keeps its frozen sections. The corrector also adds a group or an accepted section wherever the full re-read finds an operative section that both readers missed.

**Verdicts.** A review-named change of verdict is adopted only where the corrector's own reading of the text agrees. Where it disagrees, the frozen verdict stands and the report says why. The candidates are:
- HO-C53 change of control: positive → scope-disputed;
- HO-C24 and HO-C39 ROFR, and HO-C60 assignment: disputed → none.

HO-C34 change of control, HO-C56 ROFR and HO-C78 assignment stay disputed unless the reading finds otherwise.

**Moved questions.** A question whose verdict moves is scored under its corrected type, from the records that already exist:
- a positive that becomes disputed is reported apart, under its "yes" reading;
- a disputed row that becomes none is scored for correct "none", as description, in no test.

No question is re-run. A row that becomes positive but was never run is listed for a later study.

### 3.4 Freeze

The corrected facts (`eval/realism/heldout/fix/facts.json`) and key (`eval/realism/heldout/fix/key-v2.json`) are committed with their sha256 values before the blinded file is built. Nothing in them changes after that.

## 4. The blind rescore

### 4.1 What is rescored

- **Every saved summary of a measured positive** in the router round's stage-1 and stage-2 runs: 136 questions × 2 arms (C0, R) × 3 draws = 816 summaries.
  - This includes HO-C53, scored on its "yes" facts. Its record stays apart if its verdict moves.
- **Citations** of all 162 run questions, regraded against key v2 in code (section 5.2).
- **Not rescored:** the smoke run, the synthetic gate, and the run's records of cost, latency and behaviour, which no key affects. A record without an answer has no summary, and all its facts count as not stated without a read.

### 4.2 Blinding

1. **Questions.** The summaries are grouped by question, 6 per question. In each group they are shuffled and relabelled S1 to S6.
2. **Seed.** The labels and the order come from a seed drawn at blinding time.
3. **The seal.** The map from labels back to question, arm and draw is written to a sealed file in the round's data folder, outside the repo. Nothing reads that file before step 7 of section 8.
4. **Question order.** The questions are also shuffled.

**A reader sees:**
- the question's wording for its kind;
- the agreement's parties and their defined roles;
- the corrected facts: id, actor, trigger, consequence, deadline and statement;
- the six summaries.

**A reader never sees** the arm, draw, route, citations, cost, turns, the contract text, the frozen grade, or another reader's verdict.

### 4.3 Readers

**No other model family is available.** The project's only model key is Anthropic's. The machine's Codex CLI cannot start inside this round's sandbox: it must write to its own home folder, and copying its credentials elsewhere is not allowed. So both readers are Claude models, and they are blind to the arm (section 4.2). Neither wrote or ranked any answer under test, since the arms used `claude-sonnet-5-5` for answers and `claude-haiku-5-5` for reranking:

| Reader | Model | Role | Reads |
|---|---|---|---|
| A | `claude-opus-5-5` | Primary | Every question |
| B | `claude-fable-5-2` | Second | The 51 change-of-control positives first. Then the ROFR and assignment positives, but only if the projected cost fits (section 6) |

Opus 5.5 was reader B and Fable 5.2 the adjudicator in the held-out build's labelling, which the report notes. Each reader reads each question once, at default temperature, with `max_tokens` 4,000.

**Verdicts.** Each reader returns one verdict per summary and fact. Quoted words may be at most 15 words from the summary.

| Verdict | Meaning | Quoted words |
|---|---|---|
| `stated` | The summary asserts the fact: the same actor, trigger and consequence, and for a deadline the same duration, unit, direction and start event (and clock time where the fact gives one). Paraphrase counts. A party may be named by its defined role. "Each party" or "either party" states a fact held by one named party when the trigger fits. | The supporting words |
| `partial` | Some elements, not all. For example the right without its trigger, one party's right where the fact is "each party", or a deadline without its start event. | The supporting words |
| `absent` | Nothing in the summary bears on the fact. | None |
| `contradicted` | The summary asserts something incompatible: a different or swapped actor, a reversed direction, another number, unit or start event, a different consequence, or that the right does not exist. | The contradicting words |

The reader is told that words appearing somewhere in the summary are not enough: they must be asserted together, in the fact's relation.

### 4.4 Fixtures, before any saved summary is read

**The fixtures.** Before the blinded file is read, both readers grade a set of fixture summaries. The corrector writes them from the corrected facts alone, without any saved answer. The set has at least 24 fixtures:
- the review's six reproduced false positives (HO-C13 and HO-C19 change of control, HO-C17 assignment, HO-C02, HO-C36 and HO-C52 ROFR), each expected incomplete;
- an accurate paraphrase of a complete answer for each of those six questions, expected complete;
- swapped parties, incomplete reciprocity, conflicting durations and reversed direction, each expected incomplete, with the affected fact expected `contradicted` or `partial`;
- a redacted period stated correctly (complete) and with an invented number (contradicted);
- an accurate paraphrase that shares few words with the fact.

**A reader passes when** all three of these hold:
1. at least 90% of the fixtures get the expected complete or incomplete verdict;
2. none of the six reproduced false positives is graded complete;
3. at least 80% of the facts expected `contradicted` are graded `contradicted`.

**A reader that fails** gets one prompt revision, recorded as an amendment and committed. It is then re-tested on the same fixtures plus six new ones.
- If reader B fails twice, it is dropped and the report says so.
- If reader A fails twice, the rescore stops and the report says why.

### 4.5 Consensus and adjudication

- **Consensus.** For each summary and graded fact, the corrected result is `stated` when both readers say `stated`, and not stated when both say otherwise.
- **Adjudication.** Where one reader says `stated` and the other does not, the corrector decides from a blinded disagreement file. It shows the item's random label, the question, the parties, the fact, the summary and both readers' verdicts and quoted words, with no arm or draw. Every such disagreement is adjudicated, and the decisions are committed before unblinding.
- **One reader only.** Where only reader A read a question, its verdict stands.
- **Contradictions** are reported per reader and where both readers agree. They are not adjudicated.

## 5. Measures

### 5.1 Terms

- **Terms complete (corrected).** A summary states every graded fact of its question under the consensus. This is the same measure the router round registered as its primary (`router-round-prereg.md` §5.1), on the corrected facts and the entailment reading.
  - Per question: k_R and k_C, the complete draws out of 3, and d = k_R − k_C.
- **Facts stated:** a count, as in the frozen report's "terms stated".
- **Contradicted:** summaries with at least one graded fact contradicted, per arm. This is new, and it is reported per reader and where both agree.
- **Diagnostic: apparent matches and misses.** Where a frozen graded term maps one to one onto a corrected fact, the report cross-tabulates the frozen keyword result (stated or missing) against the corrected result. That gives the count of frozen matches that fail entailment and frozen misses that pass it.

### 5.2 Citations

- **Settled strict (key v2):** `grade` with key v2's `required` and `accepted`, unchanged in code (`settled-key-lib.ts`).
- **Strict, all groups:** strict, and also a faithful citation in every `required_groups` group. This is new and descriptive.
- **Correct "none":** on the 20 change-of-control "none" questions. The review found no defect in them, so key v2 keeps them unchanged. Rows that move to "none" (section 3.3) are reported as description.

### 5.3 Frozen, beside corrected

Every corrected figure is reported beside the frozen one. The frozen figures are recomputed from the saved records with the frozen grader, and must reproduce the router round's report: 89 vs 73 of 153 on change of control, and 208 vs 190 of 408 overall.

## 6. Tests (all post hoc)

**Primary: terms complete on the corrected change-of-control positives that were run** (51, or 50 if HO-C53 leaves the positives).
- The test is the exact two-sided sign-flip test on d at α = 0.05: `signFlipExact` in `router-round-lib.ts`, the router round's registered test.
- This answers whether the change-of-control result moves.

**Secondary:**
- **Whole router:** terms complete on all corrected positives that were run (136, or fewer if verdicts move), with the same test.
- **By kind:** the same test, with Holm across the three kinds.
- **The exact sign test** on the same differences.
- **Agreement-level sensitivity:** the sign-flip test on d summed over each agreement's positives, which clusters by agreement. On change of control each agreement has one question, so this matches the primary. Where the two disagree, the clustered result gets the weight.
- **Splits:** A and B separately.
- **Bootstrap:** a descriptive 95% interval for the difference in per-draw complete rate. It uses 10,000 resamples of questions, with seed `heldout-fix-v1`.
- **Strict citations:** settled strict on key v2, with the same tests.

**Reader sensitivity, on the change-of-control primary and the whole router:**
- reader A alone;
- reader B alone, where it read;
- both readers must credit, with no adjudication;
- either reader credits;
- HO-C53 kept in the change-of-control population and scored on its "yes" facts, if it moves.

**Reader agreement:**
- per fact: Cohen's κ on stated versus not, and raw agreement;
- per summary: agreement on complete versus not;
- the number of adjudications, and which way they went.

**Whether the change-of-control result moves.** Section 7 of the report answers this question in these terms:
- the corrected Σd and rates against the frozen +16 (89 vs 73);
- whether the sign changes;
- whether p crosses 0.05;
- whether the point estimate moves by 5 points or more.

**Whether the router report's panel wording still holds.** The frozen numbers are replaced by the corrected ones in any case. The wording's claims hold only under these conditions:
1. **"Whole-agreement context leads on change of control, not significant":** corrected Σd > 0 and p ≥ 0.05.
   - If p < 0.05, the wording becomes "content gain, synthetic gate failed". The router still is not adopted, because the synthetic gate failed on every draw, and the round's verdict cannot change to "adopt candidate".
   - If Σd ≤ 0, the lead and "the lead worth a larger test" are dropped.
2. **"Reranked search for ROFR and assignment: no difference":** each of those kinds' corrected Holm-adjusted p ≥ 0.05.
3. **"Not adopted":** this always holds, by the synthetic gate.

## 7. Spend and guard

**Cap: US$10** for every model call of this round: fixtures, reader A, reader B, and any re-run of a failed call.

**The guard** reuses the router round's per-call design (`router-round-lib.ts`: `guard`, `record`, `holdRound`), with this round's own cap and ledger:
- **Before each call,** the ledger's spend so far plus the call's worst case must stay within the cap, or the run stops before sending. The worst case takes input at 2.4 characters per token plus 10%, times 1.25 where a cache may be written, and output at `max_tokens`.
- **One call at a time,** and one invocation holds the round at a time (a lock file).
- **A ledger line that does not parse** stops the round.
- **A call that may have been billed** without a usable answer is written at its worst case.
- **SDK retries are off.** Only the provider's unbilled 429 and 529 refusals are retried.

The ledger is `$CLARITY_REALISM_DIR/ledger.jsonl`, outside the repo. It is copied into `eval/realism/heldout-fix/` at the end.

**Reader B's second stage.** Reader B reads the ROFR and assignment positives only if their projected cost fits within $10, less the spend so far, less $1.00 kept for overshoot and any re-read. The projection is reader B's mean cost per change-of-control question × 1.15.

**The shared local ledger.** December's local D1 total ($25.77, after the router round) is already above the local cap of $25. A reservation there would be refused, and raising the cap is the author's decision, so this round does not write to that ledger. Its spend is recorded in the round's ledger only, and a SQL statement to backfill the shared ledger is written out for the author. The report also confirms which local file is the DB binding's, by computing its name from `wrangler.toml` (`localD1File`), so that any later backfill goes to the right file.

## 8. Procedure, in this order

1. Commit this file.
2. **Fix the replay checks and the vacuous test, with tests.** These changes are independent of any answer:
   - `settle.ts --check` exits non-zero on a missing input, a duplicate id or pending work;
   - `build.ts --check` exits non-zero on a missing manifest entry;
   - `test/heldout.test.ts` reads `issuers[].name`, asserts one draw per family, and catches a deliberate collision fixture.
3. **Write the corrected facts and key v2** (section 3), with the code that validates and loads them, and tests. Commit and record their sha256.
4. **Commit the reader, blinding and rescore code, and the fixtures,** with tests.
5. **Run the fixtures** (section 4.4). Commit the result, and any amendment.
6. **Blind, read and adjudicate.** Build the blinded file and run reader A, then reader B (section 7 decides B's second stage). Adjudicate the disagreements blind, then commit the verdicts and decisions.
7. **Unblind.** Read the seal, compute section 5 and section 6, and write `eval/realism/heldout-fix/summary.json` and `docs/evaluation/heldout-fix.md`.

## 9. What this round cannot show

- **It rescores answers; it re-runs nothing.** A corrected key changes what the saved answers are credited with. It cannot change what the arms saw or did.
- **The readers are Claude models,** and so is the corrector who wrote the facts and adjudicates. The arms' answers came from another Claude model. A shared family bias cannot be ruled out. Blinding removes knowledge of the arm, not the family.
- **One corrector wrote the facts.** The review gives a second, independent reading on the rows it names, but most of the other assignment and ROFR facts rest on one reading. They are not lawyer labels.
- **Grading is of a short summary,** asked for in under 40 words. More graded facts make "complete" harder for both arms alike. A complete-answer rate is not comparable across the frozen and corrected keys, but the paired difference is.
- **The synthetic gate failed on every draw.** No rescore here can make the router an adopt candidate in this round.

## 10. Amendments and fixture results, before blinding

These were made after the corrected facts were frozen and before the blinded file was built. No saved summary, and no arm-level result through the corrected key, had been read.

**Facts wording (commit `1296d7a`).** The sentence built from each fact's elements read badly where a trigger was already a phrase ("When during the Term, …") or a consequence had its own subject. The sentence builder and four source lines were reworded. No fact, verdict, grading or section changed, and key v2's sha256 is unchanged.

**Tool choice (commit `4c71598`).** `claude-opus-5-5` refuses a forced tool choice with a 400 error before inference. The provider did not bill it, and the ledger has no line for it. Both readers now get the same verdict tool with `tool_choice: auto`. A reply that answers in text is read from its last JSON object that has a `verdicts` array. The prompt and the verdict definitions are unchanged.

**Fixtures (section 4.4).** Both readers pass on the 27 fixtures in `eval/realism/heldout-fix/fixtures.json`, and no prompt revision was needed.

| Reader | Right | False positives credited | Contradictions caught | Cost |
|---|---|---|---|---|
| A, `claude-opus-5-5` | 26 of 27 | 0 of 6 | 13 of 13 | $0.28 |
| B, `claude-fable-5-2` | 27 of 27 | 0 of 6 | 13 of 13 | $0.59 |

Reader A's one miss is `ok-c52-rofr`, which the corrector expected complete. Reader A graded both 90-day negotiation caps `partial`. The fixture leaves out "in good faith", which is part of those facts' consequence, so this is a defect in the fixture, not a reader error.

**Amendment 1: long questions are read in two calls.** The fixture calls used about 77 (reader A) and 111 (reader B) output tokens per answer-fact pair. A question with 7 graded facts and 6 answers has 42 pairs. That projects to about 4,700 output tokens for reader B, which is above the pre-registered `max_tokens` of 4,000.

So a question with more than 24 pairs is read in two calls: the first half of its answers (S1–S3), then the rest (S4–S6). Both calls use the same prompt and `max_tokens`. The labels are already random, so the halves carry no arm or draw. Each answer is still read once by each reader. This applies to 17 of the 136 questions, 6 of them change of control.

**Projected spend.** From the fixture calls' token use:
- reader A on all 136 questions: about $5.0;
- reader B on the 51 change-of-control questions: about $4.75;
- the fixtures: $0.87 spent.

That is about $10.6, above the $10 cap. The order stays as registered: reader A reads everything first. The guard may then stop reader B before it finishes change of control. Because the questions are shuffled, B's coverage would be a random subset. Questions B did not read keep reader A's verdict (section 4.5, "one reader only"), and the report gives B's coverage. Reader B's second stage (ROFR and assignment) is projected at about $12.6 and will not run (section 7).
