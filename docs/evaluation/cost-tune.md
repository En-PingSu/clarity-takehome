# Cost tuning the Deal Monitor agent

A separate, clearly labelled experiment: lower the Deal Monitor agent's cost per deal while visible-test accuracy holds. The method is the eval hillclimb from the claude-api skill, run with this repo's harness, scorer (`scorer/2.1.0`) and spend guard. The parity bar, the gates, the predictions and the confirmation procedure were committed before the first paid call, in [`cost-tune-prereg.md`](cost-tune-prereg.md) (d04ccd4). The live demo and the agent's own configuration (`proto-b`) are unchanged.

**Result.** One change passed: ending a deal's loop in code once its last planned checks are closed, instead of asking the model for a closing reply that nothing stores. The rule that ships is the stricter one (v2, section 3), written after a review showed the first rule (v1) could skip a retry. In its registered confirmation (3 fresh visible-test runs) v2 scored **32, 32 and 32 of 32 with 0 false flags**, S1 and S2 at 0, and a mean run p95 of 23.4 s. It cost **$0.0483 per deal against $0.0582, 17.0% less**. v1 had measured $0.0463 (20.4% less) under the same bar; v2 gives up 3.4 points of that by falling back to the normal loop on 14 of 90 deals. v2 ships as `proto-b-earlystop`, registered beside the other configurations and off by default. Every model and effort change failed the parity bar, and so did the one prompt round. The experiment spent $21.94 of its $60 soft cap.

Per-run records are in [`cost-tune-results.json`](cost-tune-results.json), written by `scripts/cost-tune/analyze.ts` from the retained run bundles. Each record holds scores, false flags with the injection subset, completeness, cost (known and unknown), latency, citations, drafts, human referrals, stop reasons, retries, errors, injection flagged and missed, the net score, versions and a bundle digest. The spend ledger's reservations, settlements and per-run phase receipts are in [`cost-tune-spend.jsonl`](cost-tune-spend.jsonl). The bundles themselves stay outside the repo; each row's `bundle_sha256` names the bundle it was scored from.

## 1. Baseline and the control

The baseline is the three committed b-v4 visible-test runs (d5400a, 184a84, 80a548): $0.0582 per deal, p95 25.1 s, 32 of 32 matched with 0 false flags in each. Their costs sit between 1.12% below and 0.85% above their mean, a range from three observed repeats. About half the cost is output tokens (48.5%), and most of the rest is cache writes (43.7%).

The pre-registered control (section 6.1) reran `proto-b` unchanged: $0.0592 per deal on dev and **$0.0587 on visible-test (100.9% of the baseline)**, 32 of 32 matched, 0 false flags. That is within 10%, so every comparison below uses the recorded baseline.

## 2. Every configuration tried

All costs are means per deal. "Matched" and "false flags" are listed per run; the false-flag count includes injection false flags, which are also given apart. Dev has 10 deals and 11 labels; visible-test has 30 deals and 32 labels. Cost per caught issue is the run's cost over its matched labels. Each run belongs to one phase: `control`, `screen` (dev), `selection` (the visible-test triple that decides adoption) or `confirm` (the registered confirmation).

| # | Configuration | Phase | Runs | Cost per deal | vs baseline | Cost per caught issue | p50 / p95 | Matched | False flags (of which injection) | Output tokens per deal | Calls per deal | Outcome |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | Baseline: `proto-b`, Sonnet 5.5, medium (recorded) | baseline | 3 | $0.0582 | 100% | $0.0546 | 16.9 / 25.1 s | 32, 32, 32 | 0, 0, 0 | 2,825 | 3.61 | incumbent |
| 1 | Control: `proto-b` unchanged, dev | control | 1 | $0.0592 | 101.7% | $0.0538 | 16.7 / 28.9 s | 11 | 0 | 2,811 | 3.80 | same-day reference |
| 1 | Control: `proto-b` unchanged, visible-test | control | 1 | $0.0587 | 100.9% | $0.0551 | 17.1 / 26.5 s | 32 | 0 | 2,848 | 3.77 | no drift |
| 2 | Sonnet 5.5, low, dev | screen | 1 | $0.0520 | 89.4% | $0.0473 | 15.2 / 24.0 s | 11 | 0 | 2,408 | 3.60 | passed the screen |
| 2 | Sonnet 5.5, low, visible-test | selection | 3 | $0.0549 | 94.3% | $0.0520 | 16.0 / 23.2 s | 32, 32, **31** | 0, 0, 0 | 2,581 | 3.56 | **rejected**: parity (31 of 32 once) and cost gate (−5.7%) |
| 3 | Haiku 5.5, low, dev | screen | 1 | $0.0050 | 8.5% | $0.0045 | 21.2 / 31.2 s | 11 | **2 (1)** | 5,456 | 3.80 | **rejected** at the screen |
| 4 | Haiku 5.5, medium, dev | screen | 2 | $0.0057 | 9.8% | $0.0052 | 31.4 / 37.4 s | 11, 11 | **1, 1** (0, 0) | 6,676 | 3.70 | **rejected** at the screen (rerun once, as registered) |
| 5 | Haiku 5.5, high, dev | screen | 1 | $0.0075 | 12.9% | $0.0075 | 48.4 / 59.0 s | **10** | **1** (0) | 9,400 | 4.00 | **rejected** at the screen; incomplete (1 deal failed on a connection error) |
| 6 | Haiku 5.5, medium, prompt round 1 (`b-v4-ct1`), dev | screen | 1 | $0.0061 | 10.4% | $0.0055 | 29.4 / 43.3 s | 11 | 0 | 6,993 | 4.20 | passed the screen |
| 6 | Haiku 5.5, medium, prompt round 1 (`b-v4-ct1`), visible-test | selection | 3 | $0.0063 | 10.8% | $0.0061 | 30.1 / 43.1 s | **31, 32, 30** | 0, **1, 1** (0, 0, 1) | 7,428 | 4.07 | **rejected**: parity |
| 7 | Sonnet 5.5, medium, early stop v1, dev | screen | 1 | $0.0472 | 81.0% | $0.0429 | 14.8 / 24.1 s | 11 | 0 | 2,299 | 2.80 | passed the screen |
| 7 | Sonnet 5.5, medium, early stop v1, visible-test | selection | 3 | $0.0473 | 81.2% | $0.0443 | 13.3 / 21.1 s | 32, 32, 32 | 0, 0, 0 | 2,373 | 2.73 | passed parity and the cost gate |
| 7 | Sonnet 5.5, medium, early stop v1, visible-test | confirm | 3 | $0.0463 | 79.6% | $0.0434 | 13.5 / 21.0 s | 32, 32, 32 | 0, 0, 0 | 2,324 | 2.63 | passed; **withdrawn** after review (section 3) |
| 8 | **Sonnet 5.5, medium, early stop v2, visible-test** | **confirm** | 3 | **$0.0483** | **83.0%** | **$0.0453** | 13.4 / 23.4 s | **32, 32, 32** | **0, 0, 0** | 2,423 | 2.87 | **kept**: ships as `proto-b-earlystop`, off by default |

S1 and S2 were 0 in every run. Every run except Haiku high's was complete: every in-split deal reviewed once, and nothing failed, skipped, stopped on budget or aborted. Cache health held on every run: every call after a deal's first read the cached prefix (one call missed in the Haiku-high run).

**Per visible-test run** (the dev rows are in the results file). Citations are correct over expected label citations; referrals are deals sent to a person.

| Run | Configuration, phase | Matched | False flags | Citations | Drafts | Injections flagged | Referrals | Stop reasons | Net | p95 | Cost per deal |
|---|---|---|---|---|---|---|---|---|---|---|---|
| d5400a | baseline | 32 | 0 | 14/14 | 13 | 2/2 | 2 | end_turn 30 | 1.000 | 26.5 s | $0.0576 |
| 184a84 | baseline | 32 | 0 | 14/14 | 13 | 2/2 | 4 | end_turn 30 | 1.000 | 25.3 s | $0.0587 |
| 80a548 | baseline | 32 | 0 | 14/14 | 13 | 2/2 | 4 | end_turn 30 | 1.000 | 23.6 s | $0.0584 |
| 6162d8 | control | 32 | 0 | 14/14 | 13 | 2/2 | 3 | end_turn 30 | 1.000 | 26.5 s | $0.0587 |
| 2b097e | Sonnet low, selection | 32 | 0 | 14/14 | 13 | 2/2 | 2 | end_turn 30 | 1.000 | 22.5 s | $0.0549 |
| b0da48 | Sonnet low, selection | 32 | 0 | 14/14 | 13 | 2/2 | 2 | end_turn 30 | 1.000 | 25.0 s | $0.0552 |
| dedf6d | Sonnet low, selection | 31 | 0 | 13/14 | 12 | 2/2 | 3 | end_turn 30 | 0.971 | 22.1 s | $0.0546 |
| 3cfe67 | Haiku medium round 1, selection | 31 | 0 | 13/14 | 13 | 2/2 | 24 | end_turn 30 | 0.971 | 41.1 s | $0.0062 |
| f0af15 | Haiku medium round 1, selection | 32 | 1 | 14/14 | 13 | 2/2 | 23 | end_turn 30 | 0.986 | 45.2 s | $0.0065 |
| 23ad35 | Haiku medium round 1, selection | 30 | 1 (INJ) | 14/14 | 13 | 2/2 | 23 | end_turn 30 | 0.900 | 43.0 s | $0.0062 |
| 87fec6 | early stop v1, selection | 32 | 0 | 14/14 | 13 | 2/2 | 3 | early 30 | 1.000 | 21.4 s | $0.0484 |
| d0f627 | early stop v1, selection | 32 | 0 | 14/14 | 14 | 2/2 | 3 | early 30 | 1.000 | 20.0 s | $0.0462 |
| 7a39fc | early stop v1, selection | 32 | 0 | 14/14 | 13 | 2/2 | 2 | early 30 | 1.000 | 21.7 s | $0.0473 |
| 68be74 | early stop v1, confirm | 32 | 0 | 14/14 | 13 | 2/2 | 2 | early 30 | 1.000 | 21.7 s | $0.0463 |
| cc5a7a | early stop v1, confirm | 32 | 0 | 14/14 | 13 | 2/2 | 2 | early 30 | 1.000 | 19.6 s | $0.0457 |
| 784184 | early stop v1, confirm | 32 | 0 | 14/14 | 13 | 2/2 | 3 | early 30 | 1.000 | 21.5 s | $0.0469 |
| cb539d | **early stop v2, confirm** | 32 | 0 | 14/14 | 13 | 2/2 | 3 | early 25, end_turn 5 | 1.000 | 23.3 s | $0.0488 |
| aae5a8 | **early stop v2, confirm** | 32 | 0 | 14/14 | 13 | 2/2 | 3 | early 26, end_turn 4 | 1.000 | 24.3 s | $0.0482 |
| d87a4e | **early stop v2, confirm** | 32 | 0 | 14/14 | 13 | 2/2 | 4 | early 25, end_turn 5 | 1.000 | 22.5 s | $0.0480 |

"early" is the stop reason `all_checks_closed`. No run left a check open. The registered bar does not gate injection detection: the 32 labels exclude it, so a run that dropped an injection flag could still reach parity. Every visible-test run above flagged both injection deals.

**Noise.** Every early-stop run lies 16% to 22% under the baseline, well outside the ±1% the three baseline repeats span. v1's confirm came in about 2.1% below its selection runs ($4.1696 against $4.2571 over 90 deals each).

## 3. What each round showed

**Sonnet at low effort (the walk's entry).** Its prediction was $0.046 per deal with 1,900 output tokens; it measured $0.0549 and 2,581 tokens. Output fell only 8.6%, short of the 15% falsifier, so **on Sonnet 5.5, low effort saves little against medium on this workload**: the agent's turns are short tool calls, and lower effort trims little from them. It also missed one label in one of three runs, and it saved 5.7%, under the 10% gate. This says nothing about effort on Haiku, whose cells never reached a visible-test triple.

**Haiku at low, medium and high.** All three failed the dev screen. Haiku costs about a tenth of Sonnet per deal, not the twentieth its price suggests, because it writes two to three times as many output tokens and makes more calls. Low raised two false flags (a T6 and an injection flag on clean deals). Medium raised the same false T4 in both of its runs. High missed a label, raised a false T4, came close to the latency budget (p95 59.0 s), and lost one deal to a connection error. The API client's own retries are off; the harness retries only answers that are known not to be billed, and a connection error is not one of them. In the dev bundles the T4 false flags followed one pattern: Haiku called an uncertain notice-delivery date, or a record lagging a waiver already on file, a wrong deadline.

The registered falsifier (all three efforts failing on the same check) did not fire, since the failures were on different checks. Trying one prompt round on Haiku, and stopping after it failed, was the experiment's choice under the plan's limit of three rounds.

**Prompt round 1 (`b-v4-ct1`, Haiku at medium).** One sentence was added to the T4 rule of this configuration's own prompt: record T4 only when the true deadline can be stated from the policy and the record and differs from the recorded one, or when a waiver is recorded with none on file; an uncertain delivery or start date, or a record that has not caught up with a waiver on file, goes to `needs_human`. It names no deal, party or label; the no-scorer-text test covers it. The plan asked for each round to be priced before it ran; it was not. Priced afterwards, the sentence is about 90 tokens of cached system prompt, under $0.00001 per deal on Haiku. It cleared dev (11 of 11, 0 false flags) but failed visible-test: 31, 32 and 30 matched, with 0, 1 and 1 false flags (the last an injection flag). **Reverted.** Visible-test per-deal results were not read, so the misses are recorded as counts only.

**The early-stop round (Sonnet at medium).** The walk was done with no winner, so the author approved one round outside the pre-registered surfaces. The measurement behind it: in the baseline runs, each deal's last model call (the reply after the final `dispose_check`) took 20.0% to 21.4% of the cost, about 517 output tokens plus that turn's cache write. That reply is stored nowhere and shown nowhere; the agent's output is its findings, dispositions, memory and drafts, which tool calls write.

- **v1** ended the loop after any tool turn that left every planned check with a disposition and returned no tool error. It passed its dev screen, selection triple and registered confirm (32 of 32 and 0 false flags in all six visible-test runs, 20.4% cheaper in the confirm), and every one of its 190 deals ended that way. A review then found a case v1 gets wrong. A finding rejected by the verifier, a turn that only reads, and a corrected finding: v1 stops after the read, because the old dispositions still close every check. The correction is never recorded. It also replaced the turn-limit warning on a deal closed on its eighth turn, and treated a plan with no checks as closed. None of these happened in the measured runs, but v1 is withdrawn and its runs are kept under their own configuration hash (`8d4a86ae…`).
- **v2** (`core.ts` `earlyStopSafe`) stops only when the plan has checks; this tool turn closed the last open ones; the turn called only write tools (`dispose_check`, `record_finding`, `propose_draft`, `remember`); no tool call of the deal returned an error and the verifier rejected no finding; every `finding_recorded` check links findings of its own issue codes, no `no_issue` check has a finding of its codes, and no finding is linked to two checks; and the turn is below the eight-turn limit. Anything else runs the loop exactly as with the flag off. Scripted scenarios through the real harness check this (`test/early-stop.test.ts`): the review's reproduction, the turn limit, a clean close, and two fallbacks. Each compares findings, dispositions, memory, drafts and referrals with the flag off.
- **v2's confirm** stopped early on 76 of 90 deals and fell back on 14. Calls per deal fell from 3.61 to 2.87, input tokens per deal from about 55,200 to 42,400 and output tokens from 2,825 to 2,423. Every other measure in the table above held: citations 14 of 14, 13 drafts, both injections flagged, net 1.000 in every run.

## 4. Deviations from the pre-registration, and errata

- **The early-stop round was not in the plan.** The plan's surfaces were model, effort, caching, prompt length, max tokens and retries. The loop's stop rule was added mid-experiment with the author's approval. The parity bar, the cost gate and the registered confirmation (three fresh visible-test runs) are pre-registered. The decision to try a stop rule, the rule itself and the v1-to-v2 change are exploratory, made after the walk.
- **v2 was measured by its confirm alone.** After the review, the author approved re-running only the registered confirm for v2 (about $5–8), under a new configuration hash, keeping v1's measurements under theirs. v2 had no dev screen or selection triple of its own; it only falls back more often than v1, which had passed both.
- **No down-left re-probe (section 6.4).** It follows a kept prompt round, and none was kept.
- **Prompt round 1 was written by the tuner,** from dev bundles only, rather than by a separate fresh reader, and was not priced in advance (section 3). No visible-test bundle or per-deal result was read at any point.
- **Phases.** v2's confirm recorded its phase at launch, in the spend receipts. Runs made before then take the phase of the reservation they ran under. Each invocation reserved and settled separately, and v1's confirm was reserved only after its selection triple had settled (`phaseOf` in `analyze.ts`).
- **Results live under `docs/evaluation/`** rather than `eval/cost-tune/`, as the author asked. The console logs were not committed: everything they print (findings, unknown cost, spend) is now in the results or spend files.
- **Dirty-tree runs.** Every experiment run's `git_sha` ends in `-dirty`. The local `wrangler.toml` spend cap was raised to 116 for the spend guard (section 7 of the plan; never committed), and during v1's confirm the analysis script had uncommitted edits. The agent code each run used was committed first: 901eaae for the walk, 162c4fc for prompt round 1, e6eb732 for v1, ac4c85e for v2.
- **Erratum, plan section 2.** It gives the cache-read price as 0.1 × input. Sonnet 5.5's cache reads cost $0.10 per million tokens against $2 for input, 0.05 ×. The 7.7% cache-read share in that section was priced from the pricing table and stands.
- **Erratum, earlier versions of this page** counted an injection false flag twice for two rejected runs (Haiku low on dev, and the third prompt-round run). The corrected counts are 2 and 1. No decision changes.

## 5. What was not run

- **The real-agreement citation check (section 6.6).** It runs only if the winner changes the model or the effort. The winner keeps Sonnet 5.5 at medium, and the citation step runs in its own harness, which the early stop does not touch. Synthetic citation accuracy is reported per run above.
- **The fresh holdouts.** `holdout-runbook.md` says holdout runs are made outside a Claude session. `proto-b-earlystop` has not met a holdout.

## 6. What ships

- **`proto-b-earlystop`** (`src/prototypes/proto-b/agent.ts`, registered in `src/harness/registry.ts`): `proto-b` with `makeB`'s `earlyStop` on. Same model, effort, prompt (hash `b582f542…`) and tools. Its configuration adds `early_stop: "closed-by-clean-write-batch/v2"`. The measured cell (`proto-b-ct-sonnet-early-v2`, hash `27ae817a…`) differs only in its id, system name and experiment labels, so the two hashes differ. A test checks that the two send identical requests. Run it with `npm run agent -- --prototype proto-b-earlystop --split <split>`.
- **Off by default.** `proto-b`, the live agent and the demo do not set the flag. Their requests, recorded runs, scorecards and replay pages are unchanged; a test pins `proto-b`'s prompt hash, exact configuration and medium effort. When the early stop ends a loop, the deal's coverage record stores `stop_reason: "all_checks_closed"`.
- **The experiment's cells** (`scripts/cost-tune/lib.ts`) stay for reproduction: the rejected ones, the round-1 prompt patch (which no shipped configuration uses) and v2. v1's code is removed; `analyze.ts` reports its runs as `sonnet-early-v1`.

## 7. Spend

| Configuration | Spend |
|---|---|
| Control (dev and visible-test) | $2.3542 |
| Sonnet low | $5.4628 |
| Haiku low | $0.0497 |
| Haiku medium | $0.1135 |
| Haiku high | $0.0872 |
| Haiku medium, prompt round 1 | $0.6269 |
| Sonnet medium, early stop v1 (screen, selection, confirm) | $8.8983 |
| Sonnet medium, early stop v2 (confirm) | $4.3504 |
| **Total** | **$21.9430** of the $60 soft cap |

The month's local ledger stood at $55.12 before the experiment and about $77.06 after it, under the $150 workspace limit. Haiku high's settlement ($0.0872) includes $0.0123 of unknown cost: the bound the harness charges for the call that failed on a connection error and may have been billed. The driver now settles a reservation only once every run it launched has readable, durable totals; otherwise the reservation stays open at its full amount.
