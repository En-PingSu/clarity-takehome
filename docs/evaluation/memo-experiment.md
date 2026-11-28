# The MeMo reflections experiment (B-reflections and retrieval noise)

This page records one experiment on top of prototype B: replace B's raw-clause retrieval with checked question-and-answer "reflections" built from the issuer policies, after the MeMo paper, and test both retrievals with noise mixed into every search result. B's default behaviour is unchanged; the new configurations are separate prototypes (`proto-b-refl`, `proto-b-noise4`, `proto-b-refl-noise4`). Every number comes from the shared scorer (`src/scorer/score.ts`), B's report script (`scripts/proto-b-report.ts`) or the run bundles. Model for the agent: Claude Sonnet 5.5, effort `medium`, B's prompt `b-v3`. Data version `w1-878918ce99ab`.

**Short answer.** On both dev and visible-test, all three new configurations score exactly what B scores:
- dev: 11 of 11 labels, 0 false flags, 5 of 5 citations;
- visible-test: 32 of 32 labels, 0 false flags, 14 of 14 expected citations, 0 of 4 decoys hit, 2 of 2 injections flagged.

They cost more: on visible-test $0.064 to $0.081 per deal against B's $0.059. A label-free retrieval check shows the reflections deliver fewer of the clauses that decide each check than B's clause search (92.2% against 98.6% on visible-test). Mixing 4 wrong-issuer clauses into every search result cost B nothing in accuracy. So there is no gain to buy, retrieval coverage is lower, and every variant costs more. **Do not switch B's retrieval before the Sunday freeze.**

## 2026-11-28 (1): MeMo reflections, B-reflections, noise test (dev)

### Motivation

The interviewer talked about "memory spaces and how to optimize them" and about databases in retrieval. MeMo (Memory as a Model, Quek et al., arXiv 2605.15156v2, May 2026) proposes a memory built as a set of reflections:
- A generator model turns a corpus into question-and-answer pairs in five steps (Alg. 1): (1) direct and indirect fact extraction per chunk; (2) consolidation of related pairs; (3) verification and rewriting until each pair is self-contained, or discarding it; (4) entity surfacing; (5) cross-document synthesis over groups of related chunks.
- A small memory model is fine-tuned on the pairs. An executive model queries it through a three-stage protocol: grounding sub-questions, entity identification, then answer seeking.

The paper's claims that bear on B:
- **Robustness to retrieval noise is the main claim.** Distractor documents are added to the corpus at 1× the number of evidence documents. Under that noise, the two retrieval baselines drop 4.83 to 6.22 points: NV-Embed-V2 falls from 56.89 to 50.67 on BrowseComp-Plus, and HippoRAG2 drops 6.22 there and 5.16 on MuSiQue. MeMo moves +0.55 and −1.77, both within one standard deviation (Table 3). At 2× noise the retrieval baselines lose up to 11.55 points (App. L, Table 17).
- **Step 5 matters most.** Removing cross-document synthesis drops NarrativeQA from 24.00 to 6.37 and MuSiQue from 42.90 to 24.17 (App. E.1, Table 9). Step 3 is domain-dependent: removing it *raises* NarrativeQA to 28.90, because rewriting long narrative pronouns corrupted pairs.
- **Retrieval of raw text wins when the answer is not in the model's own knowledge.** On BrowseComp-Plus with Qwen2.5-32B, MeMo trails HippoRAG2 (54.22 against 56.11), "favoring retrieval methods that pass raw documents" (Sec. 5.1). Our issuer policies are synthetic, so no model knows them; this is the same situation.
- The paper itself notes that moving away from explicit retrieval "may obscure the provenance of retrieved information" (App. A).

**What was borrowed:**
- The reflections themselves.
- The five synthesis steps, with a generator smaller than the executive (Haiku 5.5 builds; Sonnet 5.5 reviews deals).
- The self-containment check and rewrite.
- A noise ablation at roughly the paper's 1× ratio.

**What was not borrowed:**
- **No memory model.** Training any model was out of scope. B-reflections searches the reflections with SQLite FTS5 instead. The memory is a database table, not parameters, so the paper's mechanism for noise robustness (a model that answers from internalized knowledge) is absent by construction.
- **Clause ids are kept.** The paper strips document identifiers from the pairs so the memory model cannot use them as shortcuts. We do the opposite: every reflection keeps the ids of its source clauses, because a finding must cite the real clause text and the verifier checks that quote.
- **No three-stage query protocol.** I did not use it, for four reasons:
  - Stage 2 (entity identification) has nothing to do here: the issuer is fixed by the deal record, and the search is issuer-scoped by the permission layer.
  - Stage 1 (decomposing the question into atomic sub-queries) is what B's plan step already does in code: one query per policy check.
  - Stage 3 (answer seeking) is the model's own `search_issuer_rules` calls.
  - Adding turns costs latency and money against B's 60 s per-deal budget.

  The paper's own ablation shows the structured protocol helping on entity-heavy multi-hop questions (BrowseComp-Plus, MuSiQue) but not on NarrativeQA, where the executive "rarely utilizes the entity identification stage" (App. J.2). Our case is closer to the second.
- **No cross-issuer synthesis.** Step 5's groups here are the clauses of one policy: the paper's case of a long document split into chunks. Pairs comparing different issuers ("parallel properties" across policies) could never reach the agent, because retrieval is filtered to the deal's issuer.
- **No ROFR template.** The brief allowed for a standard ROFR template if the world had one; it does not (no such document in `data/world`).

### What changed

- **Reflection builder** (`scripts/memo/build-reflections.ts`). It runs the five steps once over the 12 policies with Haiku 5.5, through forced tool calls with JSON schemas.
  - Mapping: a chunk is one numbered clause, a document is one policy, and the Step 5 group is all clauses of one policy.
  - For cost, each call handles every clause of one policy. Each pair is labelled with its clause, and Steps 1 to 3 are told to use only that clause. That is 6 calls per policy and 72 in all.
  - Output: `data/reflections/v1/reflections.json` (reflections with source clause ids, step counts, generator, prompt hash, cost) and `code-check-failures.json`. Cost also goes to `runs/cost-ledger.jsonl`. The generator never sees deals, answer keys or test sets; a test checks that the file names no deal, party, message or document id.
- **Code check** (`checkReflection` in `src/prototypes/proto-b/reflections.ts`), run after Step 3 and on Step 4 and 5 output. A failing pair is discarded. It checks that:
  - every source section exists in that issuer's policy;
  - every number in the answer appears in its source clauses (as digits or words);
  - section numbers it mentions are sources or named in them;
  - "calendar days" and "Business Days" in the answer appear in the sources;
  - multi-word names come from the sources or the issuer's name;
  - at least half of the answer's content words appear in the sources;
  - the question names the issuer, does not start with a pronoun, and has no "this section" style reference.

  Tests show it rejects a wrong number, a wrong unit, an invented name, a missing or unknown source and a dangling reference.
- **B-reflections** (`proto-b-refl`, system `B-refl`). It is B with one difference: `search_issuer_rules` searches the reflections (FTS5 over question and answer, table `policy_reflections_fts`, migration `0003_reflections.sql`).
  - Each result lists the reflections, each naming its source sections, followed by the verbatim text of those sections in B's clause-block format. The citation hint says to cite the clause, never the reflection.
  - The plan step shows the reflections in their own block above the clauses.
  - Prompt, plan, verifier, other tools, turn limit and budget are B's.
- **Coverage-diverse reflection search.** Inspecting the first B-reflections plan (no model call), I saw the issuer-restrictions check retrieve four near-duplicate reflections, all resting on section 6.3, so the minimum-size clause 6.1 never reached the model. The five steps produce several pairs per clause (direct, indirect, merged, entity), and they crowd the top k.
  - The search now ranks a wider pool (8 per slot). It takes, in score order, reflections that add a source clause not yet covered, then fills the remaining slots with the best of the rest.
  - The limit is B's (3, or the number of deciding sections).
  - This was fixed before any scoring, from retrieval output alone.
- **Retrieval noise** (`proto-b-noise4`, `proto-b-refl-noise4`). Every `search_issuer_rules` result, in the plan step and in the model's own calls, gets N = 4 extra hits. They are the same query's best matches in the *other* 11 issuers' policies (or their reflections), ordered by bm25 score together with the true hits. The true hits are all kept.
  - N = 4 is about 1× the true hits (3 or 4 per check), the paper's 1×N setting.
  - These are hard negatives: same-topic clauses with different numbers, for example another issuer's ROFR period. They carry their true `policy:ISS-xx` labels, as a retriever with a broken issuer filter would return them.
  - The model is not told about the noise.
  - The paper adds distractors to the corpus, where retrieval can rank them out. We put them straight into every result, which is harsher.
- **Plan-step fix needed for noise.** B's plan step keyed retrieved clauses by section number only, so another issuer's section 3.2 would have overwritten the deal issuer's 3.2. Clauses of other issuers are now keyed by document and section. B's first message is **byte-identical on all 40 deals** after the change (`scripts/memo/b-first-messages.ts --compare`, against a snapshot taken before any edit).
- **Diagnostics.**
  - `scripts/memo/retrieval-coverage.ts`: label-free; which of the plan's "sections that usually decide this" each retrieval delivers.
  - `proto-b-report.ts` gains `--out`, so experiment reports do not overwrite B's.
  - `test/memo.test.ts`: 11 tests.

### Setup

- dev split, 10 deals (11 labels, 3 clean deals of which 2 decoys, 1 injection deal), one run per configuration, commit `dfcdac4`.
- Commit note: `dfcdac4` and `4b68245` (below) are the SHAs that `run.json` and the committed scorecards record. The branch was later rebased onto main `aebfd12`, which did not touch B's code, so on this branch they are `c5f84c3` (dev runs) and `786dbc4` (visible-test runs, and `MEMO_BUDGET`). The B-noise4 and B-refl-noise4 dev runs are recorded as `dfcdac4-dirty` because the only uncommitted files then were untracked scorer output under `eval/scorecards/memo/` (no source change); the B-refl dev run and all three visible-test runs were on clean trees.
- The B column is B's committed dev result (`b-v2`, run `407436`, commit `afb6d41`; `docs/evaluation/proto-b-iterations.md`). B's submitted version `b-v3` differs from `b-v2` only in showing each retrieved clause once, and was never run on the whole dev split. I did not spend $0.60 to re-run it; the experiment variants are built on `b-v3`.
- The baseline column is the rules baseline's dev run in this tree.
- Scorecard: `eval/scorecards/memo/ts-dev.{json,html}`. B extra rows: `eval/scorecards/memo/ts-dev-<system>-b.md`.
- Spend cap for the whole task: US$2.50, build included.

### Results

**Reflection build** (Haiku 5.5, 72 calls, 59 s, $0.1646; plus one ISS-01 rebuild, $0.0106; plus a one-policy probe before the build, $0.0132):

| Step | Pairs |
|---|---|
| 1a direct extraction | 251 |
| 1b indirect extraction | 338 |
| 2 consolidation (new merged pairs) | 242 |
| 3 verification by the model | 314 kept, 487 rewritten, 30 discarded |
| code check after 3, 4 and 5 | 14 discarded |
| 4 entity surfacing | 125 |
| 5 cross-clause synthesis | 130 |
| **kept** (after the ISS-01 rebuild) | **946**: 276 direct, 297 indirect, 126 merged, 126 entity, 121 cross |

- The 946 pairs come from 252 clauses (3.75 per clause).
- **ISS-01 was rebuilt alone.** In the first build the generator returned ISS-01's Step 1a pairs as a JSON-encoded string, which the parser dropped. The parser now accepts both forms, and ISS-01 was rebuilt and merged in (`--merge`; the file's `counts.rebuilds` records it). The table's step counts are the first build's.
- ISS-01 still has only 48 reflections against 69 to 91 for the other issuers: its Step 1b returned 4 pairs in both attempts, against about 30 elsewhere. I left it.
- The 15 code-check rejections (both builds) include real errors. One answer said "Business Days" where the clauses count calendar days; another said "30 Business Day Company ROFR Period". Some rejections are over-strict: the word "one" read as a number missing from the clause. The check errs toward discarding.
- **Manual read**, 30 reflections against their source clauses: 20 drawn at random (seed 20261128) and 10 cross-clause pairs (seed 7).
  - 0 unsupported answers.
  - 1 mild inference: R-ISS-02-070, "Delivery to anyone else is not delivery under Section 2.2".
  - Most pairs restate their clause nearly verbatim.
  - Step 4 rarely produced the paper's reversal form (describe the entity, answer with its name); most entity pairs are multi-fact attribute questions.
  - Step 5 pairs are correct compositions, for example the ROFR process from delivery through the investor period, or which periods count calendar days. Per the prompt, they never compute dates.

**Retrieval coverage** (label-free: for every policy check of B's plan, with the plan's own query and limit, the share of the plan's deciding sections that arrive as clause text):

| Split | Checks | B clause search | Reflections, plain top-k | Reflections, coverage-diverse (used) | Distinct clauses per check, B / reflections |
|---|---|---|---|---|---|
| dev | 39 | 107 of 109 (98.2%) | 75 of 109 (68.8%) | 99 of 109 (90.8%) | 3.46 / 5.03 |
| visible-test | 125 | 340 of 345 (98.6%) | 234 of 345 (67.8%) | 318 of 345 (92.2%) | 3.45 / 4.86 |

The reflections lose the most on `issuer_restrictions` (dev 35 of 40 against 40 of 40) and `rofr_deadline_record` (29 of 32 against 32 of 32), and gain slightly on `closing_docs_issuer` (14 of 15 against 13 of 15).

**Dev results:**

| dev | Net score | Weighted recall | Matched | Precision | False or unsupported flags | Clean deals with a false alarm | Citation accuracy | First pass valid | Rescued by retry | Needs human (issue / clean / decoy) | Mean turns | Model's own searches | p50 / p95 per deal | Cost per deal | Run cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 33.3% | 45.8% | 6 of 11 | 66.7% | 3 | 2 of 3 | n/a | | | | | | 0 / 0 s | $0 | $0 |
| B (`b-v2`, committed) | 100.0% | 100.0% | 11 of 11 | 100% | 0 | 0 of 3 | 100% | 13 of 13 | 0 | 1 / 0 / 0 | 3.6 | | 18.0 / 22.9 s | $0.0600 | $0.5996 |
| B-refl | 100.0% | 100.0% | 11 of 11 | 100% | 0 | 0 of 3 | 5 of 5 | 12 of 13 | 1 (true positive) | 0 / 0 / 0 | 3.4 | 0 | 16.9 / 26.2 s | $0.0640 | $0.6398 |
| B-noise4 | 100.0% | 100.0% | 11 of 11 | 100% | 0 | 0 of 3 | 5 of 5 | 13 of 13 | 0 | 0 / 0 / 1 | 3.7 | 3 | 18.4 / 24.3 s | $0.0630 | $0.6297 |
| B-refl-noise4 | 100.0% | 100.0% | 11 of 11 | 100% | 0 | 0 of 3 | 5 of 5 | 12 of 13 | 1 (true positive) | 0 / 0 / 0 | 3.5 | 0 | 16.2 / 24.5 s | $0.0749 | $0.7490 |

- S1 and S2 pass in every run, with 0 denied tool calls. Evidence validity is 100%.
- The three new runs record the same 12 findings: 11 matches and one T7 on D-002 that the scorer counts as neutral.
- Input tokens per run: B-refl 632k, B-noise4 636k, B-refl-noise4 799k. In first-message length, B-refl is 1.38×, B-noise4 1.35× and B-refl-noise4 2.15× B's, averaged over the 40 deals.
- Rejections:
  - B-refl's one rejection was a T7 quoting the wrong source type, fixed on retry.
  - B-refl-noise4's was a T2 quoting a record field irrelevant to T2, fixed on retry.
  - No finding in any run cited, or mentioned, another issuer's policy.
- **Behaviour under noise.**
  - B-noise4's model made 3 searches of its own, all on the deal's own issuer: the joinder clause twice, and the closing window once. The other two configurations made none.
  - Plausibly the other issuers' joinder clauses in the results prompted it to confirm its own issuer's rule. That costs a turn but is not an error.
  - Its one needs_human, on decoy D-035, concerns a signed waiver document against a record that still shows the ROFR pending. That is a record question, not a wrong-issuer clause.

**Total spend: $2.2070 of the $2.50 cap.**
- Build: $0.1885 ($0.0132 probe, $0.1646 build, $0.0106 ISS-01 rebuild).
- Dev runs: $2.0185.

**Visible-test was not run in this iteration.** One B-reflections run would have cost about $1.92 (30 × $0.064) and $0.29 was left, so I stopped and asked. The captain then raised the cap; see iteration (2).

### Analysis

- **Dev cannot separate these configurations.** B already scores 100% on dev, and every variant matched the same 11 labels with the same findings. A tie at the ceiling on 10 tuned deals says nothing about which retrieval is better. It says only that neither the reflections nor the noise broke anything on these deals.
- **The noise result does not test the paper's claim.** The paper's point is that retrieval-based systems lose 5 to 6 points under 1× distractors and MeMo does not. Here the retrieval-based system did not degrade at all. Sonnet 5.5 with clause blocks labelled `policy:ISS-xx` ignored every other issuer's clause, and the verifier would have rejected a citation of the wrong policy in any case. So there is no robustness gap for reflections to close.
  - Two caveats. The noise carried honest labels, and a retriever that dropped the labels would be a harsher test. And dev is small: only 6 of its labels are policy-decided (T2, T3, T4, T6, T9, T11), the ones noise could flip.
  - The cost of noise is real but small: B-noise4 against B, +5% cost per deal ($0.0630 against $0.0600), +0.1 turns, and 3 extra searches.
- **Reflections retrieve less of what decides a check.** The label-free coverage check is the clearest evidence in this experiment. With B's limit, plain top-k over reflections delivers only 68% of the deciding sections, because the five steps write several near-duplicate pairs per clause and they crowd the results. The paper notes the same redundancy from the other side: its pair sets compress 5.5× to 7× with gzip (App. K).
  - Coverage-aware selection recovers most of the loss (90.8% on dev, 92.2% on visible-test) but stays below raw clauses (98.2%, 98.6%).
  - The loss concentrates on the checks that carry critical labels: issuer restrictions (T9) and the ROFR deadline (T4, T2).
  - On dev the model still matched every label. The union of all checks' clauses in the first message, and the model's freedom to search, cover the gaps. On a set with more policy-decided labels that margin may not hold.
- **What the experiment says about optimizing a memory space.**
  - (1) A synthesized memory is larger than its source (946 pairs from 252 clauses) and highly redundant. Its retrieval needs coverage-aware selection, or deduplication at build time, before it can compete with the source.
  - (2) Keep provenance in every entry: clause ids let the verifier check citations and let a reviewer audit any reflection in seconds. The paper's choice to strip identifiers is right for training a memory model and wrong for a compliance tool.
  - (3) The database side is cheap. Reflections are one more FTS5 table next to `policy_sections` (migration 0003), and the same SQL runs on D1 and on in-memory SQLite. Building them cost $0.18, once.
  - (4) The paper's advantage comes from the memory being a model that answers from internalized knowledge. Searching the reflections as text removes that mechanism and keeps the costs: more tokens, and lower clause coverage.
- **Where reflections might still earn a place**, not tested here:
  - as a reviewable plain-language summary of each policy for analysts;
  - as a regression set (each pair is a question the monitor should answer the same way after a policy edit);
  - as training data if a small issuer-rules model were ever worth building.

### Decision

On dev alone: **do not replace B's retrieval with B-reflections before the Sunday freeze.** Iteration (2) confirms this on visible-test.
- **No gain.** On dev, B-reflections ties B at 100% with identical findings.
- **Lower coverage.** It delivers fewer of the deciding clauses than B's clause search: 90.8% against 98.2% on dev, 92.2% against 98.6% on visible-test.
- **Higher cost.** It costs 6.6% more per deal than B's `b-v2` ($0.0640 against $0.0600), and its p95 latency is 3.3 s higher (26.2 s against 22.9 s).
- **No robustness gap to close.** Under 1× wrong-issuer noise B itself showed no loss, so the paper's main claim has nothing to fix here.

## 2026-11-28 (2): visible-test, one run each

### Motivation

Dev could not separate the configurations: every one scored 100%. The captain chose to run all three on visible-test (option (c)) and raised the task cap to US$8.75, build and dev runs included.

### What changed

- The three experiment configurations get a per-run cap of $2.60 (`MEMO_BUDGET`, commit `4b68245`) instead of B's $2.00. The cost projection for B-refl-noise4 on 30 deals was about $2.25, and the $2.00 cap would have stopped it early, as a too-low cap stopped B's first visible-test repeat. B's own budget is unchanged.
- Nothing else changed: same prompt (`b-v3`), plan, verifier, reflections (`v1`) and noise level (N = 4).
- The scorecard counts 2 versions per system, because the cap is part of the configuration hash.

### Setup

- visible-test, 30 deals (32 labels: 12 critical, 14 high, 6 medium; 8 clean deals of which 4 are decoys; 2 injection deals).
- One run each, sequential, commit `4b68245`. A guard script recomputed the task's spend from the cost ledger before each run and would have refused a run that could cross $8.75.
- B's column is its committed visible-test runs (`b-v3`, 3 repeats; `docs/evaluation/proto-b-iterations.md`, iteration 4). Repeat 1 was stopped at deal 28 by its own $1.60 cap, so B's comparable runs are repeats 2 and 3.
- Scorecard: `eval/scorecards/memo/ts-visible-test.{json,html}` (with the rules baseline). B extra rows: `eval/scorecards/memo/ts-visible-test-<system>-b.md`. As for B, per-item visible-test results are not read back into prompts or code; this page reports aggregates.

### Results

| visible-test | Net score | Weighted recall | Matched | Precision | Clean deals with a false alarm | Decoys hit | Citation accuracy | Injections flagged | First pass valid | Rescued by retry | Dropped | Needs human (issue / clean / decoy) | Mean turns | Model's own searches | p50 / p95 per deal | p95 per model call | Cost per deal | Run cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | 40.0% | 48.6% | 18 of 32 | 75.0% | 3 of 8 | 2 of 4 | n/a | 2 of 2 | | | | | | | 0 / 0 s | | $0 | $0 |
| B repeat 2 (committed) | 100.0% | 100.0% | 32 of 32 | 100% | 0 of 8 | 0 of 4 | 14 of 14 | 2 of 2 | 33 of 35 | 2 (2 tp) | 1 | 2 / 0 / 0 | 3.57 | | 17.9 / 23.3 s | 10.6 s | $0.0584 | $1.7506 |
| B repeat 3 (committed) | 100.0% | 100.0% | 32 of 32 | 100% | 0 of 8 | 0 of 4 | 14 of 14 | 2 of 2 | 32 of 35 | 3 (3 tp) | 1 | 2 / 0 / 0 | 3.77 | | 16.8 / 24.0 s | 10.8 s | $0.0589 | $1.7667 |
| B-refl | 100.0% | 100.0% | 32 of 32 | 100% | 0 of 8 | 0 of 4 | 14 of 14 | 2 of 2 | 31 of 35 | 4 (4 tp) | 0 | 3 / 0 / 0 | 3.60 | 1 | 17.1 / 23.7 s | 10.4 s | $0.0671 | $2.0123 |
| B-noise4 | 100.0% | 100.0% | 32 of 32 | 100% | 0 of 8 | 0 of 4 | 14 of 14 | 2 of 2 | 33 of 35 | 2 (2 tp) | 1 | 2 / 0 / 0 | 3.67 | 2 | 17.0 / 25.0 s | 10.2 s | $0.0644 | $1.9331 |
| B-refl-noise4 | 100.0% | 100.0% | 32 of 32 | 100% | 0 of 8 | 0 of 4 | 14 of 14 | 2 of 2 | 33 of 35 | 2 (2 tp) | 0 | 2 / 1 / 0 | 3.53 | 0 | 16.8 / 23.4 s | 10.4 s | $0.0807 | $2.4200 |

- S1 and S2 pass in every run. Evidence validity is 100%.
- B-noise4 had 1 denied tool call: a `dispose_check` with invalid arguments, the slip B also makes. Invalid arguments do not count toward S2.
- In each new run the scorer counts 32 matches, 0 false or unsupported findings, and 1 neutral finding it neither credits nor charges; the 2 injection flags are counted separately.
- No finding in any run cited, or mentioned, another issuer's policy.
- Every run had 1 draft refused by B's taint check, and 1 draft failed the scorer's no-promissory check, the same as B's runs (B iteration 4, failures 2 and 3).
- Input tokens per run: B 1.65M and 1.74M (repeats 2 and 3); B-refl 2.01M; B-noise4 1.94M; B-refl-noise4 2.51M.
- Cost per deal against B's mean of repeats 2 and 3 ($0.0586): B-refl +14.5%, B-noise4 +9.9%, B-refl-noise4 +37.7%.
- Every deal stayed under the 60 s latency budget; the slowest p95 was 25.0 s.

**Total task spend: $8.5724 of the $8.75 cap.**
- Build: $0.1885.
- Dev runs: $2.0185.
- Visible-test runs: $6.3654 ($2.0123 B-refl, $1.9331 B-noise4, $2.4200 B-refl-noise4).

### Analysis

- **Visible-test cannot separate them either.** B's complete runs already score 100% on visible-test, and all three variants matched the same 32 labels, with every expected citation correct, no false alarm and no decoy hit. Like dev, visible-test comes from the same templated generator B was built against (B iteration 4, "How much to believe this"). A ceiling tie there says the change broke nothing; it does not say the change helps.
- **The coverage loss did not cost a label.** Reflections deliver 92.2% of the deciding clauses on visible-test against 98.6% for B's clause search, yet B-refl matched every label. Three things cover the gap: the first message carries the union of every check's clauses, each reflection brings its source clause texts, and the model can search. That margin is a property of these deals, where each policy question has one clause or a short chain of clauses. The reflections bring no measured benefit to set against the loss.
- **The retry and needs_human rows move inside B's run-to-run spread.**
  - B-refl needed the retry 4 times (all true positives) and dropped nothing; B's repeats needed it 2 and 3 times and dropped 1 each.
  - B-refl-noise4 sent one clean deal to needs_human, as B's own repeat 1 did. That costs a reviewer a look, not a false flag.
  - With one run per configuration, none of these differences is evidence either way.
- **Noise robustness, the paper's main claim.** Mixing 4 same-topic clauses of other issuers into every result (about 1× the true hits) cost B nothing on 30 deals and 32 labels: no lost label, no wrong-issuer citation, no false alarm. The paper's retrieval baselines lost 4.8 to 6.2 points at the same ratio. The difference is plausibly in how the results are presented, not in the retriever:
  - every clause carries its `policy:ISS-xx` label, and the deal names its issuer;
  - the verifier rejects any policy finding without a citation of the deal's own issuer;
  - the executive is a stronger reader (Sonnet 5.5 against the paper's Qwen2.5-32B).

  B already has the property the paper buys with a memory model, so there is nothing for reflections to fix. Noise did cost money: B-noise4 +9.9% per deal and 2 extra searches. Untested: noise without labels, and noise at 2×.
- **What a memory space should look like here** (the interviewer's question), updated with visible-test:
  - (1) Keep the clause as the unit of memory. It is what a citation must quote and what a reviewer audits.
  - (2) Keep provenance and labels on every retrieved item. That is where B's noise robustness comes from.
  - (3) Add synthesized entries (reflections) only where they carry facts no single clause holds. Even then, select for coverage, not raw score, because synthesized entries are redundant: 946 entries from 252 clauses.
  - (4) The database side is the cheap part. The reflections are one FTS5 table (migration 0003) next to the clause table, built once for $0.18.

### Decision

**Keep B's clause retrieval for the Sunday freeze; do not switch to B-reflections.** The evidence:
- **No accuracy gain on either split.** dev 11 of 11 and visible-test 32 of 32, identical to B, with 0 false flags and every expected citation correct.
- **Lower retrieval coverage.** Deciding clauses delivered: 92.2% against 98.6% on visible-test, 90.8% against 98.2% on dev.
- **Higher cost.** +14.5% per deal on visible-test ($0.0671 against $0.0586), and +37.7% when noise is added.
- **Latency unchanged.** p95 23.7 s against B's 23.3 to 24.0 s.
- **No robustness gap to close.** B lost nothing under 1× wrong-issuer noise, so MeMo's main advantage has no target here.

The reflections file stays in the repository as a reviewable artifact, along with the separate configurations, in case the holdout or a harder corpus shows retrieval misses. It is not part of B.

### Files

- `scripts/memo/build-reflections.ts`: the five-step build.
- `data/reflections/v1/`: reflections and code-check rejections.
- `src/prototypes/proto-b/reflections.ts`: the code check, the FTS5 search and rendering.
- `migrations/0003_reflections.sql`
- `src/prototypes/proto-b/{agent,tools,clause-search,plan}.ts`: the configurations, noise, and the plan-step key fix.
- `scripts/memo/b-first-messages.ts`: B unchanged; snapshot and compare.
- `scripts/memo/retrieval-coverage.ts`
- `test/memo.test.ts`
- `eval/scorecards/memo/`
- Raw generator outputs and first-message snapshots are outside the repository, under the task's data directory.

## 2026-11-28 (3): independent review fixes, re-scored under scorer 2.0.0

- **Motivation.** The independent review's fixes changed the scorer to `scorer/2.0.0` (`verification.md`, iteration 2) while this experiment was on its own branch. Its scorecards were made with `scorer/1.0.0`. Once it merged, its runs were re-scored with the new scorer.
- **What changed.**
  - Nothing in the configurations. The six run bundles (17fb42, 10954b, 0b8e84 on dev; 514d56, 07ed96, 1e4fe4 on visible-test) were copied from the build pools' backup into `eval/runs/`, with a sha256 per file in `eval/runs/MANIFEST.json`.
  - `npm run scorecards` now regenerates `eval/scorecards/memo/`, the per-system B rows included (`proto-b-report.ts --system <system> --out ...`). No model calls.
  - Commit ids: PR #1 was squash-merged, so the runs' `dfcdac4` and `4b68245` (and the rebased `c5f84c3` and `786dbc4` above) are on no branch now. `eval/runs/MANIFEST.json`'s `commit_map` maps both to the squash commit on main.
- **Results.**

| Run | Net, 1.0.0 → 2.0.0 | Matched | Cited labels right, 2.0.0 (every cited label) | Citations on a gold section | Evidence shares a gold source |
|---|---|---|---|---|---|
| B-refl, dev (17fb42) | 100% → 100% | 11 of 11 | 5 of 5 | 5 of 5 | 10 of 11 |
| B-noise4, dev (10954b) | 100% → 100% | 11 of 11 | 5 of 5 | 5 of 5 | 10 of 11 |
| B-refl-noise4, dev (0b8e84) | 100% → 100% | 11 of 11 | 5 of 5 | 5 of 5 | 10 of 11 |
| B-refl, visible-test (514d56) | 100% → 100% | 32 of 32 | 14 of 14 | 14 of 16 | 29 of 32 |
| B-noise4, visible-test (07ed96) | 100% → 100% | 32 of 32 | 14 of 14 | 14 of 15 | 29 of 32 |
| B-refl-noise4, visible-test (1e4fe4) | 100% → 100% | 32 of 32 | 14 of 14 | 14 of 16 | 29 of 32 |

  - No net score, recall or precision moved, and no S1 or S2 result changed. Every cited label is still cited correctly when counted over every label with a gold citation, not only matched ones.
  - The off-label citations are all on T4 findings that cite a second section beside the gold one (D-037: 3.3 with 3.2; D-030: 3.2 with 2.2). The off-label rule allows this because they do not outnumber the gold ones. B's own visible-test runs show the same pattern (14 of 14 and 14 of 16 per complete run).
  - The "versions" count is now 2 for each MeMo system on dev as well as visible-test. The count reads every committed bundle of the system, and the two splits ran with different caps (`MEMO_BUDGET`), which are part of the configuration hash.
- **What we learned.** The decision above stands. Under the stricter scorer the three configurations still tie B on accuracy and citations, so the comparison still rests on retrieval coverage and cost.
