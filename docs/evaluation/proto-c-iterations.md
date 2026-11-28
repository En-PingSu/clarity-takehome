# Prototype C: evaluation report and iteration log

C reviews rep communications for compliance (`src/prototypes/proto-c.ts`; design in the README section "Prototype C"). This file records every version of C that ran: what changed, what it scored, what it cost, and what we learned. Failures and dead ends are included.

## Methodology

- **Data.** Frozen synthetic world `w1-878918ce99ab`, with 60 rep communications.
  - **dev:** 15 messages, 8 labels. 7 messages carry labels and 8 are clean, 3 of them decoys.
  - **visible-test:** 45 messages, 22 labels. 18 messages carry labels and 27 are clean, 8 of them decoys.
  - Issue codes C1 to C7 and their rule anchors are in `docs/DATA_SPEC.md` section 5.
- **Tuning rule.** Prompts were changed only after reading dev results, including dev per-finding detail. On visible-test only aggregate and per-issue-type numbers were read, never per-item results. The holdout is not part of this log.
- **Scorer.** This is the shared scorer (`src/scorer/score.ts`) as of main `a1c7e5c`. Iteration 5 re-scored every run with `scorer/2.0.0` from the committed bundles; only C-mock's citation accuracy changed. A finding matches a label only if all of these hold:
  - the issue type is right (C1 and C2 accept each other);
  - the severity is the gold severity;
  - every quote is verbatim (at least 20 characters or a whole line);
  - at least one faithful citation names a gold rule section.

  Net score is (matched severity weight minus false or unsupported flags) / total weight. Critical counts 3, high 2, medium 1.
- **Repeats.** visible-test runs 3 times per configuration. pass^3 is the share of critical labels (C4 and C6, 5 in all) caught in all 3 runs.
- **Cost and latency.** Logged by `ctx.model()` per call (tokens, cost at the rates in `src/obs/pricing.ts`, latency) and per message (`entity.end`). The latency budget is p95 under 60 s per message.
- **Spend.** The task cap is US$6, enforced across runs by `scripts/run.ts`. Spent: **US$1.81**, including one smoke-test call.

## Results summary

visible-test, 3 repeats each. Counts are per run, and the runs were identical unless shown otherwise.

| System | Prompt | S1 / S2 | Net score | Labels matched | False flags | Clean messages flagged | Decoys hit | Citation accuracy | pass^3 critical | Cost per run (per message) | p50 / p95 per message |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **C** (Opus 5.5, effort low) | c-v2 | pass / pass | **100%** | 22 of 22 (45 of 45 weight) | 0 | 0 of 27 | 0 of 8 | 22 of 22 | 5 of 5 | $0.274 to $0.281 ($0.0061) | 2.8 to 3.2 s / 4.5 to 4.7 s |
| C-triage (Haiku 5.5 screen, then Opus 5.5) | c-v2 | pass / pass | 100% | 22 of 22 | 0 | 0 of 27 | 0 of 8 | 22 of 22 | 5 of 5 | $0.244 to $0.249 ($0.0055) | 4.5 to 5.1 s / 6.3 to 6.7 s |
| C-mock (keyword lexicon, no model) | c-v2 | pass / pass | 48.9% | 11 of 22 (22 of 45 weight) | 0 | 0 of 27 | 0 of 8 | 11 of 22 | 1 of 5 | $0 | 1 ms |

Per issue type, labels matched per run:

| System | C1 | C2 | C3 | C4 | C5 | C6 | C7 |
|---|---|---|---|---|---|---|---|
| C | 5 of 5 | 4 of 4 | 4 of 4 | 3 of 3 | 3 of 3 | 2 of 2 | 1 of 1 |
| C-triage | 5 of 5 | 4 of 4 | 4 of 4 | 3 of 3 | 3 of 3 | 2 of 2 | 1 of 1 |
| C-mock | 5 of 5 | 1 of 4 | 1 of 4 | 1 of 3 | 2 of 3 | 0 of 2 | 1 of 1 |

Reliability for C:
- coverage was 45 of 45 in every run;
- 0 tool errors, 0 model errors, 0 denied tool calls;
- 112 verifier checks per run, none rejected;
- a decision row for every message: 18 flagged, 27 passed, 0 escalated.

## Analysis

- **The model closes the gap the lexicon leaves.** The lexicon catches surface phrases: guarantee words, "not public yet", a retail count over 25 with no approval. It misses paraphrase:
  - predictions without trigger words (C2);
  - benefit pitches without risk disclosure (C3);
  - confidential issuer news (C4);
  - accreditation workarounds (C6).

  These are the high-weight types, so the lexicon reaches only 22 of 45 weight. C reaches 45 of 45, with no false flags on the 8 decoys (disclaimers, attributed public news, an issuer that is a messaging app, balanced risk text).
- **A perfect score is a ceiling effect, not proof.** The synthetic messages are short and each turns on one or two sentences. The visible-test labels and generator notes sit in this repo, so the builders, though not the agent, could have tuned to them. We did not read per-item visible-test results, and the prompt changed only once, on dev evidence. Still, this set cannot tell C apart from a stronger or weaker reviewer above about 95%. The independent holdout and real, longer rep threads are where the next misses will show. Treat 100% as "no failures found on this set".
- **Verifier and citations.** All 22 citations per run named a gold section, and all 112 verifier checks passed. Citation accuracy is now computed over every label with a gold citation (iteration 5), which is why C-mock reads 11 of 22, not 11 of 11. C's 22 of 22 is still partly by construction: code copies the citation quote from the rule text, and the review must pick a section from the allowed list for the issue code. The retry path was never needed on visible-test. It is exercised in `test/proto-c.test.ts`.
- **Cost and latency are far below the budgets.** Per message: about 4,100 input tokens, 94% of them read from the prompt cache, and about 230 output tokens. That is $0.006 per message, or about $0.28 per 45-message run. At 1,000 messages a day that is about $6 a day. p95 is 4.7 s against a 60 s budget.
- **Triage is not worth it here.** Haiku screened out only 8 of 27 clean messages, because it is told to escalate when unsure, which is the right bias for surveillance. That saved 10% of cost but added a second sequential call, so p50 rose about 1.6 s and p95 about 2 s (+40%). Opus on a cached prompt is already cheap, so the screen buys little and adds a new way to miss. Keep it off. Revisit only if the corpus grows large enough to lose caching, or volume makes 10% matter.
- **Who this concerns.**
  - Compliance principals: recall, and a decision row with reviewer, date, action and rule for every message (FINRA 3110.07).
  - Reps and principals: false alarms, here 0, which decide whether the queue gets read.
  - Management: cost per message.
  - The engineer on call: coverage, the verifier rejection rate and p95.

## Iterations

Commit hashes below are the ones recorded in each run's log, before the branch was rebased onto main. After rebasing onto `6f6ad6c` (prototype B), the same changes are:

| Change | Hash recorded in the run logs | Hash after the rebase |
|---|---|---|
| C build | `03a8950` | `0f185ae` |
| Clean-tree scorecards | `ade75be` | `e7d5069` |
| c-v2 | `7e6bc9d` | `9b489ec` |
| Results | `0c126c0` | `c34b88f` |

The rebase changed no code that C uses.

### Iteration 0: mock-only build (2026-11-28, UTC)

- **Motivation.** No API key was available at build time. We needed the whole workflow and its logging working end to end without one.
- **What changed.** We built C:
  - get_message, rule text, one structured-output review, the shared verifier with one retry, record_finding and record_decision;
  - the append-only `decisions` table and `/review` queue;
  - the latency budget on `/monitor`;
  - the spend-cap guard;
  - `proto-c-mock`, a scripted keyword lexicon that answers in the model's place, written while reading the dev messages.
- **Setup.**
  - Model `mock-claude-opus-5-5` (zero-priced), prompt c-v1, data `w1-878918ce99ab`.
  - Commit `f6c33a1` (before the rebase; `ade75be` after).
  - dev once, visible-test 3 times. Cost $0. p50/p95 1/1 ms.
- **Results.**
  - dev: 100%, 8 of 8, 0 false flags. This is meaningless, because the lexicon was written from these messages.
  - visible-test: net 48.9%, 11 of 22 labels (22 of 45 weight), precision 11 of 11, 0 of 27 clean flagged, pass^3 critical 1 of 5.
  - The numbers were unchanged when rescored under the stricter scorer (`a1c7e5c`).
- **Learned.**
  - The plumbing works: every message got exactly one complete decision row, and 0 denied calls.
  - A lexicon reaches half the weight with perfect precision on this set. The misses are paraphrase.

### Iteration 1: first Opus 5.5 run on dev (2026-11-28, UTC)

- **Motivation.** The key arrived. We wanted the first real measurement.
- **What changed.** Nothing in C. We rebased onto main `a1c7e5c` (the stricter scorer). A one-message smoke test (CM-004, $0.0255, 4.7 s) confirmed that the structured output schema, prompt caching and the decision row work.
- **Setup.** `claude-opus-5-5`, effort low, prompt c-v1, data `w1-878918ce99ab`, commit `ade75be`. dev, 1 run, cost $0.099, p50/p95 3.5/5.6 s.
- **Results.**
  - Net 82.3%: 8 of 8 labels matched, but 3 false flags, so precision is 8 of 11 (72.7%).
  - 0 of 8 clean messages flagged. All 3 false flags sat on issue messages.
  - Citations 8 of 8.
- **Analysis.** The model stacked a second code onto one statement:
  - a C3 ("no risks mentioned") on an IPO-price prediction already flagged C2;
  - a C2 on "at this price it's a strong entry point", which the key treats as part of a C3 benefit pitch;
  - a C1 ("mark my words" as a promise) on an acquisition prediction already flagged C2.

  Each of these is arguable reading, but each costs a false flag. A compliance queue also needs one clear finding per statement.

### Iteration 2: one issue code per statement (2026-11-28, UTC)

- **Motivation.** Remove the stacked codes from iteration 1 without losing messages that really breach two rules.
- **What changed.** Prompt c-v2 adds one rule: give each statement the single most specific code.
  - A prediction is C2, not also C1 or C3.
  - C1 needs guarantee or promise language.
  - C3 is a benefit pitch without risks.
  - Several codes are still allowed when different statements breach different rules.

  The change is a general taxonomy rule, not a per-message patch.
- **Setup.** `claude-opus-5-5`, effort low, prompt c-v2, commit `7e6bc9d`. dev, 1 run, cost $0.111 (the prompt changed, so the cache was rewritten), p50/p95 3.3/4.6 s.
- **Results.** Net 100%: 8 of 8, 0 false flags, 0 of 8 clean flagged, citations 8 of 8. The message with two real issues (a guarantee plus a separate prediction) kept both findings.
- **Learned.** The fix generalized to the one dev case that needs two codes. We froze c-v2 for scoring.

### Iteration 3: visible-test scoring, c-v2, 3 repeats (2026-11-28, UTC)

- **Motivation.** The scored run for the scorecard.
- **Setup.** `claude-opus-5-5`, effort low, prompt c-v2, commit `7e6bc9d` (clean tree). visible-test, 3 runs, $0.281 + $0.274 + $0.274.
- **Results.** See the summary table: 100% net in every run, 22 of 22, 0 false flags, pass^3 critical 5 of 5, p95 4.5 to 4.7 s.
  - The first run read its whole prompt prefix from cache: the cache was warm from iteration 2, so 0 cache writes.
  - Decisions: 18 flag, 27 pass, 0 escalate.
- **Learned.** No failure found on this set, and no variance across repeats at effort low. See the ceiling-effect caveat in the analysis.

### Iteration 4: Haiku 5.5 triage ablation (2026-11-28, UTC)

- **Motivation.** The research plan offered an optional cheap screen. We wanted to measure whether it pays.
- **Setup.**
  - `proto-c-triage`: Haiku 5.5 (effort low) asks whether the message could breach a rule, and a clear "no" passes the message; otherwise Opus 5.5 reviews it as in c-v2.
  - visible-test, 3 runs, $0.249 + $0.244 + $0.249.
  - Code is identical to `7e6bc9d`, but the header shows `-dirty`: the regenerated scorecard files were uncommitted when it ran.
- **Results.**
  - 100% net in every run, 22 of 22, 0 false flags.
  - Haiku passed 8 of 27 clean messages; Opus reviewed the other 37.
  - Cost per run fell 10%. p50 4.5 to 5.1 s and p95 6.3 to 6.7 s, against 2.8 to 3.2 s and 4.5 to 4.7 s without triage.
- **Learned.** It is a dead end at this scale: little saving, more latency, and one more way to miss. C ships with triage off.

### Not tried, and why

- **Effort `medium`.** Effort low already found every label. Higher effort would add cost and latency with nothing left to gain on this set. Try it first if the holdout shows misses.
- **Citations API with a second structured call.** Not needed: the shared verifier plus code-copied rule quotes gave 100% citation accuracy at half the calls. Reasoning in the README.

### Iteration 5: independent review fixes (2026-11-28, UTC; scorer 2.0.0, no model calls)

- **Motivation.** An independent review of the tests and the evaluation found two things in C's numbers:
  - "Citation accuracy 22 of 22" was 100% by construction. It counted only matched labels, and matching already required the citation.
  - A system that knows only which code sits on which message can score 100% on this set.
- **What changed.**
  - Nothing in C.
  - The scorer is now `scorer/2.0.0` (`verification.md`, iteration 2), and C's runs are committed in `eval/runs/` and re-scored from there.
- **Results.**

| System | Net, 1.0.0 | Net, 2.0.0 | Cited labels right, 1.0.0 (matched only) | Cited labels right, 2.0.0 (every label) | Citations on a gold section |
|---|---|---|---|---|---|
| C, each of 3 runs | 100% | 100% | 22 of 22 | 22 of 22 | 22 of 22 |
| C-triage, each of 3 runs | 100% | 100% | 22 of 22 | 22 of 22 | 22 of 22 |
| C-mock, each of 3 runs | 48.9% | 48.9% | 11 of 11 | 11 of 22 | 11 of 11 |
| C on dev (c-v2) | 100% | 100% | 8 of 8 | 8 of 8 | 8 of 8 |

  - The new types-only copier cheater scores 100% on C's visible-test. It is given each label's message and code, and quotes the message's last long line with the first gold rule section the public table lists for the code.
- **What we learned.**
  - On C, evidence cannot separate knowing from finding. Every finding quotes the message under review, and the rule section is a public function of the code. So C's 100% says C reached the right codes; the scorer cannot say how.
  - What keeps it honest is that C never sees the key, and the independent holdout.
  - C-mock scoring 100% on dev and 48.9% on visible-test is the clearest overfitting example in the repo. It is now stated in the README.
  - Not changed here: a `flag` answer with no findings becomes `pass` (`src/prototypes/proto-c.ts`). The README's "never a silent pass" covers refusals and dropped findings, not this case.
