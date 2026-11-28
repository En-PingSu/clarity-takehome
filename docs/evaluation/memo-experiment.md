# The MeMo reflections experiment (B-reflections and retrieval noise)

This page records one experiment on top of prototype B: replace B's raw-clause retrieval with checked question-and-answer "reflections" built from the issuer policies, after the MeMo paper, and test both retrievals with noise mixed into every search result. B's default behaviour is unchanged; the new configurations are separate prototypes (`proto-b-refl`, `proto-b-noise4`, `proto-b-refl-noise4`). Every number comes from the shared scorer (`src/scorer/score.ts`), B's report script (`scripts/proto-b-report.ts`) or the run bundles. Model for the agent: Claude Sonnet 5.5, effort `medium`, B's prompt `b-v3`. Data version `w1-878918ce99ab`.

**Short answer.** On dev all three new configurations score what B scores: 11 of 11 labels, 0 false flags, 5 of 5 citations correct. They cost $0.063 to $0.075 per deal against B's $0.060. A label-free retrieval check shows the reflections deliver fewer of the clauses that decide each check than B's clause search (90.8% against 98.2% on dev). The budget did not cover a visible-test run (about $1.92 for one B-reflections run). So there is no evidence that B-reflections is better, some evidence that it retrieves less of what matters, and it costs more. **Do not switch B's retrieval before the Sunday freeze.**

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

**Not run: visible-test.** One B-reflections run on the 30 visible-test deals would cost about $1.92 (30 × $0.064). The noise runs would cost about $1.89 (B-noise4) and $2.25 (B-refl-noise4). $0.29 was left, so I stopped here, as the brief requires.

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

**Do not replace B's retrieval with B-reflections before the Sunday freeze.**
- **No gain.** On dev, B-reflections ties B at 100% with identical findings. The visible-test run that could show a difference did not fit the budget.
- **Lower coverage.** It delivers fewer of the deciding clauses than B's clause search: 90.8% against 98.2% on dev, 92.2% against 98.6% on visible-test.
- **Higher cost.** It costs 6.6% more per deal than B's `b-v2` ($0.0640 against $0.0600), and its p95 latency is 3.3 s higher (26.2 s against 22.9 s).
- **No robustness gap to close.** Under 1× wrong-issuer noise B itself showed no loss, so the paper's main claim has nothing to fix here.

If more budget is approved, the next run worth buying is one B-reflections run on visible-test (about $1.92). It is the only result that could change this decision; the dev noise results give no reason to expect it would.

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
