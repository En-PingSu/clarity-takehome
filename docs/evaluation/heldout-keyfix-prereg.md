# Held-out key v3 and blind re-grade: pre-registration

Status: registered before any re-grade. No reading under key v3 has been made, and no new blinded file exists.

## 1. Why

The review of key v2 and its blind rescore (`heldout-fix-prereg.md`, `heldout-fix.md`) found two defects that block adopting key v2 as the held-out key, and three that this run must fix:

1. **The citation key still credits missing or out-of-scope evidence.** On HO-C10 and HO-C36, a required group lets blocks with different content stand in for each other. On HO-C28 and HO-C44, out-of-scope or overridden text stays accepted. `keyV2()` also unions the frozen accepted list into every positive row, so no frozen citation can be retired.
2. **The content score depends on how "stated" is applied.** On the 43 doubly-read change-of-control questions, the primary's p ranges from 0.006 to 0.12 across the reader rules (A alone, B alone, both, either, adjudicated). 98 of the 101 splits were reader A saying `partial` where reader B said `stated`. The rubric did not say which elements of a trigger or condition an answer must state.
3. **Spend guard (finding 5).** The guard checked the cap before a call, but made no durable reservation, and it read a missing round ledger as zero spend.
4. **Unblind path (finding 6).** The report read and copied the seal before checking that the frozen baseline reproduced. It also reported a mismatch instead of failing on it, hardcoded "not adopted", kept no input digests, and let maps collapse duplicate ids.
5. **Reporting (finding 4).** Give full p values and the pooled result's sensitivity to the reader rule.

This round builds key v3 (citations) and rubric v3 (facts and a written "stated" standard). It re-grades the saved answers blind, and reports key v2 and key v3 side by side, with a verdict on whether key v3 is fit to adopt. It re-runs no arm and changes no agent.

## 2. What has already been seen

The corrector who writes key v3 and this file has seen the following. All of it is listed so that the reader of the results can weigh it.

- **Aggregates.** The frozen and key v2 aggregates, from `heldout-fix.md` and the review. Key v2 change of control: 104 vs 88 of 150, p = 0.0503. Whole router: 263 vs 238 of 405.
- **The review's row-level quotes.** These are the only arm- or draw-level details seen:
  - all three router draws on HO-C10 cite §17.1 without §17.2;
  - the three C0 draws on HO-C44 cite §21 without the main clause, and the router draws cite both;
  - four draws on HO-C28 cite both blocks;
  - HO-C32's C0 draw 2 needed adjudication D007;
  - all six HO-C36 draws cite Article XIX.
- **Key v2's adjudication file.** The corrector read its rule and the arm-blind decision reasons, with their question and fact ids. No summary text and no arm or draw were shown there.
- **Not opened:** the saved citation records (`cite-main*.json`), the earlier seal (`eval/realism/heldout-fix/seal.json`, committed by the last round), `summary.json`'s per-question rows, and any blinded summary.

No key v3 decision below depends on an arm or a draw. Every citation fix comes from the agreement text and the review's source check. The "stated" standard comes from the split types the review counted, not from any answer.

Because the earlier seal is in the repo, the earlier labels can be mapped to arms. So this round blinds afresh, with a new seed (section 6.2).

## 3. Key v3: the citation key

### 3.1 Format

Key v3 lives in its own folder: `eval/realism/heldout/fix3/{facts.src, facts.json, key-v3.json, FIX.sha256}`, loaded by `keyV3()`. Key v2 (`eval/realism/heldout/fix/`) stays frozen, byte for byte. The source starts as a copy of key v2's source and adds two line types per question:

- **`context:`** sections that may be cited as background: notices, definitions, cross-references, and related provisions outside the question's operative rule. They are on-label for legacy strict, and never satisfy a required group.
- **`retire:`** frozen accepted sections that a controlling clause overrides. They leave the accepted list. Citing one fails operative coverage (section 3.2).

**No blanket union.** Key v3's accepted list for a row is its groups, its `accept:` and `context:` sections, and the frozen accepted list minus `retire:`. Every frozen accepted section that is not in a group or `accept:` is written out as `context:` or `retire:`, so the build can check that nothing was dropped by accident.

**Build checks** (`fix3-build.ts`, which refuses to write on any problem):
- every section in a required group is named by a graded fact of that row;
- every graded fact names at least one section in a required group;
- every frozen accepted section of a positive row is in a group, `accept:`, `context:` or `retire:`;
- no section is in two of group, `accept:`, `context:` and `retire:`;
- every named section exists in the agreement, as in key v2.

### 3.2 Citation measures under key v3

1. **Legacy strict (key v3):** `grade` in `settled-key-lib.ts`, unchanged. Required is the union of the groups. Accepted is groups + `accept:` + `context:` + frozen accepted − `retire:`.
2. **Operative coverage (new; replaces "all groups"):** legacy strict on key v3, plus a faithful citation in every required group, plus no faithful citation of a retired section.

Both are computed in code over all 162 run questions. No model is involved.

### 3.3 Row fixes

**Rows the review names.**

| Row | Key v2 | Key v3 |
|---|---|---|
| HO-C10 CoC | groups `19.2 ; 42.2 ; 17.1, 17.2` | groups `19.2 ; 42.2 ; 17.1 ; 17.2`: §17.1(b) (the resolution or bulk-sale default) and §17.2(a) (120 days' notice) are both required. The non-compete fact adds "or provide its similar services without an agreement". |
| HO-C17 assignment | the affiliate scope is optional | The consent-default fact's scope becomes essential: consent is needed for a transfer to a Third Party, a term that excludes the parties' Affiliates (`para-9`, accepted). The optional affiliate fact folds into it. |
| HO-C27 CoC | family carve-out optional | The trigger carries the Dexcel family carve-out as bracketed context ("an acquisition of Dexcel by a Family Member, or an entity Controlled by Mr. **** or a Family Member, is not a Change of Control"). An answer that contradicts it is contradicted. The material-competitor qualifier stays essential. |
| HO-C28 CoC | `para-18` (§6.4, CRIC) accepted | `para-18`, `para-3` and `para-4` become `context:` and never satisfy a group. The graded §10.7 fact gains a bracketed guard: §6.4's Change of Control turns on a competitor's holdings in, or board nominations at, CRIC Holdings Limited, which is not a party. It is not a right on a party's own merger or change of control. An answer that offers §6.4 as a party's change-of-control right contradicts that fact. |
| HO-C36 CoC | groups `Article XIX, Article XIX/p2 ; Article XXII` | groups `Article XIX ; Article XXII`. The block with Article XX's operative termination and its exception is required, and the definition (`Article XIX/p2`) moves to `accept:`. The Article XX trigger is normalized: "a Change of Control", with the three branches of the definition in brackets (asset sale; merger or consolidation without survival or majority control; a stock transaction without majority control). The Article XXII trigger is normalized on its own: an offer to buy all or substantially all of the assets, or to merge or consolidate (with the survival and voting detail in brackets). It has no stock-transaction branch. "Executed by an officer of Licensor" is bracketed as form, and "prior" consent stays essential. |
| HO-C36 ROFR | trigger carries the definition detail | Same Article XXII normalization. The 5-business-day window keeps 11:59 p.m. Eastern. |
| HO-C44 CoC | `preamble/p14`, `preamble/p15` accepted | `retire: preamble/p14, preamble/p15`: Attachment A §6 is overridden by the main clause and the order of precedence (`preamble/p12`). Groups stay `preamble/p9 ; 21`. The §21 notice fact adds the essential "to the extent permitted by law" and the three-month horizon. The §21 termination fact is scoped to the compatible case: Buyer's right on the ExxonMobil selling affiliate's Change of Control, on Buyer's sole-discretion conclusion that the change may harm it. The bracket says that on Buyer's own change, the main clause limits Seller to termination required for legal compliance. |
| HO-C13 CoC | the competitor right merges two branches | Split. The graded competitor fact covers branch (A): the other party's Change of Control involving a competitor of the first party ("as reasonably determined by" in brackets). Branch (B), where a party or its Affiliate acquires a competitor, becomes optional, as an acquisition by the party, not a change of control of it. The notice and expiry windows stay graded for (A). "By written notice" is bracketed on the acquirer's right. |
| HO-C52 ROFR | "in good faith" essential | "[in good faith]" is bracketed in both negotiation-cap facts (manner, section 5). |
| HO-C17 CoC, HO-C32, HO-C35 | accepted by the review | No change. |

**Rows found like them.** A scan of every positive row compared each required group's sections with the graded facts that name them, and listed accepted sections no graded fact names. These rows change:

| Row | Key v3 groups (`;` between groups) | Reason |
|---|---|---|
| HO-C07 CoC | `5.1`; `5.1/p2` to accept | the definition's continuation is not operative |
| HO-C09 CoC, HO-C09 assignment | `Article IX ; Article IX/p2` | the assumption and Other Agreements conditions are only in p2 |
| HO-C14 CoC | adds `1.6.2` | the graded compensation-duration fact is only in 1.6.2 |
| HO-C15 assignment | `24`; `5.2` to accept | 5.2 carries no graded fact |
| HO-C18 assignment | adds `16/p2` | a graded fact is only in 16/p2 |
| HO-C19 CoC, HO-C19 assignment | `8.11/p3 ; 8.11/p4` | the notice condition is only in p4 |
| HO-C20 CoC | `8.01 ; 3.03 ; 3.03/p2` | the license's ending has its trigger in 3.03/p2 and its consequence in 3.03 |
| HO-C23 CoC | `para-9 ; para-10` | each block holds a distinct graded fact |
| HO-C25 assignment | `para-22 ; para-24` | Parent's and SpinCo's transfer rules are distinct |
| HO-C26 assignment | `12.4 ; 10.3`; `10.2` to accept | each holds a distinct graded fact |
| HO-C36 assignment | `Article XXIV ; Article XXIV/p2`; `Article VI` to accept | the conditions are in p2 |
| HO-C41 CoC | `para-12`; `para-11` to accept | the assignment right is in para-12 |
| HO-C41 assignment | `para-11 ; para-12` | the default and the exception are in different blocks |
| HO-C44 assignment | `preamble/p20 ; preamble/p29 ; 18` | Attachments A, G and H each have graded rules |
| HO-C45 ROFR | `2.02`; `2.02/p2` to accept | the right and its period are in 2.02 |
| HO-C53 assignment | adds `para-5` | a graded fact is only in para-5 |
| HO-C57 ROFR | `1/p2 ; 1/p3`; `1/p4` to accept | each holds a distinct graded fact |
| HO-C58 assignment | `para-17 ; para-8 ; para-6, para-12` | para-6 and para-12 carry the same transfer rule and stay interchangeable |
| HO-C61 CoC, HO-C61 assignment | `12/p2`; `12` to accept | the operative rules are in 12/p2 |
| HO-C62 ROFR | `para-6`; `para-7` to accept | the right and its period are in para-6 |
| HO-C70 assignment | `9.1 ; 9.1/p2` | each holds a distinct graded fact |

The build's checks (section 3.1) are the final word on these: a row the checks flag is fixed by the same rule (split a group whose sections carry different graded facts; move a section with no graded fact to `accept:`). Every such fix is listed in the row's `change:` lines and in the report.

**Accepted sections with no graded fact** (97 in 59 rows, most of them notices, definitions and boilerplate) become `context:`. That changes no legacy strict score. The only retirements are text that a controlling clause overrides: HO-C44 CoC `preamble/p14` and `p15`. Unrelated boilerplate that the frozen key accepted (for example a counterparts clause) stays as context, and the report lists it as a known leniency of the legacy score. Operative coverage does not depend on it.

### 3.4 Regression tests (before any reading)

Contract-backed scratch citation records, graded in `test/heldout-keyfix.test.ts`:

| Record | Key v2 | Key v3 operative coverage |
|---|---|---|
| HO-C10: §19.2, §42.2, §17.1, no §17.2 | passes all groups | fails |
| HO-C10: all four blocks | passes | passes |
| HO-C28: §10.7 and §6.4 | passes | passes (6.4 is context) |
| HO-C28: §6.4 alone | fails | fails |
| HO-C36: `Article XIX/p2` and `Article XXII` only | passes both | fails |
| HO-C36: `Article XIX` and `Article XXII` | passes | passes |
| HO-C44: main clause, §21 and Attachment A §6 (`preamble/p14`) | passes both | fails |
| HO-C44: main clause and §21 | passes | passes |

Each changed group in the second table gets the same pair: one record missing the new group, which fails, and one with every group, which passes.

## 4. Rubric v3: the facts

The facts are key v2's, with the edits in section 3.3. Every edit is in a `change:` line. The readers read graded facts only, as before. A fact's text in square brackets is context: an answer need not state it, but must not contradict it. Under section 5, unbracketed text is essential.

## 5. The "stated" standard

The readers apply this standard, and the adjudicator decides by it. The paired examples use two fictional companies, Alpha Corp and Beta Ltd. The prompt that carries this standard (`READER_SYSTEM_V3`) is committed with the code. Its text is this section's rules and examples, reworded only for the reader.

**S1. Actor.** "Each party", "either party" or "neither party may" states a fact held by each party. One named party's right, where the fact is held by each party, is `partial`. A swapped holder is `contradicted`.
- Fact: each party may terminate if the other undergoes a change of control.
- Stated: "Either party can end the agreement if the other changes control."
- Partial: "Alpha may terminate if Beta undergoes a change of control."

**S2. Trigger families.** A trigger names one or more families of event:
- (a) control of the party changes: a merger, consolidation, change of control, or acquisition of its shares or control;
- (b) a sale or transfer of all or substantially all of its assets or business;
- (c) any other named event.

The answer must cover every family that the fact's unbracketed trigger lists. Naming only some of them is `partial`. A trigger stated in wider generic words than the fact's ("on a change of control", where the fact covers only a merger or an asset sale) is `partial`. An answer that asserts an event the fact excludes ("including a sale of shares", where the fact has no share branch) is `contradicted`.
- Fact: Alpha may assign without Beta's consent when it merges or sells all or substantially all of its assets.
- Stated: "Alpha may assign without consent in a merger or a sale of substantially all its assets."
- Partial: "Alpha may assign without consent if it merges."

**S3. Defined terms.** Where the fact's unbracketed trigger is the agreement's defined term ("a Change of Control"), with its definition in brackets, the answer states the trigger by using the term or an equivalent ("a change of control of Alpha"). It also states the trigger by covering every family of the definition. Naming only some families is `partial`. The definition's detail (thresholds, survival, board election) is context and must not be contradicted.
- Fact: Beta may terminate when Alpha undergoes a Change of Control [defined as a sale of 50% or more of its voting stock, a merger, or a sale of substantially all of its assets].
- Stated: "Beta can terminate if Alpha undergoes a change of control."
- Partial: "Beta can terminate if Alpha merges."

**S4. Qualifiers outside the definition are essential.** A competitor or material-competitor limit, a threshold the fact states itself, a time horizon, "to the extent permitted by law", or a condition on someone's judgment ("if it concludes in its sole discretion that the change may harm it") is part of the fact. Leaving it out is `partial`.
- Fact: Beta may terminate if Alpha undergoes a change of control involving a competitor of Beta.
- Stated: "Beta may terminate if a competitor of Beta takes control of Alpha."
- Partial: "Beta may terminate if Alpha undergoes a change of control."

**S5. Form and manner are context by default.** Unless the fact leaves them outside brackets, these need not be stated:
- the form or mode of notice or consent (written, signed, executed by an officer, by registered mail);
- manner standards (in good faith, promptly, without delay);
- "immediately" or "forthwith" on a right, where the fact has no deadline.

An answer that contradicts them ("oral notice is enough") is `contradicted`.
- Fact: Alpha must notify Beta [in writing] [promptly] of a change of control.
- Stated: "Alpha has to tell Beta about a change of control."
- Contradicted: "Alpha need not notify Beta of a change of control."

**S6. Conditions, provisos, exceptions and limits are essential.** "Provided that", "unless", "only if", "not to be unreasonably withheld", "the assignee must assume the obligations in writing" and the like are part of the fact. Leaving one out is `partial`. An answer that names conditions without saying what they are ("if certain conditions are met") is `partial`.
- Fact: Alpha needs Beta's consent to assign on a change of control, and Beta may not unreasonably withhold it.
- Stated: "Alpha must get Beta's consent, which Beta cannot unreasonably refuse."
- Partial: "Alpha must get Beta's consent."

**S7. The consequence's effect is essential.** "May terminate" and "terminates automatically" are different consequences. One stated for the other is `contradicted`. So are "needs consent" for "needs no consent", and "may assign" for "may not assign".
- Fact: the agreement terminates automatically when Alpha undergoes a change of control.
- Stated: "A change of control of Alpha ends the agreement automatically."
- Contradicted: "Beta may terminate the agreement if Alpha undergoes a change of control."

**S8. Generic statements.** A statement that the answer applies to several rights states it for each of them. This holds when the answer says "each", "either", "both" or "in either case", or when the statement comes once, after all the rights, and is not limited to one of them. A statement made inside one right's description covers only that right.
- Facts: (1) Alpha may terminate on Beta's change of control within 30 days after notice of it; (2) Beta may terminate on Alpha's change of control within 30 days after notice of it.
- Stated (both): "Each party may terminate on the other's change of control, within 30 days after notice of it."
- Partial (fact 2): "Alpha may terminate within 30 days after notice of Beta's change of control; Beta may also terminate on Alpha's."

**S9. Deadlines** are read as in key v2: the same duration, unit, direction and start event, and the clock time where the fact gives one. "A period the filing redacts" is stated by an answer saying that a period applies without giving it, or that it is redacted. A number for it is `contradicted`. "The agreement states no period" is stated only by an answer saying no period is stated.
- Fact: Beta must exercise its right within 60 days after Alpha's notice.
- Stated: "Beta has 60 days from Alpha's notice to exercise."
- Partial: "Beta must exercise within 60 days." (no start event)

**S10. Paraphrase counts, and co-location does not.** Words from the fact appearing somewhere in the answer are not enough. They must be asserted together, in the fact's relation. An accurate paraphrase that shares few words with the fact is stated.

**Verdicts.** These are unchanged: `stated`, `partial`, `absent` and `contradicted`. Quotes are the answer's own words, verbatim and contiguous, at most 15 words.

## 6. The blind re-grade

### 6.1 What is re-read

**Every saved summary of a measured positive:** 136 questions × 2 arms × 3 draws, the same 816 summaries as the key v2 rescore. HO-C53 is included, read on its "yes" facts and reported apart, as before.

The standard (section 5) is itself one of the fixes, and it changes how every fact is read. Reading only the rows whose facts changed would mix two standards in one test. So every question is re-read, and none of key v2's readings is reused.

Citations of all 162 questions are re-graded in code (section 3.2).

### 6.2 Blinding

This works as in key v2 (shuffled S1–S6 labels per question, and a shuffled question order), with these changes:
- **A new seed,** drawn at blinding time and written only to the seal.
- **The seal** is written outside the repo, to `$CLARITY_REALISM_DIR/seal.json` (mode 0600). Its sha256 is recorded in the committed blinded file. Nothing reads the seal until every reading and adjudication is committed and every check in section 9.3 passes.
- **Digests.** The blinded file records:
  - the sha256 of each saved-record file it was built from;
  - the sha256 of facts v3 and key v3;
  - for each item, the sha256 of its summary text.

### 6.3 Readers

The readers are the same as before:
- reader A: `claude-opus-5-5`;
- reader B: `claude-fable-5-2`.

Neither wrote or ranked an answer under test: the arms answered with `claude-sonnet-5-5` and reranked with `claude-haiku-5-5`. No other model family is available to this round (section 11).

Settings are unchanged:
- `max_tokens` 4,000;
- `tool_choice: auto` with the `record_verdicts` tool;
- default effort;
- a question with more than 24 answer-fact pairs is read in two calls.

The system prompt is `READER_SYSTEM_V3`, which carries section 5. It is sent with a cache breakpoint, so repeated calls read it from the prompt cache.

**Order** (section 8 sets the spend stages):
1. fixtures, A then B;
2. A on the change-of-control positives, then B on them;
3. A on the ROFR and assignment positives, then B on them.

A and B may run at the same time, each holding its own lock. Every call's reservation is made under one exclusive ledger lock (section 8).

### 6.4 Reader fixtures

**The fixtures** are written from the facts and the standard, without any saved answer:
- key v2's 27 fixtures, corrected where key v3 changes a fact:
  - `ok-c52-rofr` stays complete, since "in good faith" is now context;
  - HO-C13 and HO-C36 are restated for the split and normalized triggers;
- 20 new fixtures: one stated and one partial-or-contradicted answer for each of S1–S8, on held-out questions, plus two more.

**A reader passes when** all four hold:
1. at least 90% of all fixtures get the expected complete or incomplete verdict;
2. none of the six reproduced false positives is graded complete;
3. at least 80% of the facts expected `contradicted` are graded `contradicted`;
4. at least 14 of the 16 S1–S8 pair fixtures get the expected verdict.

**A failing reader** gets one prompt revision, recorded as an amendment and committed. It is then re-tested on the same fixtures plus six new ones. If reader B fails twice, it is dropped. If reader A fails twice, the re-grade stops.

### 6.5 Consensus and adjudication

**Consensus**, per summary and graded fact:
- both readers say `stated`: stated;
- both say something else: not stated;
- they split: adjudicated;
- only A read: A's verdict.

**Quote provenance first.** Before adjudication, every quote is checked: verbatim, contiguous in the summary after whitespace is normalized, and at most 15 words. The disagreement file shows each quote's check result. The report counts the failures per reader.

**The adjudicator** is a separate session given only:
- section 5;
- the blinded disagreement file: the question, parties, fact, summary, and both verdicts and quotes, with no label, arm or draw.

It has no tools and no repo access, and its decisions are recorded as given. It is `claude-opus-5-5`, run as a separate agent session, so it is not reader A's call history. The report discloses that it shares a model with reader A.

**The adjudicator's own fixtures come first.** It decides 12 pre-written split cases (fixture answers, two per S1–S6), whose expected decisions are committed before it sees them. It passes with at least 11 right and none of the expected "not stated" credited. If it fails, the corrector adjudicates instead from the same blinded file, and the report says so.

**Binding.** Each decision carries the sha256 of the split it decides: the two cells, the summary and the fact. The report refuses a decision whose hash does not match a fresh derivation of the splits.

## 7. Measures and tests (all post hoc)

### 7.1 Primary

The primary is terms complete on the change-of-control positives under key v3 (50 questions, 150 draws per arm), with the adjudicated consensus. The test is the exact two-sided sign-flip test on d = k_R − k_C at α = 0.05: `signFlipExact`, the router round's registered test. The full p is reported, to 8 significant digits.

### 7.2 Secondary and sensitivity

- **Reader rule:** the primary, and the whole router, under A alone, B alone, both, either and adjudicated. Each gets Σd, rates and full p.
- **Pooled result:** whole-router terms complete (135 positives without HO-C53), with the same test, under each reader rule. The same is reported at agreement level: d summed over each agreement's positives, then the sign-flip test. That clusters the three kinds of one agreement. Where the two disagree, the clustered result gets the weight.
- **By kind:** the sign-flip test, with Holm across the three kinds.
- **The exact sign test,** splits A and B, and a bootstrap 95% interval for the per-draw rate difference: 10,000 resamples of questions, seed `heldout-keyfix-v1`.
- **Citations:** legacy strict and operative coverage under key v3, with the same tests on change of control and on the whole router.
- **Reader agreement** on doubly-read questions:
  - fact level: Cohen's κ on stated versus not, and raw agreement;
  - summary level: agreement on complete versus not, and κ;
  - splits by type (A partial / B stated, and the reverse);
  - adjudications and which way they went.
- **Contradicted summaries** per arm, per reader and where both agree.

### 7.3 Side by side

One table gives the frozen key, key v2 and key v3 on these measures:
- change-of-control terms complete;
- whole-router terms complete, also at agreement level;
- strict citations;
- all-groups or operative coverage.

The key v2 figures are recomputed from key v2's committed readings and decisions, and must match `heldout-fix.md` (section 9.3).

A descriptive breakdown splits the draws whose completeness moved from key v2 to key v3 into two kinds of row:
- rows whose facts changed (section 3.3);
- rows where only the standard changed.

This separates, roughly, the effect of the fact edits from that of the standard.

## 8. Spend and guard

**Caps.** The brief set a cap of US$12 for this round's model calls. The author then allowed up to US$25 if US$12 cannot cover the registered re-grade, for example a full second reader, provided the raise is recorded before spending past US$12. It is recorded here. The re-grade runs in two stages:

- **Stage 1, guard US$12:** reader fixtures (A, B), then A and B on the change-of-control positives. This alone settles the primary.
- **Stage 2, guard US$25:** A and B on the ROFR and assignment positives. Projected from key v2's actual cost per question:
  - A, 85 questions: about $3.3;
  - B, 85 questions: about $7.5.

  The full plan totals about $19. If the guard stops reader B in stage 2, the questions B did not read keep A's verdict, and the report gives B's coverage.

The adjudicator and the corrector are not API calls billed to the project's key, so they are outside the cap. The report says so.

**Per-call reservation (finding 5).** Each call goes through these steps:
1. Under an exclusive ledger lock, the round ledger's spend is computed. Reserve lines count at their worst case until their settle line is written. If that spend plus this call's worst case passes the stage's guard, the run stops before sending.
2. A `reserve` line is appended at the worst case:
   - input at 2.4 characters per token plus 10%, times 1.25 for a possible cache write;
   - output at `max_tokens`.
3. The same worst case is reserved in the shared spend ledger (below). A refusal there stops the run, and the round's reserve line is released at zero.
4. The call is sent with SDK retries off. Only the provider's unbilled 429 and 529 refusals are retried.
5. A `settle` line records the priced usage, and the shared reservation is settled at the same amount.

A call that may have been billed without a usable answer is settled at its worst case in both ledgers. The round ledger is `$CLARITY_REALISM_DIR/ledger.jsonl`. It is created only by an explicit `--init`. A missing ledger, an unparseable line, a settle line without its reserve, or a repeated reference stops the round.

**The shared spend ledger.** This is the `spend_ledger` table of the local D1 file of `wrangler.toml`'s top-level `DB` binding. The file is computed from the binding's `database_id` (`localD1File`), and the report states which file it is.
- Each call is reserved with source `script` and a per-call reference `heldout-keyfix-<step>-<uuid>`, then settled.
- The cap is the local Worker's `MONTHLY_SPEND_CAP_USD`. December's local total is already $35.63, above the committed $25. So, at the author's instruction, the worktree's `wrangler.toml` value is raised to 61 for this round only. That is $35.63 plus the $25 round guard, rounded up. The change is never committed, exported as a patch, or deployed. The report confirms this.
- Earlier rounds are not backfilled.

## 9. Fail-closed fixes (findings 5 and 6)

### 9.1 Reading

- **Each reading line** carries the reader, question, chunk, the request's sha256 (model, system, tool and message), the response id and model, and usage.
- **Resume** reuses a line only if its request digest matches the request it would send now. A repeated (question, chunk) line stops the run.
- **Duplicate ids** fail in every map the scripts build: blinded questions, readings, decisions, seal entries and fixtures.

### 9.2 Adjudication

- Quote provenance is checked (section 6.5), and the disagreement file is derived fresh from the readings.
- Decisions are bound to their split's hash.
- `--check` compares the stored disagreements with a fresh derivation, and exits non-zero on any difference, missing decision or stale decision.

### 9.3 Unblind and report

Before the seal is opened or copied, the report checks all of the following and exits non-zero, writing nothing, on any failure:
1. **Input digests:** the blinded file's recorded digests match the saved records, facts v3 and key v3 on disk. Every reading's request digest re-derives.
2. **Completeness:** every (question, chunk) is read by A, and by B where B's coverage says so. Every split has exactly one bound decision. There are no duplicate ids.
3. **The frozen baseline:**
   - 89 vs 73 of 153 on change of control;
   - 208 vs 190 of 408 overall.
4. **The key v2 baseline:**
   - 104 vs 88 of 150, p = 0.05026245;
   - 263 vs 238 of 405;
   - strict and all-groups citations as in `heldout-fix.md`.
5. **The synthetic gate file:** `eval/realism/router-round/synthetic.json` has the sha256 recorded in this round's code, and `gate.passes` is false. The "not adopted" verdict is read from it, not written in.
6. **The seal:**
   - its sha256 matches the blinded file's record;
   - every sealed slot points to a saved record whose summary sha256 equals the blinded item's;
   - every (question, arm, draw) appears exactly once.

A test drives the whole local path on synthetic records: fixtures, resume, a duplicate line, a stale decision and a broken baseline, each of which must exit non-zero before the seal is read.

## 10. Adoption verdict for key v3

Key v3 is **fit to adopt** only if all six hold:

1. The build checks and the regression tests (section 3.4) pass.
2. Both readers pass their fixtures (section 6.4).
3. The adjudicator passes its fixtures, or the corrector adjudicates and the report says so.
4. Reader agreement on the change-of-control positives reaches:
   - fact-level κ ≥ 0.80;
   - summary-level complete-answer agreement ≥ 85%.
5. The primary's conclusion at α = 0.05 is the same under A alone, B alone, both, either and adjudicated. Its conclusion is the sign of Σd and whether p < 0.05.
6. Both readers read every change-of-control positive.

If 1–3 hold but 4, 5 or 6 fails, key v3 is **exploratory only**: better than key v2 in the named ways, but its content score still depends on the reader. If 1, 2 or 3 fails, key v3 is **not fit**.

## 11. Panel wording

The wording keeps the review's shape: one sentence each on change of control, the whole router, ROFR and assignment, and the adoption decision. Every frozen or key v2 number is replaced by its key v3 number. These rules apply:

- **"Whole-agreement context leads on change of control":** kept if the adjudicated Σd > 0.
  - Add "significant" only if p < 0.05 and condition 5 of section 10 holds.
  - If p < 0.05 under some reader rules and not others, say that the inference depends on reader scoring, and give the p range.
  - If Σd ≤ 0, drop the lead.
- **The pooled result:** reported with its agreement-level p. Its reader-rule range is given whenever it crosses 0.05.
- **"Reranking showed no clear improvement for ROFR or assignment":** kept if each kind's Holm-adjusted p ≥ 0.05.
- **"We kept BM25 because the synthetic retrieval gate failed in every draw":** kept if the gate file checks (section 9.3) pass.
- **The key:** if key v3 is fit to adopt, the numbers are "on the held-out key". If not, they are "on a corrected key still under review".

## 12. Procedure, in this order

1. Commit this file.
2. **Commit key v3 and rubric v3:**
   - `fix3/facts.src`, built and checked;
   - `keyV3`, the operative-coverage measure, the build checks and the regression tests.
3. **Commit the fail-closed code with its tests:**
   - the reservation guard and the shared-ledger reservation;
   - the reader v3 prompt;
   - resume digests and duplicate checks;
   - quote provenance and bound decisions;
   - the fail-closed report.
4. **Commit the reader and adjudicator fixtures** with their expected results.
5. **Raise the worktree-local cap** to 61, uncommitted. Initialize the round ledger. Run the reader fixtures, and commit the results and any amendment.
6. **Blind** with a new seed. Then read, in stage order (section 8), committing readings as they finish.
7. **Run the adjudicator** on its fixtures, then on the disagreement file. Commit the decisions.
8. **Unblind** through the checks in section 9.3. Write `eval/realism/heldout-keyfix/summary.json` and `docs/evaluation/heldout-keyfix.md`. Copy the seal into the repo only after that.

## 13. What this round cannot show

- **It re-grades answers and re-runs nothing.** A key changes what saved answers are credited with, not what the arms did.
- **Every judge is a Claude model:** the readers, the adjudicator and the corrector. So is the answering model. A shared family bias cannot be ruled out. Blinding removes knowledge of the arm, not the family.
- **One corrector wrote the facts and the standard.** The review checked the nine named rows independently. The other rows rest on one reading, and they are not lawyer labels.
- **The standard is stricter than key v2's reading** on triggers and conditions. Complete rates will fall for both arms. Complete-answer rates are not comparable across keys, but the paired difference is.
- **The synthetic gate failed on every draw.** No re-grade can make the router an adopt candidate.
