# Cost tuning the Deal Monitor agent

A separate, clearly labelled experiment: lower the Deal Monitor agent's cost per deal while visible-test accuracy holds. The method is the eval hillclimb from the claude-api skill, run with this repo's harness, scorer (`scorer/2.1.0`) and spend guard. The plan, the parity bar, the gates and the predictions were committed before the first paid call, in [`cost-tune-prereg.md`](cost-tune-prereg.md) (d04ccd4). The live demo and the agent's own configuration (`proto-b`) are unchanged.

**Result.** One change passed: ending each deal's loop in code once every planned check is closed, instead of asking the model for a closing reply that nothing stores. In the registered confirm (3 fresh visible-test runs after selection) it scored **32, 32 and 32 of 32 with 0 false flags**, S1 and S2 at 0, and p95 21.0 s. It cost **$0.0463 per deal against $0.0582, 20.4% less**. It ships as `proto-b-earlystop`, registered beside the other configurations and off by default. Every model and effort change failed the parity bar, and so did the one prompt round. The experiment spent $17.59 of its $60 soft cap.

Per-run records (scores, false-flag counts, cost, latency, token and cache telemetry) are in [`cost-tune-results.json`](cost-tune-results.json), written by `scripts/cost-tune/analyze.ts`. The spend ledger's reservations and settlements are in [`cost-tune-spend.jsonl`](cost-tune-spend.jsonl). The run bundles stay outside the repo.

## 1. Baseline and the control

The baseline is the three committed b-v4 visible-test runs (d5400a, 184a84, 80a548): $0.0582 per deal (±1.0% across the three), p95 25.1 s, 32 of 32 matched with 0 false flags in each. About half the cost is output tokens (48.5%), and most of the rest is cache writes (43.7%).

The pre-registered control (section 6.1) reran `proto-b` unchanged: $0.0592 per deal on dev and **$0.0587 on visible-test (100.9% of the baseline)**, 32 of 32 matched, 0 false flags. That is within 10%, so every comparison below uses the recorded baseline.

## 2. Every configuration tried

All costs are means per deal. "Matched" and "false flags" are listed per run. Dev has 10 deals and 11 labels; visible-test has 30 deals and 32 labels. Cost per caught issue is the run's cost over its matched labels.

| # | Configuration | Split | Runs | Cost per deal | vs baseline | Cost per caught issue | p50 / p95 | Matched | False flags | Output tokens per deal | Calls per deal | Outcome |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | Baseline: `proto-b`, Sonnet 5.5, medium (recorded) | visible-test | 3 | $0.0582 | 100% | $0.0546 | 16.9 / 25.1 s | 32, 32, 32 | 0, 0, 0 | 2,825 | 3.61 | incumbent |
| 1 | Control: `proto-b` unchanged | dev | 1 | $0.0592 | 101.7% | $0.0538 | 16.7 / 28.9 s | 11 | 0 | 2,811 | 3.80 | same-day reference |
| 1 | Control: `proto-b` unchanged | visible-test | 1 | $0.0587 | 100.9% | $0.0551 | 17.1 / 26.5 s | 32 | 0 | 2,848 | 3.77 | no drift |
| 2 | Sonnet 5.5, low | dev | 1 | $0.0520 | 89.4% | $0.0473 | 15.2 / 24.0 s | 11 | 0 | 2,408 | 3.60 | passed the screen |
| 2 | Sonnet 5.5, low | visible-test | 3 | $0.0549 | 94.3% | $0.0520 | 16.0 / 23.2 s | 32, 32, **31** | 0, 0, 0 | 2,581 | 3.56 | **rejected**: parity (31 of 32 once) and cost gate (−5.7%) |
| 3 | Haiku 5.5, low | dev | 1 | $0.0050 | 8.5% | $0.0045 | 21.2 / 31.2 s | 11 | **3** | 5,456 | 3.80 | **rejected** at the screen |
| 4 | Haiku 5.5, medium | dev | 2 | $0.0057 | 9.8% | $0.0052 | 31.4 / 37.4 s | 11, 11 | **1, 1** | 6,676 | 3.70 | **rejected** at the screen (rerun once, as registered) |
| 5 | Haiku 5.5, high | dev | 1 | $0.0075 | 12.9% | $0.0075 | 48.4 / 59.0 s | **10** | **1** | 9,400 | 4.00 | **rejected** at the screen; 1 deal failed (connection error) |
| 6 | Haiku 5.5, medium, prompt round 1 (`b-v4-ct1`) | dev | 1 | $0.0061 | 10.4% | $0.0055 | 29.4 / 43.3 s | 11 | 0 | 6,993 | 4.20 | passed the screen |
| 6 | Haiku 5.5, medium, prompt round 1 (`b-v4-ct1`) | visible-test | 3 | $0.0063 | 10.8% | $0.0061 | 30.1 / 43.1 s | **31, 32, 30** | 0, **1, 2** | 7,428 | 4.07 | **rejected**: parity |
| 7 | Sonnet 5.5, medium, early stop | dev | 1 | $0.0472 | 81.0% | $0.0429 | 14.8 / 24.1 s | 11 | 0 | 2,299 | 2.80 | passed the screen |
| 7 | Sonnet 5.5, medium, early stop (selection) | visible-test | 3 | $0.0473 | 81.2% | $0.0443 | 13.3 / 21.1 s | 32, 32, 32 | 0, 0, 0 | 2,373 | 2.73 | passed parity and the cost gate |
| 7 | **Sonnet 5.5, medium, early stop (registered confirm)** | visible-test | 3 | **$0.0463** | **79.6%** | **$0.0434** | 13.5 / 21.0 s | **32, 32, 32** | **0, 0, 0** | 2,324 | 2.63 | **kept**: ships as `proto-b-earlystop`, off by default |

S1 and S2 were 0 in every run. Cache health held on every run: every call after a deal's first read the cached prefix (one call missed in the Haiku-high run).

Per run (visible-test; the dev rows are in the results file):

| Run | Configuration | Matched | False flags | p95 | Cost | Cost per deal |
|---|---|---|---|---|---|---|
| 6162d8 | control | 32 | 0 | 26.5 s | $1.7620 | $0.0587 |
| 2b097e | Sonnet low | 32 | 0 | 22.5 s | $1.6476 | $0.0549 |
| b0da48 | Sonnet low | 32 | 0 | 25.0 s | $1.6569 | $0.0552 |
| dedf6d | Sonnet low | 31 | 0 | 22.1 s | $1.6379 | $0.0546 |
| 3cfe67 | Haiku medium, round 1 | 31 | 0 | 41.1 s | $0.1859 | $0.0062 |
| f0af15 | Haiku medium, round 1 | 32 | 1 | 45.2 s | $0.1948 | $0.0065 |
| 23ad35 | Haiku medium, round 1 | 30 | 2 | 43.0 s | $0.1854 | $0.0062 |
| 87fec6 | early stop | 32 | 0 | 21.4 s | $1.4507 | $0.0484 |
| d0f627 | early stop | 32 | 0 | 20.0 s | $1.3875 | $0.0463 |
| 7a39fc | early stop | 32 | 0 | 21.7 s | $1.4189 | $0.0473 |
| 68be74 | early stop, confirm | 32 | 0 | 21.7 s | $1.3902 | $0.0463 |
| cc5a7a | early stop, confirm | 32 | 0 | 19.6 s | $1.3722 | $0.0457 |
| 784184 | early stop, confirm | 32 | 0 | 21.5 s | $1.4072 | $0.0469 |

**Noise.** The three baseline runs span ±1.0% in cost. The six early-stop runs span $0.0457 to $0.0484 per deal, all 17% to 21% under the baseline, far outside the baseline's ±1.0% spread. The confirm's mean ($0.0463) sits within 2% of the selection runs' ($0.0473).

## 3. What each round showed

**Sonnet at low effort (the walk's entry).** Its prediction was $0.046 per deal with 1,900 output tokens; it measured $0.0549 and 2,581 tokens. Output fell only 8.6%, short of the 15% falsifier, so **effort is a dead dial on this workload**: the agent's turns are short tool calls, and lower effort trims little from them. It also missed one label in one of three runs, and it saved 5.7%, under the 10% gate.

**Haiku at low, medium and high.** All three failed the dev screen on false flags. Haiku is about a tenth of the cost per deal, not the twentieth its price suggests, because it writes two to three times as many output tokens and makes more calls. Low raised a T6 and an injection flag on clean deals. Medium raised the same false T4 in both of its runs. High missed a label, raised a false T4 and came close to the latency budget (p95 59.0 s), and one deal failed on a connection error (runs use no automatic retry). In the dev bundles the T4 false flags followed one pattern: Haiku called an uncertain notice-delivery date, or a record lagging a waiver already on file, a wrong deadline. The registered falsifier allowed one prompt round.

**Prompt round 1 (`b-v4-ct1`, Haiku at medium).** One sentence was added to the T4 rule of this configuration's own prompt: record T4 only when the true deadline can be stated from the policy and the record and differs from the recorded one, or when a waiver is recorded with none on file; an uncertain delivery or start date, or a record that has not caught up with a waiver on file, goes to `needs_human`. It names no deal, party or label; the no-scorer-text test covers it. It cleared dev (11 of 11, 0 false flags) but failed visible-test: 31, 32 and 30 matched, with 0, 1 and 2 false flags. **Reverted.** Visible-test per-deal results were not read, so the misses are recorded as counts only. The falsifier allowed one round, so no second Haiku round was run.

**The early-stop round (Sonnet at medium).** The walk was done with no winner, so the author approved one round outside the pre-registered surfaces. The measurement behind it: in the baseline runs, each deal's last model call (the reply after the final `dispose_check`) took 20.0% to 21.4% of the cost, about 517 output tokens plus that turn's cache write. That reply is stored nowhere and shown nowhere; the agent's output is its findings and dispositions, which are written by tool calls. The change ends the loop in code after a tool turn that leaves every planned check with a disposition and returns no tool error. If a check is still open, the loop goes on as before, including the one nudge. In all 190 early-stop deals the loop ended this way. The mechanism shows in the telemetry: calls per deal fell from 3.61 to 2.63 and input tokens per deal fell by about a third. Output tokens per deal fell from 2,825 to 2,324, roughly the closing reply's 500.

## 4. Deviations from the pre-registration

- **The early-stop round was not in the plan.** The plan's surfaces were model, effort, caching, prompt length, max tokens and retries. The loop's stop rule was added mid-experiment with the author's approval and run under the same parity bar, dev screen, selection triple and registered confirm.
- **No down-left re-probe (section 6.4).** It follows a kept prompt round. The cells down-left of the early-stop point are Sonnet at low and Haiku at medium, both of which had already failed parity, so the round went straight to the confirm.
- **Prompt round 1 was written by the tuner,** from dev bundles only, rather than by a separate fresh reader. No visible-test bundle or per-deal result was read at any point; visible-test is recorded as counts only.
- **Results live under `docs/evaluation/`** (`cost-tune-results.json`, `cost-tune-spend.jsonl`) rather than `eval/cost-tune/`, as the author asked. The console logs were not committed; every number they print is in the results file.
- **Dirty-tree runs.** Every experiment run's `git_sha` ends in `-dirty`. The local `wrangler.toml` spend cap was raised to 116 for the spend guard (section 7 of the plan; never committed), and during the confirm the analysis script had uncommitted edits. The agent code each run used was committed first: 901eaae for the walk, 162c4fc for prompt round 1, e6eb732 for the early-stop round.

## 5. What was not run

- **The real-agreement citation check (section 6.6).** It runs only if the winner changes the model or the effort. The winner keeps Sonnet 5.5 at medium, and the citation step runs in its own harness, which the early stop does not touch.
- **The fresh holdouts.** `holdout-runbook.md` says holdout runs are made outside a Claude session. `proto-b-earlystop` has not met a holdout.

## 6. What ships

- **`proto-b-earlystop`** (`src/prototypes/proto-b/agent.ts`, registered in `src/harness/registry.ts`): `proto-b` with `makeB`'s `earlyStop` on. Same model, effort, prompt (hash `b582f542…`) and tools; its configuration adds `early_stop: "all_checks_closed"`, so it has its own configuration hash. Run it with `npm run agent -- --prototype proto-b-earlystop --split <split>`.
- **Off by default.** `proto-b`, the live agent and the demo do not set the flag. Their requests, recorded runs, scorecards and replay pages are unchanged; a test pins `proto-b`'s prompt hash, exact configuration and medium effort. The deal's coverage record stores `stop_reason: "all_checks_closed"` when the early stop ends a loop.
- **The experiment's cells** (`scripts/cost-tune/lib.ts`) stay for reproduction. They include the rejected ones and the round-1 prompt patch, which no shipped configuration uses.

## 7. Spend

| Configuration | Spend |
|---|---|
| Control (dev and visible-test) | $2.3542 |
| Sonnet low | $5.4628 |
| Haiku low | $0.0497 |
| Haiku medium | $0.1135 |
| Haiku high | $0.0872 |
| Haiku medium, prompt round 1 | $0.6269 |
| Sonnet medium, early stop (dev, selection, confirm) | $8.8983 |
| **Total** | **$17.5926** of the $60 soft cap |

The early-stop round cost $8.90 of the about $12 approved for it. The month's local ledger stood at $55.12 before the experiment and about $72.71 after it, under the $150 workspace limit. Haiku high's ledger settlement ($0.0872) is $0.0123 above the cost of its logged model calls ($0.0749); the deal that failed on a connection error is the likely source.
