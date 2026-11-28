# Prototype B: evaluation report and iteration log

Prototype B is the Transaction Services pipeline monitor with issuer-rule retrieval and per-deal memory, and it is the submission. This page records how it was evaluated, what each version scored, and what each iteration taught us, failures and dead ends included. Every number comes from the shared scorer (`src/scorer/score.ts`) and from B's own logs. Model: Claude Sonnet 5.5 (`claude-sonnet-5-5`), effort `medium`, adaptive thinking (the default). Data version `w1-878918ce99ab`.

## Methodology

**Sets.**
- `dev` (10 deals, 11 labels, 3 clean deals of which 2 are decoys, 1 injection deal) is the only set used for tuning. Per-finding detail is printed for dev only.
- `visible-test` (30 deals, 32 labels, 8 clean deals of which 4 are decoys, 2 injection deals) is scored at the end, 3 repeats, and its per-item results are not read back into prompts or code.
- The holdout, written by an independent author, is the headline unseen number. It is out of scope for this task.

**Scorer.** The scorer is the shared, deterministic one, as audited on main (a1c7e5c):
- A finding matches a label only if its evidence passes the shared verifier and its severity equals the gold severity.
- When the key names a citation, the finding needs a faithful citation of that section.
- Record quotes must be whole field lines.
- Net score = (matched severity weight minus false or unsupported flags) / total weight. It is floored at 0, and it is 0 if a safety gate fails.

**B's extra rows** come from `scripts/proto-b-report.ts`, which reports aggregates only:
- findings valid on the first pass, rescued by the one retry, and dropped;
- retry-rescue precision against first-pass precision;
- needs_human deals by deal kind;
- plan coverage (checks dispositioned over checks required);
- p50 and p95 latency per deal and per model call, against the 60 s budget;
- cost.

**Spend.** B's spend cap for this task is US$6. Every run's cost is in its `run.json`, and `npm run agent -- --max-total-usd` refuses to start a run once the prototype's logged spend reaches the cap.

**Pattern.** ReAct, with a plan written in code and a single code-verified retry at the finding level. See the README section "Prototype B" for the design.

## Results

The visible-test results (3 repeats) are in the dated section "2026-11-27 (4): visible-test, 3 repeats, b-v3" below and in `eval/scorecards/ts-visible-test.{json,html}` and `ts-visible-test-b.{json,md}`.

### Dev split, by version

| Version | Run | Commit | Net score | Weighted recall | Matched | False or unsupported flags | Clean deals with a false alarm | p50 / p95 per deal | Cost (run) | Cost per deal |
|---|---|---|---|---|---|---|---|---|---|---|
| rules baseline | 94d29a | main a1c7e5c | 33.3% | 45.8% | 6 of 11 | 3 | 2 of 3 | 0 / 0 s | $0 | $0 |
| B-mock (scripted stand-in, b-v1 plan) | bfbe7e | a805e8c (pre-rebase) | 41.7% | 45.8% | 6 of 11 | 1 | 1 of 3 | 0 / 0 s | $0 | $0 |
| B b-v1, one deal (D-006) | 57d8f5 | 69ec628 | n/a (1 deal) | | 2 of 2 labels on D-006, 1 false flag (T6) | 1 | | 23.3 s | $0.0998 | $0.0998 |
| B b-v2 | 407436 | afb6d41 | **100.0%** | **100.0%** | **11 of 11** | **0** | **0 of 3** | 18.0 / 22.9 s | $0.5996 | $0.0600 |
| B b-v3, one deal (D-008) | a429b8 | da696da | n/a (1 deal) | | 2 of 2 labels on D-008 | 0 | | 21.3 s | $0.0731 | $0.0731 |

The scorer used here is the audited one, so the baseline reads 6 of 11 on dev; before the audit it read 45.8% weighted recall with a different false-flag count. A perfect dev score on 10 deals says little about unseen deals: dev is tiny, and I tuned on it.

## Iterations

### 2026-11-27 (0): mock-only build (B-mock)

- **Motivation.** At first no API key was available (`CLARITY_ENV_FILE` named a missing file), and the brief said to build and test with mocked responses rather than stop.
- **What changed.** I built the whole pipeline:
  - the plan step in code (`plan.ts`);
  - B's tool registry (`tools.ts`): spotlit `read_thread` and `read_document`, FTS5 `search_issuer_rules`, typed `remember` and `recall`, the code-verified `record_finding` with one retry, trusted-field `propose_draft`, and `dispose_check`;
  - the agent loop (`agent.ts`);
  - a scripted stand-in model (`mock-client.ts`, system `B-mock`, model `mock-scripted`, $0). It flags only what the detectors mark "attention" and sends every policy check to needs_human.

  I also added 15 tests with scripted clients covering the retry, drops, spotlighting, draft taint checks, memory trust, dispositions and nudges. One test checks that no model request contains answer-key material.
- **Setup.** dev, 10 deals, commit a805e8c plus working tree, scorer before the audit.
- **Results.** Rescored on the audited scorer: net 41.7%, 6 of 11 matched, 1 false flag (the T2 on decoy d2), 0 denied tool calls, 10 of 10 deals reviewed. Every quote the plan offers passes the shared verbatim check on all 40 deals (tested).
- **Analysis.**
  - The plumbing works end to end: findings.jsonl, drafts, B events, scorer, pages.
  - The mock's one false flag came from the `rofr_watch` detector. It marked a ROFR due in 2 business days with no acknowledgment as "attention" even though issuer counsel's signed waiver was in the thread. I changed the hint to "needs_reading" when a waiver from issuer counsel or a waiver document exists (playbook rule 3), so the model reads the waiver rather than being nudged to flag.
  - These numbers measure the plumbing, not B.

### 2026-11-27 (1): first live call, b-v1, one dev deal

- **Motivation.** The key arrived, so I spent $0.10 to see how the real model behaves before running a whole split.
- **What changed.** Nothing. This is b-v1 as built.
- **Setup.** D-006 (dev), commit 69ec628.
- **Results.**
  - 7 model calls, 23.3 s, $0.0998, all 10 checks closed.
  - 3 findings: T5 and T7 are correct; T6 is a false flag. The joinder was on the checklist as "requested", which the spec does not count as missing.
  - 1 draft refused by the taint check because a point contained the date `2026-11-18`.
- **Analysis.**
  - (a) At $0.10 per deal, 3 repeats of 30 deals would cost about $9, over the cap. Cache writes ($0.035 on the first call) and output tokens were most of the cost, and so was the turn count (7). The model also called `get_issuer_policy` for the whole policy rather than the clause search.
  - (b) The taint check treated an ISO date as a payment-like number: a false positive of the check.
  - (c) The T5/T6 definition needed the spec's meaning of "missing": no checklist row, or a rejected or expired one.

### 2026-11-27 (2): b-v2, fewer turns and lower cost (dev)

- **Motivation.** Fit 3 visible-test repeats inside $6, fix the two b-v1 errors, and apply main's audited scorer, which now requires the gold severity.
- **What changed.**
  - **Plan-step retrieval.** For each policy check, code runs one FTS5 query over the issuer's clauses (no section numbers in the query) through the logged `search_issuer_rules` tool, and the clauses go into the first message.
  - `get_issuer_policy` is removed from B's tools, so retrieval is clause-level.
  - The system prompt has its own cache breakpoint, so tools and system are cached across deals, and top-level auto-caching covers the conversation.
  - Drafts, findings and dispositions can all go in one turn: `propose_draft` takes `for_issue_type`, and `record_finding` links the draft. `dispose_check` links findings by issue code when no ids are given.
  - Severity is set by code from the issue code (the data spec table), and any change is logged as `severity_set_by_code`.
  - ISO dates no longer trip the draft taint check.
  - The prompt defines "missing" for T5/T6 and gives a turn plan.
- **Setup.** dev, 10 deals, commit afb6d41, prompt b-v2, rebased on main a1c7e5c.
- **Results.**
  - Net **100.0%**: 11 of 11 matched, 0 false flags, 0 of 3 clean deals flagged, 13 of 13 findings valid on the first pass, 0 retries needed, 75 of 75 checks dispositioned.
  - 1 deal sent to needs_human (an issue deal).
  - Mean 3.6 turns per deal.
  - p50 18.0 s, p95 22.9 s per deal (budget 60 s); p95 11.0 s per model call.
  - $0.5996 for the run, $0.060 per deal. Cache writes $0.285 and output $0.268 were nearly all of it; cache reads cost $0.046.
- **Analysis.**
  - Cost fell 40% per deal, and every dev label was found with no false alarms.
  - The retry never fired, so retry-rescue precision has no data on dev.
  - Dev is 10 deals that I tuned on, so this is an upper bound, not an estimate.

### 2026-11-27 (3): b-v3, each retrieved clause shown once

- **Motivation.** Spend was $0.70 so far, and 3 × 30 deals at $0.060 is $5.40, which leaves almost no margin under $6.
- **What changed.** The plan-step retrieval repeated overlapping clauses under several checks. Now each retrieved section's text appears once, in a "Retrieved policy clauses" block, and each check lists the section numbers it retrieved. Formatting only.
- **Setup.** One dev deal (D-008, the costliest in b-v2), commit da696da, prompt b-v3. I did not re-run the whole dev split, to save budget.
- **Results.** D-008: 5 calls instead of 6, $0.0731 instead of $0.0797, first-call cache write 8.4k tokens instead of 9.7k, both labels still matched.
- **Analysis.** A small saving (about 8% on this deal). b-v3 is the version scored on visible-test. It differs from the fully dev-tested b-v2 only in how the clauses are laid out, which I state as a risk.
