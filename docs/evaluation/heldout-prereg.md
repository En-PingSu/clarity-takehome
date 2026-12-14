# Held-out real-agreement set: labelling protocol (pre-registration)

Committed before any labelling call. It fixes how the held-out set is selected, asked, labelled, checked and settled, so that no rule can be bent after a label is seen. The set is the "M3" set the miss analysis and the question audit recommended: unused CUAD contracts, the reworded question templates, tiered labels from two blind readers, duplicate clauses labelled, a split by template family, and "none" tested on every question kind.

**The set stays unseen.** No agent, no prototype and no retriever (B's ClauseSearch, BM25, FTS5, a reranker or a whole-policy arm) is run on it, and no retrieval statistic is computed on it, until the router round's pre-registration is committed. The only model calls are the readers, the adjudicator and the term merger below.

## 1. Sources and licence

- **CUAD v1** (The Atticus Project, CC BY 4.0, https://zenodo.org/records/4595826, doi:10.5281/zenodo.4595826; Hendrycks et al., NeurIPS 2021). Commercial contracts filed on SEC EDGAR, with lawyers' labels. The labels are used only to stratify the draw and as a reference reading; the readers never see them.
- **New EDGAR exhibits: none.** SEC's archive refuses automated clients that do not send contact details (HTTP 403 "Undeclared Automated Tool", checked again for this build), and no personal details are sent. The committed set's EDGAR exhibits were downloaded by hand for the same reason. Adding EDGAR shareholder agreements is left to the author (see the build report).

## 2. Selection (`scripts/realism/heldout/select.ts`, seed `heldout-v1`)

1. Pool: the 510 CUAD contracts minus the 18 that the 63 committed questions use.
2. Template families over all CUAD contracts and the 13 committed EDGAR exhibits: two documents are one family when the same company filed them or their distinctive text overlaps (8-word shingles that occur in at most 8 documents; containment of at least 0.2), closed transitively. A contract whose family holds a committed agreement is excluded.
3. Contracts over 100,000 characters or under 3,000 are excluded. Length sets the price of labelling and of the router round's whole-policy arm.
4. Strata, from CUAD's labels only: `coc` (a Change Of Control span), `rofr` (a Rofr/Rofo/Rofn span and no Change Of Control span), `asg_only` (an Anti-Assignment span only: hard negatives for the other two kinds), `bare` (none of the three: tests "none" on assignment). Targets 46, 16, 10 and 6. Each stratum is shuffled with the seed and drawn in order, at most one contract per family.
5. Split by family (one contract per family is drawn, so by agreement here): `smoke` (6 agreements, 3/1/1/1 by stratum) for the next round's harness check, never measured; then halves `A` and `B`, dealt alternately within each stratum, for any later tune-and-test use. Every question of an agreement stays in its agreement's split.

Result (`eval/realism/heldout/selection.json`): 389 eligible, 103 excluded (71 over the length cap, 23 under it, 5 same template family, 4 same filer), 78 drawn: 46 `coc`, 16 `rofr`, 10 `asg_only`, 6 `bare`; splits 6 / 36 / 36.

## 3. Questions (`scripts/realism/heldout/lib.ts`)

Every agreement is asked all three questions, in the question audit's reworded wording (`data/clarity-question-audit/report.md`, section 7), verbatim: 234 questions.

- **ROFR:** "Does any party have a right of first refusal, first offer or first negotiation — a right to be offered, or to match, an interest that another party proposes to sell, transfer or issue — and within what period after notice must it exercise it? Give each holder's period if there are several. Options that a party may exercise at its own election (puts, calls, purchase options on termination) are not included."
- **Assignment:** "Can each party assign or transfer this agreement, or its interest in it, without the other party's consent? Answer for each party."
- **Change of control:** "If a party itself undergoes a change of control — a merger, a sale of all or substantially all of its assets, or a transfer of control of its own shares — what does the agreement require or allow: the other party's consent or notice, a right to terminate, a purchase right, or treatment as a transfer? (Shares a party holds in another company are not covered.)"

The retrieval query per kind is the committed set's (`build-real-rules.ts`), unchanged: it belongs to the systems under test. There is no co-sale question (co-sale is an EDGAR shareholder-agreement right).

Agreements are cut by the committed segmenter (`segment.ts`), so section ids are the ones B's index would hold. 15 of the 78 agreements have too few numbered headings and fall back to paragraph groups (`para-<n>`).

## 4. The two readers (`scripts/realism/heldout/label.ts`)

- **Reader A:** `claude-sonnet-5-5`. **Reader B:** `claude-opus-5-5`. Both use adaptive thinking at effort `medium`, `max_tokens` 12,000, and a JSON-schema answer.
- **One call per agreement and reader.** The system prompt is `LABEL_SYSTEM`. The user message is the agreement's indexed sections (`[id] heading` then text, every section) followed by its three questions. Prompt and schema sha256 (`PROMPT_SHA256`): `14a8f1ae7b4aa2d5c7173a0d403d66ae35ba9e93f8ea37e4e28a1c399680732e`. Adjudicator and merger prompts and schemas (`STEPS_SHA256`, `model-steps.ts`): `5a844d24f840de84858c72638eeecbe08d653f1ec9961a2b238e59d73cac3615`.
- **Reading guidance in the prompt.** The questions are the audit's wording, verbatim. The prompt adds how to read three points that CUAD's commercial contracts raise, the same for both readers:
  - under ROFR, the "interest" may be shares, assets or a business, or rights such as a licence, distribution rights or rights to new products that the other party proposes to grant to someone else;
  - under change of control, a clause that expressly addresses assigning the agreement on a merger, a sale of the business or a change of control counts (the audit: the reworded template "makes C07, C08 and C11's transfer clauses part of the answer by design"); a general assignment clause that mentions none of these does not;
  - under assignment, a clause that allows assignment is an answer as much as one that forbids it.
- **Per question, each reader gives:**
  - a verdict: yes, none or ambiguous;
  - tiered sections: required (the operative clause, every operative part and every copy), acceptable, scope (only under a broader reading) and not answering (likely false matches, with reasons);
  - terms: kind, statement, section, a verbatim quote, and for a period its length, unit and start;
  - an ambiguity note and a reading note.
- **How independence is kept:**
  - Two different models.
  - Separate API calls with no shared context.
  - The same instructions and the same input. The input is the agreement's text and the questions only: no CUAD span or category, no committed label, no other reader's output and no agent answer.
  - Neither reader's output is shown to the other.
  - The builder reads the outputs only to run the checks below, and changes no label by hand.
  - **Limits.** The two models come from one model family; the committed settled key used readers from two families. No reader is a lawyer.
- **Refusals, truncation and invalid JSON.** Such a result is rerun once, directly, with the same parameters. If it fails again, that agreement's questions are marked unlabelled and left out of the set; this is reported.

## 5. Checks (`settle-lib.ts`, `checkReading`), in code

- Unknown section ids are dropped and listed.
- A section named in several tiers keeps the first of required, acceptable, scope and not answering.
- A term's quote must be verbatim in its section (the shared normalisation, at least 20 characters), and its section must be in the reader's required or acceptable tier.
- A period's length must appear in its quote or its section.
- A "yes" verdict needs a required section; a "none" verdict must have none.

Failures are recorded per reading and kept in the readings file. A term that fails its quote check cannot be graded (section 8).

## 6. Duplicate clauses (`duplicateGroups`, `expandDuplicates`)

- **Groups.** Within one agreement, sections of at least 200 characters whose 5-word shingles have a Jaccard similarity of 0.8 or more form a duplicate group. The section number at the start is ignored.
- **Expansion.** Before settlement, each reader's required tier gains every copy of a section it requires, and its acceptable tier every copy of a section it accepts. A copy the reader placed in a tier itself stays where the reader put it.

## 7. Settlement (`mechanical`, `applyAdjudication`)

- **R1.** Both readers answer none: the question is a "none" question. A correct answer says none and cites nothing.
- **R2.** Both readers answer yes:
  - required = the sections both require;
  - if they share none, the parts of every clause both require (clause level: `14.7` and `14.7/p2` are one clause);
  - accepted = every section either reader requires or accepts;
  - a section only in one reader's scope tier is not accepted.
- **R3, adjudication.** Everything else goes to the adjudicator: different verdicts, an "ambiguous", or two "yes" readings with no clause in common.
  - **The adjudicator** is `claude-fable-5-2`, a third model that is neither reader's, at effort `medium` (`model-steps.ts`, `ADJUDICATE_SYSTEM`).
  - **What it sees:** the question; both readings, as "Reader 1" and "Reader 2" in a seeded order (`aFirst`); every section heading; and the full text of every section either reader named.
  - **What it decides:**
    - **positive**, with required sections chosen only from those a reader named. Accepted = its required plus every section either reader requires or accepts.
    - **none**.
    - **disputed**: the answer turns on how the question is read. A disputed question is reported apart and never graded, the settled key's "scope-disputed".
  - A positive with no section a reader named becomes disputed.
  - Rows settled this way carry `settled_by: "adjudicator"`, so a later round can report its results with and without them.
- **No hand settlement.** The author's settlement of the committed key had no mechanical equivalent; here every row is settled by R1 to R3, and the builder decides none.
- **Output shape.** The rows have the settled key's shape (`grade`, `required`, `accepted`, `yes_reading`), so `settled-key-lib.ts`'s `grade` and `settledLabel` score a citation record against them unchanged. That means strict and clause-level counting, and a "none" question correct when the answer says none and cites nothing.

## 8. The terms rubric (`mergeParams`, `gradeTerm`)

- **Merging.** For every settled positive, the term merger (`claude-sonnet-5-5`, effort `medium`, `MERGE_SYSTEM`) links the two readers' terms that state the same fact and writes one rubric term per fact. A period term gets its length, unit and "from" keyword groups; every other term gets keyword groups in the committed rubric's format (`rubric-lib.ts`, `carries`).
- **Grading rule, in code.** A term is graded only when all of these hold; anything else is optional, with the reason:
  - both readers state it;
  - one of its sections lies in a required clause of the settled row;
  - each reader's linked terms include one with a verbatim quote;
  - a period: both readers give the same length and unit; what starts it is graded only when both readers' wording carries its "from" groups;
  - any other kind: both readers' wording carries its keyword groups.

  This is the committed rubric's rule ("graded: both readers name it, and one of its sections is in a required clause"), with the keyword check made mechanical.
- **Who can be graded.** The rows have the committed rubric's shape (`RubricRow`, `Term`), so `rubric-lib.ts` grades prose and structured answers unchanged. Disputed and "none" questions have no terms.
- **Terms complete:** a question whose answer states every graded term. This is the router round's planned primary measure.

## 9. Agreement measures (reported, not used to settle)

- **Per kind and overall:**
  - verdict agreement and Cohen's kappa;
  - "readers agree" in the committed sense: the same verdict, and each reader's required sections acceptable to the other;
  - Jaccard of the required sets on rows both answer yes;
  - the share of rows settled by R1, R2 and R3, and R3's outcomes.
- **Terms:** the share of each reader's terms the merger links to the other reader's, and graded against optional terms.
- **Against CUAD's reference reading:** labelled or not labelled, against each reader's yes or none. This is reported only as a reference, because CUAD's categories differ from the reworded questions.

## 10. Order, pilot and spend

- **Cap: US$20 for every model call of this build.** The guard is `spend-guard.ts`:
  - every call or batch reserves its worst case before it is sent: the estimated input, the whole `max_tokens` output, at list price or the batch API's half price;
  - it settles at the cost from the returned usage;
  - it refuses any reservation that would take the settled spend plus open reservations past the cap.
  - Paid calls are never retried automatically (the client's `maxRetries` is 0), so a call that may have been billed is never sent twice. A failed direct call stays reserved at its worst case, unless the API refused it before inference.
  - The shared D1 spend ledger is not used: it needs a local listener, and this sandbox refuses local port binding. Settled costs also go to the realism task ledger.
- **Price before running.** `label.ts --price` gives each reader's worst case, from the request sizes: reader A US$6.02 and reader B US$12.04 by batch, US$18.06 together (the whole 12,000-token output allowance on every call; real use is lower).
- **Order of runs:**
  1. **Pilot.** Both readers, directly, on two smoke agreements (HO-C03, a `coc` contract, and HO-C51, a `rofr` one), to check the format and the real token use.
     - If the prompt or schema must change after the pilot, the change and its reason are committed as an amendment to this file before any other labelling call. The pilot's readings are then discarded and those agreements relabelled.
     - If nothing changes, the pilot's readings stand.
  2. Reader A on the remaining agreements, by batch.
  3. Reader B on the remaining agreements, by batch.
  4. The checks, duplicates and R1 and R2, in code.
  5. Adjudication (R3), by batch if the remaining cap covers its worst case. Otherwise it runs with `claude-opus-5-5` and the readings anonymised; that substitution would be recorded.
  6. Term merging, by batch.
  7. Freeze.
- **Freeze.** Every frozen file's sha256 goes in `eval/realism/heldout/FROZEN.sha256`:
  - the corpus and questions outside the repo;
  - the selection, questions, agreements, readings, settled key, rubric and split in the repo.

  `build.ts --check` and `settle.ts --check` re-derive what they can.

## Amendment 1: address repair (2026-12-14, after the readings, before any adjudication or term merge)

**What was seen.** Both readers' batches finished: 156 readings, all complete, none refused or truncated. The checks of section 5 then found that reader A (Sonnet) often cites the clause number printed in the agreement ("18.2", "Article XX") where the index holds that clause inside another section (the segmenter cut HO-C12's 14.2 to 14.5 into index section 14.1). Reader A had 219 check problems and 85 quotes not found in their cited sections; reader B had 19 and 1. Dropping those ids, as section 5 says, would send 13 rows where both readers answer "yes" on the same clause to the adjudicator, only because one reader named the clause by its printed number.

The prompt told both readers to copy index ids. This is the same address error B itself makes on real agreements (`src/prototypes/proto-b/addresses.ts`, `realism.md` iterations 2 and 4).

**The rule added (`settle-lib.ts`, `repairAddresses`).** It is applied to both readers before the checks, and reads only the policy text:
- **Tiers and terms.** An id not in the index is mapped by the repo's own address rule, `addressMap`, the map B's verifier hints use:
  - if the id is the agreement's own clause number, printed as a heading in exactly one index section outside the preamble and its table of contents, it becomes that section;
  - `X/pN`, where the index has `X` but not `X/pN`, becomes `X`.
- **Terms only.** A term whose quote is not verbatim in its (mapped) section, but is verbatim in exactly one index section, moves to that section.
- **Anything else** is left as it was, and the checks drop it as before.
- **Recording.** Each repair is recorded in the reading (`repaired`).

**Effect, measured before any adjudication.**
- Reader A's check problems fall from 219 to 38, and its failed quotes from 85 to 5. Reader B's fall from 19 to 5, and from 1 to 0.
- The rows R1 and R2 cannot settle fall from 22 to 9; all 9 are different verdicts or an "ambiguous".
- `agreement.json` keeps the counts without the repair (`without_address_repair`).

Nothing else changes: the prompts, readings, settlement rules, adjudicator and merger are as registered.
