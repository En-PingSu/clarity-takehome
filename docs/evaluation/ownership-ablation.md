# Graph round 3 ablation: what drives the transferee win

This page reports the ablation that graph round 3 recommended (`graph-experiment.md`, entry 5, "What the model did with the graph"). Round 3 found that the entity-graph pipeline cut false clears on the transferee check (T9), but its `graph` arms differed from the BM25 control in three ways at once:
- which registry units they added;
- how many tokens they added;
- a code-written path line that only the graph arms got.

This round takes those apart on the same 60 held-out test cases. B and the demo are unchanged. Nothing in B reads this code.

**Short answer.**
- **The win did not need the path line on this set.**
  - Removing it left every verdict the same with code-built edges: the same 46 of 60 correct, the same 14 false clears, case for case. The raw decision payloads still differed on all 60.
  - With Haiku-built edges, removing it changed 2 decisions, both to correct: 0 false clears without the line, against 2 with it in this session's rerun.
  - Without the line, the model still reached the graph detector's verdict on 58 of 60 cases (code edges) and 60 of 60 (Haiku edges). So the answer was available from the units without the line. One draw per arm cannot show that the line has no effect, or that the round 3 model never deferred to it.
- **A BM25 token floor does not close the gap.** BM25 given at least as many input tokens as the graph arm (`bm25-tok`, 67 tokens more on average) still cleared 18 of 28 positives, against 20 for round 3's unit-matched BM25 and 14 for the code graph. This compares two retrieval configurations; it does not separately estimate the effect of length, document content or unit order.
- **The win belongs to the retrieval configuration the edges produce.**
  - Post hoc and descriptive: across all 11 arms here and in round 3, 308 positive decisions in all (the same 28 positives in every arm), right answers went with all of the deciding chain's gold units being in the prompt. There were 3 exceptions, all Haiku-graph arms *with* the line, on positives whose holding is stated in voting units. This is an association that measures evidence availability, not whether the rationale established each ownership link.
  - With Haiku edges the chain is in context on 28 of 28 positives. `graph-llm-noline` beats token-matched BM25 by 18 cases to 0 (Holm-adjusted p = 3.1e-5).
  - With code edges the chain is in context on 14 of 28 positives (the code graph's observed chain coverage). Against token-matched BM25 the code graph is right on 5 cases where BM25 is wrong, and wrong on 1 where BM25 is right (p = 0.22, Holm 0.66).
  - So by the pre-registered rule the code-edge result is **"not separated at n = 60"**. Round 3's significant code-graph result (6 to 0 against unit-matched BM25, p = 0.031) does not hold at matched tokens.
- **For the T9 design:**
  - Build the graph as retrieval: put the path's registry and list units into B's context.
  - The code-written verdict line was not needed for accuracy on this synthetic set. Keep the detector as a check on the model's verdict, not as prompt text.
  - What decides recall is edge coverage: how many real ownership statements the edge builder reads correctly.
  - Round 3's other conclusions stand: no build into B before a real ownership source exists, and the store is a D1 link table.

## Pre-registration and records

- **Pre-registration:** `docs/evaluation/ownership-ablation-prereg.md`, committed before any new arm's context was built and before any new model call. Commit `7282a5c`, 2026-12-13T21:15:11-07:00 (04:15:11 UTC); sha256 `5513e67b…f5c6`.
- **Code:** `scripts/graph3/ablation.ts` (the arms, the token rule, the shared-ledger reservation), `ablation-tokens.ts`, `ablation-decide.ts`, `ablation-analyze.ts`, `ablation-posthoc.ts` (post hoc, descriptive), and `test/graph3-ablation.test.ts`. Commit `15e2a2b`, 04:19:37 UTC. `decide.ts` only gained an exported `userMessage`, so both runs build the message the same way.
- **Run records:** `eval/graph/ablation/`:
  - the token match (`tokmatch.json`);
  - the decisions and their round ledger;
  - the smoke and test analyses, and the post hoc cross-tab;
  - the consoles.
- **Round 3 records reused, unchanged:** `fixture.json` (sha256 `fecae73d…dc7e`), `llm-edges.json` (`b020dca1…51b4`), `decisions.jsonl` (`5c42e397…54de`), `ledger.jsonl` (`90596750…2409`).
- **Chronology** (UTC):

  | Time | Event |
  |---|---|
  | 04:15:11 | pre-registration committed |
  | 04:19:37 | code committed |
  | after 04:19:37 | token match (free counting calls) |
  | 04:21:07 | first model call, the dev smoke |
  | 04:21:54 to 04:39:02 | the test run |

  Before the pre-registration, two instrument checks ran, as it discloses: today's code rebuilds all 312 archived round 3 contexts byte for byte, and the token-counting endpoint matches archived input tokens (5 of 5).

### Arms

Round 3's harness, unchanged: `claude-sonnet-5-5`, effort medium, `max_tokens` 6,000, one call per case and arm, one decision tool.

| Arm | Context |
|---|---|
| `graph-noline` | `graph`'s units in the same order, without the code-written lines or their header |
| `graph-llm-noline` | the same for `graph-llm` (Haiku-built, quote-checked edges) |
| `bm25-tok` | base plus round 3's BM25 units, k the smallest for which the call's input tokens reach `graph`'s call for the same case |
| `bm25-tok-llm` | the same, matched to `graph-llm` |
| `graph-rerun`, `graph-llm-rerun` | `graph`'s and `graph-llm`'s contexts exactly, line included: a second draw in this session |
| `r3:*` | round 3's archived test decisions: `base`, `bm25`, `graph`, `graph-llm`, `bm25-llmk` |

**Token match** (`tokmatch.json`; 433 counting calls, free):
- The counted target equals the archived `graph` and `graph-llm` call's billed input tokens on 60 of 60 test cases each.
- No case ran out of BM25 units.
- Each BM25 arm's billed input tokens equal the counted ones on 60 of 60.
- `bm25-tok` is 67 tokens over `graph` on average (1 to 181), and 189 over `graph-noline` (112 to 331). `bm25-tok-llm` is 57 over `graph-llm` (0 to 178), and 204 over `graph-llm-noline` (111 to 343).

## Results

### Retrieval only ($0, test half)

| Arm | Units added (mean) | Characters (mean) | Chain complete, 28 positives | Clearing evidence, 28 decoys |
|---|---|---|---|---|
| r3:bm25 | 2.32 | 2,461 | 8 | 22 |
| **bm25-tok** | 3.68 | 2,792 | **10** (C1 4, C2 4, R1 2) | 25 |
| graph-noline | 2.32 | 2,401 | 14 | 24 |
| r3:graph (with line) | 2.32 | 2,721 | 14 | 24 |
| **bm25-tok-llm** | 4.70 | 3,045 | **10** | 25 |
| graph-llm-noline | 3.55 | 2,623 | 28 | 28 |
| r3:graph-llm (with line) | 3.55 | 2,983 | 28 | 28 |

More BM25 tokens add C2 and one R1 chain. They never reach a three-hop (C3), common-control (C4) or two-level restricted (R2, R3) chain.

### Decisions (60 test cases, 28 positives, one draw per arm)

Every call returned a decision; none needed the nudge. No arm flagged a clean or decoy case.

| Arm | Line | Input tokens (mean) | False clears | Correct of 60 | Citation accuracy | Detector agreement | Cost per case | Latency p50 / p95 |
|---|---|---|---|---|---|---|---|---|
| r3:base | | 1,950 | 24 | 36 | 4 of 28 | 52 (code) | $0.0071 | 2.65 / 3.52 s |
| r3:bm25 | | 2,225 | 20 | 40 | 8 | 52 (code) | $0.0082 | 2.83 / 4.02 s |
| **bm25-tok** | | 2,384 | **18** | 42 | 10 | 52 (code) | $0.0084 | 2.55 / 4.05 s |
| r3:graph | yes | 2,317 | 14 | 46 | 14 | 58 (code) | $0.0086 | 2.86 / 4.46 s |
| graph-rerun | yes | 2,317 | 14 | 46 | 14 | 58 (code) | $0.0085 | 2.79 / 4.14 s |
| **graph-noline** | no | 2,195 | **14** | 46 | 14 | 58 (code) | $0.0085 | 2.87 / 4.23 s |
| r3:bm25-llmk | | 2,371 | 19 | 41 | 9 | 41 (Haiku) | $0.0085 | 2.63 / 4.19 s |
| **bm25-tok-llm** | | 2,507 | **18** | 42 | 10 | 42 (Haiku) | $0.0086 | 2.54 / 3.99 s |
| r3:graph-llm | yes | 2,450 | 1 | 59 | 27 | 59 (Haiku) | $0.0095 | 2.91 / 6.04 s |
| graph-llm-rerun | yes | 2,450 | 2 | 58 | 26 | 58 (Haiku) | $0.0093 | 2.68 / 5.43 s |
| **graph-llm-noline** | no | 2,303 | **0** | **60** | 28 | **60** (Haiku) | $0.0096 | 3.11 / 5.68 s |

Correct by kind, of 4 each (every arm got all 32 clean and decoy cases right):

| Arm | C1 | C2 | C3 | C4 | R1 | R2 | R3 |
|---|---|---|---|---|---|---|---|
| bm25-tok, bm25-tok-llm | 4 | 4 | 0 | 0 | 2 | 0 | 0 |
| graph-noline, graph-rerun | 4 | 3 | 1 | 1 | 3 | 1 | 1 |
| graph-llm-noline | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| graph-llm-rerun | 4 | 4 | 4 | 4 | 3 | 4 | 3 |

### Tests

Exact two-sided McNemar on per-case correctness over the 60 pairs. "Only first" means the first arm is right and the second wrong. On every comparison here, the test on false clears over the 28 positives gives the same counts.

**Pre-registered, Holm-adjusted across H1 to H4:**

| Test | Comparison | Only first | Only second | p | Holm p |
|---|---|---|---|---|---|
| H1, the line, code edges | graph-rerun vs graph-noline | 0 | 0 | 1 | 1 |
| H2, the units at equal tokens, code edges | graph-noline vs bm25-tok | 5 | 1 | 0.21875 | 0.65625 |
| H3, the line, Haiku edges | graph-llm-rerun vs graph-llm-noline | 0 | 2 | 0.5 | 1 |
| **H4, the units at equal tokens, Haiku edges** | graph-llm-noline vs bm25-tok-llm | **18** | **0** | 7.6e-6 | **3.1e-5** |

H2's six discordant cases:
- graph right, BM25 wrong: R3-016 C3, R3-021 C4, R3-029 R1, R3-032 R2, R3-040 R3;
- BM25 right, graph wrong: R3-008 C2. Both of its ownership statements use held-out phrasings ("All of the outstanding units of ... are held by", "member of the ... group of companies"), so the code graph read no edge around the buyer and never added the parent's record; BM25 reached it through the parent's name in the affiliation field.

**Secondary (unadjusted, descriptive):**

| Comparison | What it reads | Only first | Only second | p |
|---|---|---|---|---|
| graph-rerun vs bm25-tok | round 3's adopt comparison at matched tokens | 5 | 1 | 0.21875 |
| bm25-tok vs r3:bm25 | more BM25 context | 2 | 0 | 0.5 |
| graph-llm-noline vs graph-noline | edge quality without the line | 14 | 0 | 1.2e-4 |
| graph-rerun vs r3:graph | one more draw | 0 | 0 | 1 |
| graph-llm-rerun vs r3:graph-llm | one more draw | 1 | 2 | 1 |
| graph-noline vs r3:graph | | 0 | 0 | 1 |
| graph-noline vs r3:bm25 | | 6 | 0 | 0.03125 |
| graph-llm-noline vs r3:graph-llm | | 1 | 0 | 1 |
| graph-llm-noline vs r3:bm25-llmk | | 19 | 0 | 3.8e-6 |
| bm25-tok vs r3:graph | | 1 | 5 | 0.21875 |
| bm25-tok-llm vs r3:graph-llm | | 0 | 17 | 1.5e-5 |
| bm25-tok-llm vs r3:bm25-llmk | | 1 | 0 | 1 |

**Sensitivity** (the seven voting-unit positives left out, 21 remain):
- false clears are 7 for every code-graph arm, 11 for both token-matched BM25 arms, 12 and 13 for round 3's BM25 arms, 17 for base;
- every Haiku-graph arm has 0.

### Against the attribution rule

- **Code edges: not separated at n = 60.** H1 has no discordant case at all. H2 is 5 to 1, not significant.
- **Haiku edges: the graph-chosen units drive the win.** H4 is significant; H3 is not (and its two discordant cases favour the arm without the line).
- **Size:** `bm25-tok` has more false clears than `r3:graph` (18 against 14), so by the rule, size does not explain round 3's win.

### What the model did (post hoc, descriptive; `posthoc-test.json`)

For each arm, the test positives split by whether every gold unit was in the decision's own prompt:

| Arm | Chain in prompt, right | Chain in prompt, wrong | Chain missing, right | Chain missing, wrong |
|---|---|---|---|---|
| r3:base | 4 | 0 | 0 | 24 |
| r3:bm25 | 8 | 0 | 0 | 20 |
| bm25-tok, bm25-tok-llm | 10 | 0 | 0 | 18 |
| r3:bm25-llmk | 9 | 0 | 0 | 19 |
| r3:graph, graph-rerun, graph-noline | 14 | 0 | 0 | 14 |
| r3:graph-llm | 27 | 1 (R3-035) | 0 | 0 |
| graph-llm-rerun | 26 | 2 (R3-027, R3-038) | 0 | 0 |
| graph-llm-noline | 28 | 0 | 0 | 0 |

- **The model never inferred a missing link, and never missed a chain it was shown without the line.** On this set, recall tracked which gold units were retrieved.
- **The three misses with the chain in the prompt are the voting-unit cases.** In each, the model checked the line against the record and refused it.
  - R3-027: "The code graph's 'holding 80%' goes beyond the record".
  - R3-038: "Adding a voting figure to an equity figure to reach 60% is unsupported".
  - Without the line, it flagged all three. R3-035 it flagged as "a judgement call: the record gives voting units, not total equity".
- **Reading.** The line's header asks the model to check the lines against the records. On these labels, which round 3 already called ambiguous, the check led it to clear. That is 3 cases, so it is a reading of these cases, not a measured effect.

### Spend and guard

- **$3.2774 of the $6.00 cap**, in 372 calls (`eval/graph/ablation/ledger.jsonl`):
  - dev smoke: 12 calls, $0.1025;
  - test run: 360 calls, $3.1749.
- The guard (round 3's, threshold $5.75) never fired, and no call was recorded as unknown spend.
- Both invocations reserved in the shared spend ledger and settled at their real cost: $0.1025 and $3.1749.
  - The sandbox the run used does not let wrangler's local proxy listen on 127.0.0.1. The reservation therefore opened the same local D1 file with node:sqlite and called the same `reserveSpend` and `settleSpend` (`reserveSharedLocal` in `scripts/graph3/ablation.ts`).
- The 433 token-counting calls are free and are not in the ledger.

## Departures from the pre-registration

1. The shared-ledger reservation went through node:sqlite on the local D1 file, not through wrangler's local proxy (above). Same table, same functions.
2. The chain-in-prompt cross-tab (`ablation-posthoc.ts`) is post hoc and descriptive.
3. The pre-registration cites round 3's records "as committed in `428485b`". On main they arrived in the squash commit `1a3e2b2`; the blobs are the same.

## Limits

- **The set is round 3's.** It is synthetic, with one author's generator, phrase pools, labels and Haiku prompt; see round 3's limits. This round's author had read round 3's per-case results; the arms are mechanical, and the only new choice, the token rule, was fixed first.
- **One draw per arm.** The reruns show how far one more draw moves: 0 of 60 cases for the code graph and 3 of 60 for the Haiku graph, all three voting-unit positives.
- **28 positives.**
  - "Not significant" means "not shown". H2's 5 to 1 may be a real but smaller code-graph advantage.
  - H1's 0 of 60 says the line changed nothing on these cases. It is not an equivalence test.
- **No case had a wrong "path found" line.** Whether a wrong positive line would pull the model into a false flag is untested. The design below avoids the question by keeping the line out of the prompt.
- **The no-line arms keep the graph's unit order,** which follows the path.
- **This is a slice harness:** one call, a fixed context, no tools. It is not B's full loop.

## What this means for the T9 design

Round 3's recommendation ("A deterministic code check in B's plan for T9 ... The model verifies and cites") changes in one respect:
- **Use the graph to choose what B reads.**
  - Put the path's registry and list units, or the buyer's ownership neighbourhood when there is no path, into the T9 context.
  - Leave the code-written verdict out of the prompt.
  - Run the detector beside the model. Its verdict and the model's should agree, and a disagreement goes to a person (`needs_human`). On this set they disagreed only where the edges missed a phrasing (R3-007 and R3-009, where the model was right), or on the ambiguous voting-unit labels.
- **Recall is set by edge coverage.**
  - The code extractor parses only the phrasings it was written for; its observed chain coverage here is 14 of 28.
  - Quote-checked Haiku edges reach 28 of 28 on this set. The checks cover record id, allowed kind, source quote and name resolution; the endpoints, direction, percentage, date and kind are still the model's reading. They still need the semantic checks round 3 listed before any build: endpoints, direction, percentage, date, and deduplicated holdings before the 50% sum.
- **Unchanged from round 3:**
  - no build into B before a real ownership and restricted-party source exists;
  - a D1 link table as the store;
  - first measurements on real data: false clears on known positives, and edge yield and reject rate.

## Reproduce

```
# ABL_DIR outside the repo, holding copies of eval/graph/round3/fixture.json and llm-edges.json (checked by sha256)
ABL_DIR=... CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/ablation-tokens.ts           # the token match, $0 (free counting calls)
ABL_DIR=... CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/ablation-decide.ts --split dev    # the smoke, 12 calls
ABL_DIR=... CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/ablation-decide.ts --split test   # 360 calls
ABL_DIR=... npx tsx scripts/graph3/ablation-analyze.ts --split test   # $0; writes analysis-test.json once
ABL_DIR=... npx tsx scripts/graph3/ablation-posthoc.ts                # $0, post hoc
npx vitest run test/graph3-ablation.test.ts
```

To re-score without a model call, copy `eval/graph/ablation/` (leaving out `analysis-test.json` and `posthoc-test.json`) and round 3's `fixture.json` and `llm-edges.json` into a fresh directory outside the repo, point `ABL_DIR` at it, and run the two $0 scripts. They refuse to overwrite an existing analysis.
