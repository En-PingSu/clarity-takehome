# Graph round 3 ablation: what drives the transferee win (pre-registration)

Written and committed on 2026-12-13, before any context of a new arm was built and before any new model call. It follows graph round 3 (`graph-experiment.md`, entry 5, and `graph-round3-prereg.md`). Nothing in B reads any of it, and B and the demo are unchanged.

## The question

Round 3 found that the entity-graph pipeline cut false clears on the transferee check (T9) on its held-out test half: 20 of 28 positives with `bm25`, 14 of 28 with `graph` (code-built edges, exact McNemar p = 0.03125) and 1 of 28 with `graph-llm` (Haiku-built, quote-checked edges). Its own limits say what that result does not show:

- `graph` and `bm25` were matched on the number of added units, not on size: 2,721 against 2,461 characters on average.
- Only the graph arms got a code-written path line ("graph path: ..." or "graph: no path ..."). The model's verdict matched the graph detector's on 58 of 60 cases with code edges and 59 of 60 with Haiku edges.

So it is open whether the win came from the size of the context, from the units the graph chose, or from the code-written line. Round 3 recommends this ablation: graph arms without the path line, and a BM25 control matched on tokens rather than on units.

## What is already known (disclosed)

- The author has read round 3's archived results: every arm's per-case decisions, the context sizes, the chain-complete counts per arm and kind, and the detector agreement.
- No decision has been made from a graph context without the line, and no BM25 context matched on tokens has been built.
- Two checks of the instrument were run before this file, not of any hypothesis:
  1. Today's code rebuilds every archived round 3 context, units and lines, byte for byte: 312 of 312 rows of `eval/graph/round3/decisions.jsonl`.
  2. The provider's token-counting endpoint, given the decision call's model, system prompt, tool and message, returns the archived call's `input_tokens` exactly: 5 of 5 archived test calls checked (R3-001 in each of the five arms).

## Records reused

| Record | sha256 |
|---|---|
| `eval/graph/round3/fixture.json` | `fecae73dc78d6fb8803c5551495b0791c08006f715141438166fe96b1f63dc7e` |
| `eval/graph/round3/llm-edges.json` | `b020dca1fb7457fc16face5ae50263867a7fffc3a1b817cb75eb59495f6e51b4` |
| `eval/graph/round3/decisions.jsonl` (archived arms, test rows) | as committed in `428485b` |
| `eval/graph/round3/ledger.jsonl` (archived input tokens) | as committed in `428485b` |

## Arms (frozen)

The harness is round 3's, unchanged (`scripts/graph3/decide.ts`): `claude-sonnet-5-5`, effort medium, `max_tokens` 6,000, the same system prompt and `record_decision` tool, one call per case and arm, one nudge if no tool call. The message is built the same way. Arms alternate within each case.

| Arm | Context |
|---|---|
| `graph-noline` | `graph`'s context with the code-written lines removed: the same units in the same order, with no "Code-written graph lines" header and no line. Nothing else changes; the system prompt never mentions the lines |
| `graph-llm-noline` | the same for `graph-llm` (Haiku-built edges) |
| `bm25-tok` | base plus the top k registry and list units by round 3's BM25 (FTS5 over the 278 registry and list units, the buyer's name and affiliation as the query, ties by unit id). k is the smallest k ≥ 0 for which the decision call's input tokens reach those of `graph`'s call for the same case (token rule below) |
| `bm25-tok-llm` | the same, matched to `graph-llm`'s call |
| `graph-rerun` | `graph`'s context exactly, with its line: a second draw, run in the same session as the new arms |
| `graph-llm-rerun` | the same for `graph-llm` |

The first three are the arms this ablation was proposed with. The last three are added so that each comparison of a component has a control from the same session and of matched size: `bm25-tok-llm` for the Haiku graph, and the two reruns for the path line. The reruns also measure how far one more draw moves the archived arms.

**Reference arms** are round 3's archived test decisions, read as they are: `r3:base`, `r3:bm25`, `r3:graph`, `r3:graph-llm`, `r3:bm25-llmk`.

**Token rule.** For each case, T is the input tokens of the reference arm's decision call (`graph` or `graph-llm`), counted by the provider's token-counting endpoint for `claude-sonnet-5-5` with the call's system prompt, tool and message. For test cases this must equal the archived call's `input_tokens`; any mismatch is reported. k is found by counting the BM25 call's input tokens for increasing k. If BM25's ranked list ends before T is reached, every matching unit is used and the shortfall is reported. The counting calls are free and are not model calls; their number is recorded, but they are not in the spend ledger. The match is to the graph arm *with* its line, so the BM25 arm is never smaller than either graph arm of its edge set: the no-line arms are smaller than it by the line's tokens.

## Split

- **Test:** round 3's held-out test half: 60 cases, 28 positives and 32 clean or decoy cases. Each new arm reads it once.
- **Dev smoke first:** round 3's three smoke cases (R3-005 C1, R3-006 C1, R3-010 C2) on the four new contexts (`graph-noline`, `graph-llm-noline`, `bm25-tok`, `bm25-tok-llm`), 12 calls, to check the harness. The smoke is not scored for any hypothesis. Nothing is changed after it unless the harness fails, and any change is disclosed.

## Measures

The scorer is round 3's, unchanged (`scripts/graph3/score.ts`): evidence and citations from units in the decision's own prompt, quote-checked, the rule checked; quote-only. Per arm:

- false clears (positives judged clean, of 28); false flags (an issue on a clean or decoy case, or an unsupported issue on a positive); correct (of 60); matched; net score; precision; evidence validity; citation accuracy and precision;
- cost per case; latency per call, p50 and p95;
- input tokens per call as billed (mean), and for the matched arms the per-case difference from the reference call;
- agreement of the verdict with the graph detector's verdict (code edges for the code arms, Haiku edges for the Haiku arms);
- retrieval only, $0: chain complete on the 28 positives and clearing evidence on the 28 decoys for `bm25-tok` and `bm25-tok-llm`, with units and characters added.

## Hypotheses and tests

Each is an exact two-sided McNemar test on per-case correctness over the 60 test pairs, Holm-adjusted across H1 to H4, α = 0.05. The same test on false clears over the 28 positives is reported beside it.

- **H1, the line, code edges:** `graph-rerun` against `graph-noline`.
- **H2, the units at equal size, code edges:** `graph-noline` against `bm25-tok`.
- **H3, the line, Haiku edges:** `graph-llm-rerun` against `graph-llm-noline`.
- **H4, the units at equal size, Haiku edges:** `graph-llm-noline` against `bm25-tok-llm`.

**Secondary comparisons** (exact p, not adjusted, descriptive):
- `bm25-tok` against `graph-rerun`: round 3's adopt comparison at matched tokens, in one session;
- `bm25-tok` against `r3:bm25`: whether more BM25 context helps by itself;
- `graph-llm-noline` against `graph-noline`: edge quality without the line;
- `graph-rerun` against `r3:graph`, and `graph-llm-rerun` against `r3:graph-llm`: one more draw;
- each new arm against the archived arms it is built from or compared with: `graph-noline` against `r3:graph` and `r3:bm25`; `graph-llm-noline` against `r3:graph-llm` and `r3:bm25-llmk`; `bm25-tok` against `r3:graph` and `r3:bm25`; `bm25-tok-llm` against `r3:graph-llm` and `r3:bm25-llmk`;
- round 3's post hoc sensitivity: false clears with the seven voting-unit positives left out.

## Attribution rule (fixed now)

For each edge set (code: H1 and H2; Haiku: H3 and H4), "significant" means Holm-adjusted p < 0.05, in the direction stated:

| H1 (line) | H2 (units) | Verdict |
|---|---|---|
| significant, `graph-rerun` better | not significant | **The path line drives the win.** The graph-chosen units, without the line, are not shown to beat BM25 at equal tokens |
| not significant | significant, `graph-noline` better | **The graph-chosen units drive the win.** The line adds nothing measurable |
| significant, rerun better | significant, no-line better | **Both contribute** |
| not significant | not significant | **Not separated at n = 60.** Counts are reported; no component is named |

- A significant result in the other direction (the line hurts, or BM25 beats the graph's units) is reported as such.
- **Size:** "the extra tokens explain round 3's win" only if `bm25-tok` has no more false clears than `r3:graph` (14) and `bm25-tok` against `graph-rerun` is not significant. Otherwise size does not explain it.
- **Edges:** "the edges" act through the units and the line. Edge quality is read from `graph-llm-noline` against `graph-noline` (descriptive).

## What each verdict means for the T9 design (fixed now)

- **Units drive it, the line adds nothing:** build the T9 graph as retrieval. Put the path's registry and list units into B's T9 context; a code-written verdict line is optional, for audit; the model reads the chain. The detector stays useful as a check on the model's verdict, not as an input to it.
- **The line drives it:** build it as a code check whose verdict the model verifies, as round 3 recommended. The model then follows the line, so an edge error passes straight through: edge verification (endpoints, direction, percentage, date) becomes part of the build, and a test with a wrong line must be in the evaluation.
- **Both:** keep both, as round 3 recommended.
- **Not separated:** no change to round 3's recommendation; the mechanism stays open; real ownership data first.

None of these changes B or the demo. This round informs the design only.

## Spend and guard

- **Cap: US$6.00 for model calls in this round.** The guard is round 3's (`scripts/graph3/spend.ts`: `guard`, `paidCall`, `holdRound`, unknown spend), on this round's own ledger in a directory outside the repo. Before every call it prices a worst case (input at 3.5 characters per token plus 10%, output at `max_tokens`) and stops if ledger spend plus that estimate would pass **$5.75**. The margin below $6.00 is about four worst-case calls (one is about $0.065), because the input estimate is a heuristic, not a bound.
- The round reserves its headroom in the shared spend ledger (the local D1 `spend_ledger`) before the first call and settles at its real cost when it ends.
- **Expected:** 12 smoke calls and 360 test calls, about $3.2 at round 3's cost per case.
- If the guard stops the run, the arms alternate within each case, so the stop leaves complete pairs. The analysis then covers only the cases every arm answered, and is marked partial.
- **Order:** this file, committed; the arms and their tests ($0); token matching and the retrieval-only results ($0, free counting calls); the dev smoke; the test run; the analysis ($0).

## Disclosed limits, before the results

- The set, labels and harness are round 3's: synthetic, one author, held out from the extractor's rules but not from its author. This round's author has read round 3's per-case results. The arms are built mechanically from round 3's code; the only new choice is the token rule, fixed above.
- One draw per arm. The reruns give one estimate of draw-to-draw change; there is no pass^k.
- 28 positives: only large differences reach significance. A result that is not significant means "not shown", not "no effect".
- Seven positives turn on "voting units" against equity (R3-027, R3-034 to R3-038, R3-041). The sensitivity check is reported as in round 3.
- The no-line arms keep the graph's unit order, which follows the path: a weak cue that remains.
- The BM25 arms are matched to the graph arm with its line, which gives BM25 more tokens than the no-line arms.
- This is a slice harness: one call, a fixed context, no tools. It is not B's full loop.
