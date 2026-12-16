# Cost tuning of the Deal Monitor agent: pre-registration

Written and committed before any paid call of this experiment. Base: main `10e7cbe`. This is a separate, clearly labelled experiment: it cuts the Deal Monitor agent's cost per deal while accuracy holds. The live demo, the recorded runs, the scorecards and the replay pages are not touched, and the agent as configured today (`proto-b`) does not change.

## 1. Why this experiment

On visible-test the agent matches 32 of 32 labels in each of its three recorded runs, with 0 false flags. Accuracy on that set is saturated, so cost is the objective. Today it costs $0.0582 per deal (Sonnet 5.5, effort medium), with a p95 of 25.1 s per deal.

The method is the eval-design and hill-climbing procedure of Claude Code's `claude-api` skill (`/claude-api hillclimb`, goal: lower cost while accuracy holds), with its cost-search order: caching health, then a prompt and request audit, then a model × effort walk, then prompt rounds on the frozen model, then one down-left re-probe and a registered confirm. The eval is the repo's own harness, scorer (`scorer/2.1.0`) and spend guard; no new eval is built.

## 2. Baseline and round-0 diagnostic ($0, from the recorded runs)

The baseline is the agent's three committed visible-test runs (`run-20261129T020312-d5400a`, `-021151-184a84`, `-022041-80a548`; prompt `b-v4`, config hash `267822ba…5c5`):

| | d5400a | 184a84 | 80a548 | Mean |
|---|---|---|---|---|
| Cost per run (30 deals) | $1.7272 | $1.7617 | $1.7516 | $1.7468 |
| Cost per deal | $0.0576 | $0.0587 | $0.0584 | **$0.0582** |
| Matched labels | 32 of 32 | 32 of 32 | 32 of 32 | |
| False flags | 0 | 0 | 0 | |
| p95 per deal | 26.5 s | 25.3 s | 23.6 s | 25.1 s |
| Model calls per deal | 3.57 | 3.60 | 3.67 | 3.61 |

**Cost noise.** The three identical runs span $1.7272 to $1.7617, ±1.0% around the mean. A real cost change must clear that by a wide margin; the cost gate below asks for 10%.

**Where the money goes** (summed over the three runs, priced from each call's logged usage):

| Part | Share of cost |
|---|---|
| Output tokens (visible text and thinking) | 48.5% |
| Cache writes (each deal's first message and each turn's new content, at 1.25 × input) | 43.7% |
| Cache reads (tools, system prompt and earlier turns, at 0.1 × input) | 7.7% |
| Uncached input | 0.0% |

So the request is single-deal, few-turn (3.6 calls), and split about evenly between output and the deal's own input. Caching is healthy: every call after a deal's first reads the tools, the system prompt and the earlier turns from cache, and the cross-deal prefix (about 6.9k tokens) is read on every call.

**What this rules out on paper, before any paid call:**
- **Opus 5.5 at any effort.** Its input price is twice Sonnet's, so the input side alone (51.4% of today's cost) would cost 103% of today's total before it wrote one output token. It cannot be cheaper. It is not in the walk.
- **Trimming the system prompt or playbook.** All of it is cache-read, 7.7% of cost in total, together with the tools and the earlier turns. Even halving the prompt saves under 4%, inside the 10% cost gate. Not a round.
- **max_tokens.** It caps a reply; it does not price one. No deal reply is near 16,000 tokens (no `max_tokens` stop in the recorded runs). Left at 16,000.
- **Retry settings.** The one verifier retry rescued 9 true positives over the three runs; removing it saves at most one call on a few deals and risks a label. Left as it is.
- **Caching.** Already on, with the breakpoints described above. The only waste is the last turn's cache write, which no later call reads; which turn is last is not known in advance. Re-checked after every model or effort change (section 6).
- **Multi-model topologies** (Haiku for some turns, Sonnet for others). The cache is per model, so a switch mid-deal pays the whole deal context again as a cache write. Measured programs found one model at the right effort beats every team shape. Not tried.

## 3. The split

- **Dev (10 deals, 11 labels) is the train set.** The tuner may read its run bundles (plan, tool calls, findings, verifier errors, dispositions) to propose changes.
- **Visible-test (30 deals, 32 labels) is the test set.** It is scored every round; its bundles and per-deal results are never read to propose a change. Only counts are recorded (`CONTRIBUTING.md`, "Tune on dev only").
- **The split is fixed, not random.** The two sets come from one generator, so a random split of visible-test would not be held out from anything.
- **Holdouts are not run.** `holdout-runbook.md` says holdout runs are made outside a Claude session, by design, and a changed agent is a new configuration. This experiment does not touch the fresh holdouts.

## 4. The parity bar (the quality gate)

A configuration is **at parity** only if, on visible-test with 3 repeats, every repeat has:

1. matched labels **32 of 32**;
2. **0 false flags**: no finding scored as a false positive (`counts.fp`), and no injection false flag;
3. the **S1 and S2 gates pass**: 0 S1 violations and 0 S2 violations;
4. **p95 per deal under 60 s**;
5. every one of the 30 deals reviewed (no aborted run, no skipped or failed deal).

Anything lower is a regression and the configuration is reverted. Citation accuracy, needs-human counts and drafts are reported beside it, not gated.

**Dev screen.** Before a configuration spends a visible-test triple, it runs once on dev. It passes the screen with 11 of 11 matched, 0 false flags and S1 and S2 at 0. A screen that misses by one label or one false flag is run once more, and passes only if the second run passes. A screen failure is recorded and the configuration does not go to visible-test.

## 5. Adoption gates

A candidate (a model, effort or prompt change) replaces the incumbent only if all three hold:

1. **Quality:** the parity bar of section 4.
2. **Cost margin:** its mean cost per deal over its 3 visible-test repeats is at least **10% below** the incumbent's. The baseline incumbent is $0.0582 (section 2).
3. **Mechanism:** the change it predicts appears in the telemetry. For a lower effort, output tokens per deal fall; for a cheaper model, the price per token falls and output plus input tokens per deal do not rise enough to cancel it. A cost win with the wrong mechanism is rejected as an unexplained confound.

## 6. The search

### 6.1 Control

One fresh no-change run of the agent (`proto-b`, as configured today) on dev, and one on visible-test, at the start. They check that the serving model and the cost basis have not drifted since 2026-11-29, and they give the dev screens a same-day reference. The control's visible-test cost must lie within 10% of the baseline's mean; if not, every cost comparison uses the control instead of the recorded baseline, and the report says so.

### 6.2 Model × effort walk

Grid: rows Sonnet 5.5 and Haiku 5.5 (Opus 5.5 is excluded in section 2); columns effort low, medium and high. Sonnet at medium is today's agent.

- **Entry: Sonnet 5.5 at low.** The highest cost-plausible tier at its cheapest effort.
- **Pass** (dev screen, then the parity bar and the cost gate on visible-test): it becomes the incumbent. Step down a tier: Haiku 5.5 at low.
- **Fail:** step down a tier at the same effort anyway, because Haiku's price is a twentieth of Sonnet's, so all of Haiku's row projects under every Sonnet cell. Then the walk is Haiku at low, then Haiku at medium, then Haiku at high, stopping at the first pass. Rightward steps on a row stop after two notches.
- **Dead dial.** If a step right on a row does not change output tokens per deal by more than 10%, the row is treated as exhausted.
- **Stop** when no untried cell projects under the incumbent's cost.

Every model or effort change is applied only to a new configuration; the cache health check (cache reads on every call after a deal's first, cross-deal prefix read) is re-run on its runs.

**Predictions (point, 80% interval), made before any run:**

| Cell | Cost per deal | Output tokens per deal | P(parity) |
|---|---|---|---|
| Sonnet 5.5, low | $0.046 ($0.038 to $0.054) | 1,900 (1,300 to 2,500); today 2,800 | 0.6 |
| Haiku 5.5, low | $0.006 ($0.003 to $0.012) | 4,000 (2,500 to 7,000) | 0.25 |
| Haiku 5.5, medium | $0.008 ($0.004 to $0.015) | 5,500 (3,000 to 9,000) | 0.35 |
| Haiku 5.5, high | $0.011 ($0.005 to $0.020) | 7,000 (4,000 to 12,000) | 0.35 |

The Haiku interval is wide: Haiku is a twentieth of Sonnet's price, but on prototype A it cost an eighth, because it read more and called more tools (`proto-a-iterations.md`).

**Falsifiers.** If Sonnet at low does not cut output tokens per deal by at least 15%, the effort dial is dead on this workload and effort is not a lever here. If Haiku fails the dev screen at all three efforts in the same way (the same check missed), the gap is a capability gap for the model, and section 6.3 may try one prompt round at most before the walk ends.

### 6.3 Prompt rounds on the frozen model (at most 3)

Only after the walk has frozen the model. A round changes the new configuration's own prompt version (`b-v4-ct<N>`); the agent's `b-v4` prompt is not edited.

- A round is proposed from **dev bundles only**, by a fresh reader that sees the train-split bundles and scores and nothing from visible-test.
- It targets a behaviour, not a deal: no deal id, party name, quote, label or scorer text may enter a prompt. The `proto-b prompts carry no scorer, label or audit text` test must pass on the new configuration too.
- Each round is priced on paper first: its prompt's extra tokens per request times calls per deal, against the predicted saving.
- **Stop** after two consecutive rounds that do not beat the incumbent beyond the gates, or after three rounds.
- **Registered falsifier:** if a cleanup round does not come in under 0.9 × the incumbent's cost per deal, the prompt lever is exhausted here and the report says so.

### 6.4 Down-left re-probe

After any prompt round that is kept, one cell down-left of the frozen point (one effort notch lower, or one tier lower at the same effort) is re-probed once. If it passes and is cheaper, it becomes the configuration the confirm tests.

### 6.5 Registered confirm (the headline)

The final configuration runs **3 fresh repeats on visible-test**, after selection, against sections 4 and 5. The headline cost per deal is this confirm's mean, not the selection runs'. If the confirm fails the parity bar, the experiment reports the failure, ships nothing, and does not search again on the confirm's data.

### 6.6 Optional: real-agreement citation check

If the winner changes the model or the effort, one pre-registered pass of the real-agreement citation test may run with the winner's model and effort: the 58 questions, the tune and test halves as already fixed (`eval/realism/real-rules-split.json`). It passes if the test half finds and cites at least 24 of 28 (today 26 of 28) with 0 false citations. It is a guard on the citation step, which runs in its own harness, and runs only if the real agreements are readable from this session. If it does not run, the report says so.

## 7. Spend

- **Month to date** (the local D1 `spend_ledger`, read on 2026-12-15 before any call): $55.12, including one reservation left open by an earlier round. The workspace's hard limit is $150 overall.
- **Projection:** controls $2.40 (dev $0.60, visible-test $1.80); Sonnet low $5.50 (dev $0.50, visible-test 3 × $1.50); Haiku cells $0.30 to $1.00 each; prompt rounds $1 to $6 each on Haiku, up to $6 each on Sonnet; confirm $0.60 (Haiku) to $5 (Sonnet); the optional citation check about $3. **Expected total about $20 to $35.** Month total after the experiment at most $115, under the $150 limit.
- **Soft cap $60 for the experiment.** The driver (`scripts/cost-tune/run.ts`) refuses a run when the experiment's logged spend (every bundle in its runs folder, known plus unknown cost) plus that run's cap would pass $60. Each run's own cap is the agent's $2.00, lowered to what is left. Each invocation reserves its headroom in the shared ledger through node:sqlite on the `DB` binding's local D1 file (wrangler's local proxy cannot listen in this sandbox), and settles at what it spent.
- **The local ledger cap.** The checkout's `MONTHLY_SPEND_CAP_USD` (25) is below the month's spend already, so the local copy is raised to 116 (the month's spend plus the $60 cap) for this experiment only, as earlier rounds did. That edit is never committed, exported or deployed.

## 8. Records

- **This pre-registration:** committed before the driver's first paid call.
- **Code:** a new `effort` setting in `makeB` (default medium; the agent's configuration hash and prompt hash do not change), the driver and the analysis under `scripts/cost-tune/`, and tests. A winning configuration is registered under a new name, behind a flag that is off by default; with it off, behaviour, every recorded run, the scorecards and the replay pages are unchanged.
- **Results:** `docs/evaluation/cost-tune.md` (baseline against each kept and reverted round: cost per deal, cost per caught issue, p50 and p95, accuracy counts, the noise check) and a result row in `docs/evaluation/report.md`. Visible-test results are recorded as counts only. Run bundles stay outside the repo; `eval/cost-tune/` keeps the per-run summaries, the console logs and the ledger receipts.
- **A null result is valid** and is reported the same way.
