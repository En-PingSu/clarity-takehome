# Retrieval round: whole policy, rerankers and embeddings, against B's BM25

Run on 2026-12-11 (UTC) from main `9613d22`, after the pre-registration (`retrieval-round-prereg.md`) was committed. Round spend: **$7.126 of the $10 cap** (`eval/realism/retrieval-round/ledger.jsonl`, 3,661 model calls). B, the live demo and every scorecard are unchanged. An independent review of the round's records followed. Its corrections are written into this page, and section 7 lists them.

## 1. Answer

**No arm beat B's clause search, so B stays as it is.** The fresh control was B's BM25 top 3 in the citation step. It found and cited 52 of the 58 positive real-agreement questions. The whole policy in context scored 49 and the Haiku listwise reranker 51. The two post-hoc arms, Self-Route and a pointwise Haiku reranker, scored 52 each. No arm won a question on the held-out test half. Under the pre-registered adopt rule, both pre-registered arms are **dropped**.

For the panel, the measured answer to "why not just put the whole policy in the prompt?":

> In this 58-question citation test, the whole-agreement prompt included every indexed label and met our strict citation rule on 49 questions versus 52 for BM25. It produced 37 off-label citations versus 15 and cost 3.3 times as much, so we kept BM25.

What the whole-policy arm (A1) shows, and what it does not:
- A1 is not "C0 with a perfect retriever". It puts the whole agreement in document order ahead of the question, in one cached block, with no search tool and no none check. C0 puts the question first, shows three ranked sections, and can search again. A1 changes several parts of the reading task at once. So A1's 49 is not a ceiling on what better retrieval could reach, and this round cannot say whether the misses are retrieval or reading. A matched arm that shows only the labelled sections, at C0's size, would be needed for that.
- Both mechanisms are present in C0's misses. C0's first message missed the label on eight questions, and C0 later strict-cited four of them. Four of its six final misses had no label in the first message. On two of those, `REAL-C07-change_of_control` and `REAL-C11-change_of_control`, C0 neither searched again nor ran the none check. BM25's top 20 did not hold the label at all for C03 and C11 change of control. Other misses are reading, scope or label questions with the evidence in view (`miss-analysis.md`).
- A1's three paired losses to C0 have two causes. On `REAL-C06-change_of_control` and `REAL-C08-change_of_control`, A1 cited the label but its off-label citations outnumbered it. On `REAL-C06-rofr`, A1 returned a **malformed answer that the harness accepted** (section 5.1). The record cannot show a deliberate "no such clause" there. Across all questions, four A1 rows lost strict credit despite a faithful labelled citation (C05, C06, C07 and C08 change of control); C0 lost one that way (C05). 49 stays the score of the archived run. Crediting the C06 ROFR question would still leave A1 below C0.

| | Found and cited (of 58) | Test half (of 28) | Correct "none" (of 5) | False citations | Off-label | Precision | Cost / question | p50 / p95 |
|---|---|---|---|---|---|---|---|---|
| **C0, control (B today: BM25 top 3)** | **52** | **27** | 5 | 0 | 15 | 85.1% | $0.0158 | 2.5 / 5.1 s |
| A1, whole policy, no retrieval | 49 | 26 | 5 | 0 | 37 | 73.8% | $0.0523 | 2.8 / 6.6 s |
| A2, Haiku listwise rerank, top 20 → 3 | 51 | 27 | 5 | 0 | 19 | 81.9% | $0.0147 | 3.6 / 7.9 s |
| SR-none, Self-Route (post hoc, offline composite) | 52 | 27 | 5 | 0 | 15 | 85.1% | $0.0196 | 2.5 / 6.6 s |
| P2, pointwise Haiku rerank, top 30 → 3 (post hoc, exploratory) | 52 | 27 | 5 | 0 | 18 | 83.0% | $0.0235 | 9.1 / 19.4 s |

"Off-label" counts faithful citations of a section outside the label. It measures disagreement with the committed labels, not wrong citations.

Re-scored on 2026-12-11 under the settled answer key, which sits beside the committed labels (section 10): every arm scores 52 or 53 of 53, and no arm beats C0.

## 2. What was run

- **Pre-registration.** `retrieval-round-prereg.md` was committed before any retriever, script or result existed. It fixes the hypotheses, arms, split, measures, adopt rule, a power note and a $10 cap with a per-call guard. Inputs by sha256: `policies.json` `ef9dc9a2…fa3b5d`, `questions.json` `b74eb79d…a39eaf1`, and the committed split `eval/realism/real-rules-split.json` (tune 32 questions, 30 positive; test 31, 28 positive). The frozen holdouts were never run.
- **Arms.** Every model arm used B's citation step: `claude-sonnet-5-5`, effort medium, `max_tokens` 8,000, the `rr-v2` rules (checked byte for byte against `scripts/realism/real-rules-eval.ts` at start-up), B's answer tool, verifier, address hints and one retry, and the strict found-and-cited rule. Each question got one draw per arm.

| Arm | What the model sees first | Search during the run |
|---|---|---|
| **C0** | BM25 top 3 for the fixed plan-style query | BM25; none check on |
| **A1** | every section of the agreement, in document order, rendered as B renders hits, in one cached block | none (no search tool, no none check) |
| **A2** | BM25 top 20 → Claude Haiku 5.5 listwise rank (frozen prompt) → first 3 | the same rerank on every search; none check on |
| A2b | local cross-encoder `cross-encoder/ms-marco-MiniLM-L6-v2` over the same top 20 | retrieval only |
| SR-none *(post hoc)* | C0, then A1's record for the same question where C0's final answer was "none" | — |
| P2 *(post hoc)* | BM25 top 30 → one Haiku call per section (what the question needs, what the section does, yes/no, grade 0–3) → sort by grade, then BM25 order → first 3 | the same on every search; none check on |

- **The two post-hoc arms are exploratory** and sit outside the adopt rule. Both came from a literature scan of retrieval methods, after A2's retrieval-only result. Their timing, from the ledger and the commit times:
  - the smoke run ended at 04:57:54Z and the first main C0 row completed at 04:58:38Z;
  - P2's prompt was committed at 04:59:25Z and its first call is logged at 04:59:30Z.

  So **P2's prompt was frozen after the citation run had started**, though before P2's own first call. The records do not show when SR-none was conceived or which main results had been seen by then. P2's retrieval probe also printed test-half results before P2's citation pass.
- **Procedure as run.**
  1. Retrieval only: `scripts/realism/retrieval-round-retrieval.ts` → `retrieval.json`; `scripts/realism/retrieval-round-pointwise.ts` → `pointwise-retrieval.json`.
  2. Smoke: 2 tune questions × 3 arms, for plumbing only ($0.11, records discarded).
  3. Citation run: all 63 questions × C0, A1 and A2 (`scripts/realism/retrieval-round.ts` → `cite.json`). Questions ran grouped by agreement, with the three arms back to back in a rotating order.
  4. P2 citation pass (`--arms P2 --tag p2` → `cite-p2.json` in the round's data folder), paired with the same C0 records.
  5. Copy the round ledger and the P2 records into the repo: `cp <round data>/ledger.jsonl <round data>/cite-p2.json eval/realism/retrieval-round/`. Both are committed; the report reads them from there.
  6. Measures and tests: `scripts/realism/retrieval-round-report.ts` → `summary.json`, with no model calls.
- **Reproduce.** `CLARITY_REALISM_DIR=<round data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/<script>.ts`. The round's data folder (corpus copy, rerank and judgement caches, logs) stays outside the repo; its caches make reruns of steps 1 and 4 free. The scripts now also reserve in the shared spend ledger (`scripts/lib/spend-ledger.ts`) before their first model call. The archived run predates that ledger.

## 3. Results

### 3.1 Retrieval only (58 positives; label in the first k sections)

| Retriever | all hit@1 / @3 / @5 | tune @3 (of 30) | test @3 (of 28) | Synthetic deciding sections, dev / visible-test |
|---|---|---|---|---|
| BM25 (B today) | 43 / **50** / 51 | 24 | 26 | 107 / 109, 340 / 345 |
| A2 Haiku listwise | 45 / **52** / 55 | 26 | 26 | **105** / 109, **336** / 345 |
| A2b MiniLM cross-encoder | 34 / 51 / 51 | 26 | 25 | not run |
| P2 Haiku pointwise *(post hoc)* | 47 / **52** / 56 | 25 | 27 | 109 / 109, 344 / 345 |
| A1 whole policy | not a retrieval result: every section is shown, so the label is always in the prompt (full coverage by construction) | | | all, by construction |

- Exact McNemar on hit@3 against BM25, all 58: A2 4 wins and 2 losses (p = 0.69), A2b 2 and 1 (p = 1), P2 3 and 1 (p = 0.63). Test half: A2 1–1, A2b 0–1, P2 1–0, all p = 1.
- BM25's top 20 holds the label for 56 of 58. The two it never reaches are change-of-control questions (C03 and C11).
- A2 loses synthetic deciding sections, mostly section 3.3 on the ROFR checks (13 lost and 7 gained over both splits). That alone fails adopt condition 4.
- **P2 passes a net-count gate, not a zero-loss gate.** It gains two synthetic deciding sections on dev and four on visible-test in total, but it loses `D-005/rofr_watch/3.3` on visible-test (`pointwise-retrieval.json`). It also gains on tune (25 against 24 at hit@3). The citation pass was run on the net count.
- A2b loses rank 1 badly (34 against 43 at hit@1), as the scan predicted for small general cross-encoders on legal text.

### 3.2 Citation (all 63 questions)

"Any" counts a question when any one faithful citation names the label (the older, looser rule).

| Arm | all (any) | tune | test | none | false | off-label | label shown first | first-message characters | turns retried | total $ |
|---|---|---|---|---|---|---|---|---|---|---|
| C0 | 52 (53) | 25 | 27 | 5/5 | 0 | 15 | 50 | 6,124 | 5 | 0.995 |
| A1 | 49 (53) | 23 | 26 | 5/5 | 0 | 37 | 58 | 111,004 | 6 | 3.296 |
| A2 | 51 (52) | 24 | 27 | 5/5 | 0 | 19 | 52 | 5,912 | 4 | 0.929 incl. reranks |
| SR-none | 52 (53) | 25 | 27 | 5/5 | 0 | 15 | 52 | 11,819 (see 3.4) | — | 1.237 (C0 + A1 on 8 routed) |
| P2 | 52 (53) | 25 | 27 | 5/5 | 0 | 18 | 52 | 6,175 | 6 | 1.478 incl. judgements |

Where the label was and what the arm did (positives; "shown" means the label was among the sections shown first):

| Arm | shown, strict pass | shown, no strict pass | not shown, strict pass (searched again) | not shown, no strict pass |
|---|---|---|---|---|
| C0 | 48 | 2 | 4 | 4 |
| A1 | 49 | 9 | 0 | 0 |
| A2 | 50 | 2 | 1 | 5 |
| P2 | 51 | 1 | 1 | 5 |

A1 always shows the label, so all nine of its misses had the label in view. They include the four off-label count failures and the malformed answer above.

**Paired tests** (exact two-sided McNemar on per-question strict found-and-cited; `summary.json`, `tests`):

| Comparison | all 58: arm only / control only, p | test 28 | Questions |
|---|---|---|---|
| A1 vs C0 (pre-registered) | 0 / 3, p = 0.25 | 0 / 1, p = 1 | C0 only: C06-rofr, C06-change_of_control, C08-change_of_control |
| A2 vs C0 (pre-registered) | 1 / 2, p = 1 | 0 / 0 | A2: C05-change_of_control; C0: C06-change_of_control, E03-rofr |
| SR-none vs C0 (post hoc) | 0 / 0 | 0 / 0 | the 8 routed questions came out the same |
| P2 vs C0 (post hoc) | 1 / 1, p = 1 | 0 / 0 | P2: C05-change_of_control; C0: C06-change_of_control |
| A1 vs A2 | 1 / 3, p = 0.63 | 0 / 1 | |

Holm across A1 and A2 on all 58: 0.50 and 1. Both adjusted test-half values are 1.

**Limits on these tests.**
- Several questions share one agreement, and the question-level tests treat them as independent. Grouped by agreement, A1 against C0 has two discordant agreements in the same direction (two of A1's three losses are on C06): two-sided p = 0.50, against 0.25 by question.
- The power note was stricter than the arithmetic. With C0 at 52 of 58, six paired wins and no loss were possible, and 6–0 gives raw p = 0.03125. That needed every C0 miss to flip, including the C01 label dispute, so it was implausible, not impossible. The test half has only one C0 miss, so no result on it alone could be significant.
- **Against the historical s2 draw** (pre-registered as descriptive; s2 was 26 of 30 tune and 26 of 28 test, 52 of 58; `eval/realism/stages/s2-none-check-*.json`): wins/losses on all 58 are C0 1/1, A1 0/3, A2 1/2, SR-none 1/1 and P2 1/1.

### 3.3 Against the adopt rule (pre-registered; `summary.json`, `verdicts`)

| Condition | A1 | A2 |
|---|---|---|
| 1. All 58: more than C0, McNemar p < 0.05 | no (49 against 52) | no (51 against 52) |
| 2. Test: no fewer than C0 | no (26 against 27) | yes (27 against 27) |
| 3. No more false citations, "none" at least as good | yes (0, 5/5) | yes (0, 5/5) |
| 4. Synthetic deciding sections at least BM25's | yes (all) | **no** (105 against 107; 336 against 340) |
| 5. Cost ≤ 3× C0, p95 < 30 s | **no** ($0.0523 = 3.3×) | yes |
| **Verdict** | **drop** | **drop** |

The post-hoc arms, judged informally and kept out of the registered decision:
- SR-none: no gain, at 1.24 times C0's cost. Drop.
- P2: ties C0 at 52. The registered "keep for the panel" fallback needs a gain on all 58, so a tie fails it. Cost is 1.49 times C0's, and p95 is 19.4 s, because each search grades 30 sections in batches of 8. Drop.

**Hypotheses.**
- H1 (A1) is refuted on accuracy and confirmed on cost and off-label citations.
- H2 (A2) is refuted.
- H0 is partly confirmed. C01 ROFR, C05 assignment and C03 change of control were missed by every arm, A1 included. C11 change of control was cited off-label by every arm.

### 3.4 Cost and latency

- **A1** wrote 1.13 million agreement tokens to the cache and read 1.67 million. Its most expensive question was C08 ROFR: 287,156 first-message characters and $0.2594, the cache write on the first question for that agreement. The agreements tokenize at about 2.5 characters per token, not the pre-registration's 3.5 (section 4). p95 rose only to 6.6 s.
- **A2** made fewer Sonnet turns than C0 (89 against 98) and fewer explicit searches (14 against 22). Both ran eight none checks. The Haiku reranks add about $0.0015 and 1 s a question.
- **P2** makes about 30 Haiku calls per search: $0.0079 a question in judgements on the real questions, and p95 19.4 s.
- **SR-none** is an offline composite of C0's and A1's records. Its $0.0196 and p95 6.6 s reconstruct from them. They depend on the cache: two routed A1 records reuse agreement caches warmed by A1 calls that a real routing run would not make in that order. The 11,819 characters in 3.2 is the mean first message of the arm whose answer was kept. C0's first message averages 6,124 characters, and both stages' first messages together average 12,497.
- **No keyword control can match A1's size**, because at A1's size BM25 returns the same text. A2 and P2 show 3 sections, as C0 does: 5,912 and 6,175 characters against 6,124.

## 4. Departures from the pre-registration

1. **Reranker parser bug, then a rerun.** Haiku often returned the whole list line ("6.2] 6.2 Joint Venture Proposal") as an id. The first parser dropped those ids, and 51 slots were back-filled in BM25 order. The parser now takes the text before the first "]" (`parseRankedId`, `scripts/realism/retrieval-round-lib.ts`); the prompt is unchanged. As the pre-registration requires, the first pass was discarded and rerun. Its records stay outside the repo, and its about $0.09 is in the ledger. The final A2 retrieval pass used two BM25-filled slots.
2. **The guard was made stricter.** The smoke run showed about 2.5 characters per token on these agreements, so the guard's 3.5 would have under-priced A1's worst case. It now uses 2.4 (`CHARS_PER_TOKEN`), still adds 10%, and still prices cache writes at 1.25 times. The guard never fired.
3. **Two post-hoc arms** (SR-none and P2), as the pre-registration allows, with the timing in section 2. Moving P2's reranker into a shared module (`retrieval-round-pointwise-lib.ts`) changed no prompt, and the probe re-ran from cache to the same numbers.
4. **Cached first-message reranks.** The citation run reused the retrieval-only pass's rankings (A2) and judgements (P2), so retrieval-only and citation see the same order. Their cost and wall time are added back from the ledger in the report script. For P2 the wall time is an estimate: the sum, over each batch of 8 parallel calls, of its slowest call.
5. **A3 was not run** (section 6).

## 5. Known gaps in the harness and records

These did not change the archived counts, which reproduce from the records. They matter before the scripts are reused. Edge cases that remain in the report scripts are listed once, under "Known limitations of the report scripts" in `realism.md`.

1. **Malformed answers.** `scripts/realism/retrieval-round.ts` marks a rejected answer as `retried` and then keeps reading the same response's tool blocks. A later answer in that response can be accepted without the model seeing the rejection, even when its shape is invalid. That is how `REAL-C06-rofr`/A1 was recorded as `answered: true`, `found: null`, `retried: true`, with no citation and one model turn (`cite.json`). The miss analysis's harness (`scripts/realism/miss-analysis-cite.ts`) fixes this: one answer per response, the payload's shape validated, and a new model turn after a rejection. Reuse that harness rather than this one. This round's script is left as it ran.
2. **Audit trail.** The records keep section ids and verifier flags but drop the text of faithful quotes and the cited document ids. Quote excerpts survive only for unfaithful citations, so accepted quotes cannot be re-verified from the repo.
3. **Counting.** The strict rule counts citation instances, including repeat citations of one section. As a sensitivity only, counting each section once gives C0/A1/A2/P2 52/46/52/52.
4. **Spend fields.** `cite.json`'s `round_spend_usd` is an intermediate $5.9533, read before the P2 pass finished, and its `spend_usd_this_invocation` includes $0.5164 of P2 probe calls that overlapped the main run. The final ledger total is $7.126 (section 8).
5. **Guard concurrency.** The guard checks one call's estimate against completed calls. P2's eight parallel calls, or two runners at once, can pass the same balance before any result is recorded, and a stop can leave a partial triple. The archived run finished below the cap with complete triples. Reserve a batch's spend before dispatch if the guard is reused.
6. **Fixed in the scripts, with no change to any reported number** (`summary.json` was regenerated from the same records):
   - *Scoring.* The runners counted an unanswered negative as a correct "none", and gave strict credit to `found: false` with a labelled citation. One rule (`scoreOutcome` in `retrieval-round-lib.ts`) now needs `found: true` for strict credit and an explicit `found: false` with no citation for a correct "none". An answer whose raw citations field is not an array, or holds an entry the scorer cannot read (for example `found: false, citations: [{}]`), is malformed, not a "none"; the runners now record the raw entry count (`raw_citations`) for that check, which the archived records predate. Both runners use the rule, and the report re-scores every archived record with it. One outcome label changed (C06 ROFR/A1, "missed" to "malformed"); no count, test or verdict moved. The loose "any" count stays independent of the rule: any faithful on-label citation.
   - *Cost add-back.* The report adds each A2 and P2 question's cached first-message ranking cost from the retrieval pass. It now does so only when that ranking came from the cache: an A2 record says so itself (`first_rerank_cached`), a P2 record lists the sections whose judgements came from the cache (`first_cached_sections`) and gets back only those sections' probe cost (both written by the runner from now on), and an archived record counts as cached only when the retrieval pass ranked its question before its first citation call and no citation-run rerank or judgement of that question was logged in its first message's window (from its arm's previous citation call on the question, if any, to its first). Wall time is added back only when the whole first message came from the cache: when some P2 judgements were fresh, the record's elapsed time already covers the batches they ran in, so the cached judgements add cost but no time, and that question's time is a lower bound. All 63 A2 and 58 P2 archived records were wholly cached, so costs and latencies are unchanged.
   - *The panel fallback.* The registered "keep for the panel" verdict needs a gain on all 58, no loss on test, and only condition 1 or 5 failing. The report had ignored conditions 3 and 4. Both arms are "drop" either way.
   - *Per-question results.* `summary.json`'s `per_question` now gives each arm's `right`, `strict_found` and outcome. The old string read `found_and_cited` when a labelled citation was outnumbered.
   - *Spend.* `summary.json`'s `round_spend_usd` is now the ledger total, $7.126 (it carried cite.json's $5.9533).
7. **P2's judgement output.** The ranking uses the grade and ignores the separate yes/no. 36 cached judgements have no usable yes/no, and some disagree with their grade: grade 3 with "no" for C01 assignment section 11.8, grade 0 with "yes" for C04 ROFR section 6.10/p3. P2 also pulls 30 candidates against A2's 20 and ran later than A2. None of P2's top three real hits needed a label BM25 ranked 21st to 30th, but the comparison does not separate ranking method from pool depth and run timing.

## 6. Arm 3, production embeddings: what it would need

- The project has no embeddings key: its Anthropic env file holds only `ANTHROPIC_API_KEY`, and Anthropic has no embeddings API. Voyage (including `voyage-law-2`) needs a new account and key.
- The author's Cloudflare account already has Workers AI, bound as `AI` for Clef in the demo. An embedding retriever there would need a Vectorize index, a BGE-family embedding model on Workers AI, a load step for the 2,156 sections, and either a Cloudflare API token or `wrangler dev --remote`. All were outside this round. The cost of embedding the corpus would be small; the barrier is account access.
- The local dense encoder found 12 of 30 at hit@3 (`realism.md`, iteration 10), and the literature scan reports general embedders losing to an LLM reranker on contract clauses.

## 7. Corrections from the independent review

The first write-up of this round said the following. Each is corrected above.
- "The misses are not a retrieval-coverage problem," and A1's 49 of 58 bounds what a perfect retriever could reach. A1 changes more than retrieval, so it bounds neither (section 1).
- A1 said "no such clause" on a fourth question with the whole agreement in view. That record is a malformed answer the harness accepted (sections 1 and 5).
- Both post-hoc arms were added before any citation result. P2's prompt was committed after the main citation run had started (section 2).
- P2 lost no synthetic deciding section. It lost one and gained more (section 3.1).
- No arm could show a significant gain on this set. 6–0 could have, on all 58 (section 3.2).
- A2 was cheaper because fewer "none" answers took the none check. Both ran eight; A2 made fewer turns and searches (section 3.4).
- A1's most expensive question was $0.21 on C06. It was C08 ROFR at $0.2594 (section 3.4).
- P2's total was $1.480. It is $1.478 at the precision used for the other arms.
- The descriptive comparison with the historical s2 draw was missing (section 3.2).

The review reproduced the registered tests, the drop verdicts, the retrieval and synthetic counts, A1's first-message lengths and the ledger total from the saved records.

## 8. Records, spend and limits

- **Records** (`eval/realism/retrieval-round/`): `retrieval.json` (per-question ranks, synthetic gains and losses), `pointwise-retrieval.json`, `cite.json` (189 records, C0/A1/A2), `cite-p2.json` (63 records), `summary.json`, `ledger.jsonl` (3,661 model calls, usage numbers only).
- **Scripts** (`scripts/realism/`): `retrieval-round-lib.ts`, `retrieval-round-retrieval.ts`, `retrieval-round.ts`, `retrieval-round-pointwise-lib.ts`, `retrieval-round-pointwise.ts`, `retrieval-round-report.ts`.
- **Spend by step** (`ledger.jsonl`), total **$7.126**:

  | Step | Calls | Cost |
  |---|---|---|
  | A2 reranks, retrieval pass (both passes) | 126 | $0.157 |
  | A2 reranks, synthetic | 130 | $0.031 |
  | Smoke | 11 | $0.106 |
  | Citation run (C0/A1/A2) | 255 | $5.126 |
  | A2 reranks during the citation run | 15 | $0.016 |
  | P2 probe judgements | 2,610 | $0.604 |
  | P2 citation pass | 93 | $0.980 |
  | P2 judgements during that pass | 421 | $0.106 |

  The P2 probe line splits into $0.39 for the real questions and $0.21 for the synthetic plan checks.
- **Limits.**
  - One draw per arm per question, at temperature 1. Earlier rounds showed one or two questions moving between draws. This round's C0 matched s2's total (52), split 25/27 rather than 26/26.
  - 58 positives, 10 of them change of control, from 31 agreements. Questions share agreements, so per-question tests overstate independence.
  - The citation step is a single-question harness, not B's whole deal agent. The deal agent has a different prompt and tool set, several plan checks and a 16,000-token output ceiling. A1 inside a deal would pay its cache write once per deal, not once per question.
  - EDGAR labels are one builder's. CUAD's lawyer labels are broader than Clarity's question in places (C01, C11).

## 9. Decisions

- **B is unchanged.** Clause-level BM25 with section addresses and the none check stays.
- **The round's code and records land as a docs and evaluation change**, with the corrections above (this page).
- **Open:** a larger held-out set before any further retrieval round (unused CUAD contracts with lawyer labels, ACORD's change-of-control queries, blind second labelling of EDGAR), and whether to open an embeddings provider to the evaluation for arm 3. If retrieval work continues, the follow-up the scan ranks next is the whole policy with API citations (one content block per section), which targets A1's extra off-label citations. It should wait for the larger set and use agreement-level analysis.

## 10. Under the settled answer key (2026-12-11)

The author settled the label questions on two blind readings of all 63 questions. One reader was the question audit; the other was a second, independent labeller from a different model family. Neither saw any agent answer in its initial reading. The audit later made one answer-aware revision (C11 change of control, 8.2.2/p2 made acceptable), and it is in the settled key. The settled key is `eval/realism/real-rules-settled-key-v1.json`, beside the committed labels, which are unchanged. Its method, rule and limits are in `realism.md`, "The settled answer key".

In short:
- **Required:** the sections both readers require.
- **Accepted:** any section either reader requires or accepts.
- **Graded:** 53 positives and 5 "none" questions.
- **Reported apart:** five scope-disputed questions (C01 ROFR, C02 ROFR, C03 change of control, C05 assignment, C08 ROFR).

Every record of this round was re-scored offline with the same `scoreOutcome` rule (`scripts/realism/settled-key-rescore.ts`, `eval/realism/settled-key-rescore.json`). No model calls were made. The committed-key columns reproduce the numbers above.

| Arm | Committed key, strict (of 58) | Committed, test half (of 28) | Settled key, strict (of 53) | Settled, tune (of 26) / test (of 27) | Settled, clause-level | Correct "none" (of 5), both keys |
|---|---|---|---|---|---|---|
| **C0, control** | 52 | 27 | **53** | 26 / 27 | 53 | 5 |
| A1, whole policy | 49 | 26 | **52** | 25 / 27 | 52 | 5 |
| A2, Haiku listwise rerank | 51 | 27 | **53** | 26 / 27 | 53 | 5 |
| SR-none, Self-Route (post hoc) | 52 | 27 | **53** | 26 / 27 | 53 | 5 |
| P2, pointwise rerank (post hoc) | 52 | 27 | **53** | 26 / 27 | 53 | 5 |

- **No arm beats C0 under the settled key either, and the decisions in section 9 stand.**
  - Every arm scores 27 of 27 on the test half.
  - A1's one miss is the malformed C06 ROFR answer (section 5.1).
  - A1's change-of-control losses to C0 under the committed key (C06 and C08) pass under the settled key.
- **The scope-disputed questions.** In every arm, B answered "none" on C01 ROFR, C03 change of control and C05 assignment. It cited Article 6 (or 6.1, 6.2) on C02 ROFR and 3.5 on C08 ROFR, and both pass under the broader reading.
- **Under the settled key, citations separate these arms by at most one question:** A1 52 of 53, every other arm 53. The off-label counts and precision in section 1 use the committed labels and were not recomputed.
