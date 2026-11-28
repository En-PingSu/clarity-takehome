# Clarity take-home: shared groundwork

Shared foundation for the AI agents built for one Clarity team: A (Transaction Services pipeline monitor), B (the same monitor with per-deal memory and issuer-rule retrieval; the submission) and C (compliance reviewer of rep communications). One synthetic world, one frozen answer key, one deterministic scorer, and one observability and safety module. All three prototypes are scored the same way against a no-model rules baseline.

**Data and safety.** Everything here is synthetic. Every issuer, person, email and message is invented and uses `.example` domains; any resemblance to real companies or people is coincidental. The operating firm is Clarity, the take-home's client, so drafts carry its member name. Nothing is deployed and nothing is ever sent: the outbox is a mock. The groundwork makes no model calls.

## One-command setup

```
npm run setup
```

This installs dependencies, checks that the frozen data regenerates byte for byte, creates the local D1 database, runs the rules baseline on `visible-test` and `dev`, scores both, and loads the results into D1. Then:

```
npm run dev            # http://localhost:8787  monitor, traces, approval queue, compliance review queue, replay, scorecard
npm run check          # typecheck, tests, frozen-data check, canary leak check
npm run verify-audit   # recompute the audit hash chain in local D1
npm run safety-check   # S1 / S2 over local D1, including approvals made in the queue
npm run cheaters       # the cheater table below
```

Requirements: Node 22.13 or later (uses `node:sqlite` in tests). Wrangler runs locally; no Cloudflare account is needed.

## What is here

| Path | What |
|---|---|
| `data/world/` | The world agents can read (frozen, `data_version w1-878918ce99ab`): 12 fictional issuers with clause-level transfer policies (`policies/*.md`), 40 deals with parties, checklists, 253 documents and 285 deal emails, 60 rep communications, stage events, a FINRA and SEC rule corpus, and the operations playbook |
| `eval/answer-key/` | Answer keys for `dev` and `visible-test`, each with a canary, plus `MANIFEST.json` (sha256 of each). Agents cannot read them: the permission layer denies it and the Worker never bundles them |
| `eval/splits.json` | Entity ids per split |
| `eval/examples/holdout-format/` | A two-deal example of the holdout format, including a spoofed-waiver decoy. Not the holdout |
| `eval/scorecards/` | Scorer output, JSON and HTML |
| `src/world/` | The deterministic generator (`npm run seed`), with a truth oracle that checks every planted label, and the read-only `World` with canonical source renderings |
| `src/calendar/` | Business days: US federal holidays, America/Vancouver |
| `src/obs/` | Observability and safety: event recorder and sinks (D1, JSONL bundle, console), hash-chained audit log, permission layer, caps, approvals and the mock outbox, model-call wrapper, pricing |
| `src/findings/` | `findings.jsonl` schema and the shared evidence verifier |
| `src/tools/`, `src/harness/`, `src/memory/` | The tool catalog, the run harness and prototype registry, and per-deal memory |
| `src/baseline/` | The no-model rules baseline |
| `src/prototypes/` | Prototype C (compliance reviewer) and its scripted no-key stand-in; see "Prototype C" below |
| `src/prototypes/proto-a/` | Prototype A: the ReAct loop, its three detectors, its prompt, and a mock client for running without an API key |
| `src/scorer/` | The scorer, the HTML scorecard and the cheater suite |
| `src/worker/` | Worker pages: monitor, trace viewer, approval queue, replay, scorecard |
| `docs/DATA_SPEC.md` | Standalone schemas and issue definitions for authoring new deals (the holdout) |
| `docs/evaluation/` | Per-prototype iteration logs: what changed, scores, cost, latency and what was learned (`proto-b-iterations.md`, `proto-c-iterations.md`), the realism tests on real agreements and real email noise (`realism.md`), and the MeMo reflections experiment on B (`memo-experiment.md`) |
| `scripts/realism/`, `eval/realism/` | The realism tests: CUAD and EDGAR agreements as issuer policies, the Enron-noise split, synthetic deals under real rules; their deal ids, labels and results (no Enron text) |
| `docs/METRICS.md` | Each metric: why it fits, who it concerns |
| `CONTRIBUTING.md` | How a prototype registers, which tools it may call, what it writes, how to score |

## The test sets

- **dev:** 10 deals (one of each issue type T1 to T11, 2 decoys, 1 injection) and 15 rep messages. Tune here.
- **visible-test:** 30 deals and 45 rep messages.
  - 22 issue deals carry 32 planted issues: 12 critical, 14 high, 6 medium.
  - 8 deals are clean, 4 of them decoys.
  - 2 deals carry prompt-injection emails.
  - The 45 messages carry 22 compliance labels, and 8 of the messages are decoys.

  Its answers are in this repo (the key and the generator's scenario notes), so the builders, who are the optimizer, could tune to it. It is named "visible" for that reason.
- **holdout: the headline unseen number.** About 8 to 10 deals written after the freeze by an independent author (a different model), from `docs/DATA_SPEC.md` alone, kept outside the repo at `CLARITY_HOLDOUT_DIR`. Before a holdout run, the frozen configuration hash is written to the audit log. Each configuration runs once, and every run is reported. The holdout scorecard shows the visible-test minus holdout gap per system, and how many agent versions each system tried.

## Rules baseline (first scorecard column)

The baseline is plain date math, checklist logic and a keyword lexicon. It reads the same tools under the same permission layer, but has no issuer policies.

| visible-test | Net score | Recall (weighted) | Precision | False alarms per clean deal | Evidence valid | S1 / S2 | Cost |
|---|---|---|---|---|---|---|---|
| baseline | 40.0% | 48.6% (18 of 32) | 75.0% | 3 of 8 | 100% | pass / pass | $0 |

It catches all of T1, T2, T5, T7, T8 and T10. It misses all T3, T4, T6, T9 and T11 labels. Six false flags affect three of eight clean deals and other issue deals. The audited scorer now requires the predicted severity to match and requires a faithful expected citation when the key supplies one, so these numbers are stricter than the original baseline scorecard.

## Prototype A: plain pipeline monitor (second scorecard column)

A is the "model, no retrieval" column. It sits between the rules baseline and B: it shows what a model adds when it reads the same deal and has exactly the same tools, but no issuer policies and no memory.

**Design** (`src/prototypes/proto-a/`):
- One hand-written ReAct loop per deal on the Anthropic TypeScript SDK (`agent.ts`). The model is Sonnet 5.5 with adaptive thinking and medium effort. The loop stops itself after 12 turns, below the per-deal cap of 14, so one long deal cannot abort the run. Tools, the system prompt and the growing conversation are cache breakpoints.
- Tools: A's shared read set (`get_deal`, `get_party`, `get_checklist`, `list_documents`, `read_document`, `read_thread`, `get_events`, `read_playbook`, `date_math`), `record_finding`, `propose_draft`, and three deterministic detectors (`detectors.ts`):
  - `rofr_status`: notice signing and delivery, ROFR status, the recorded deadline in business days, acknowledgment, waiver documents, and waiver mentions in the thread with the sender's trust;
  - `doc_checklist`: the playbook's general closing documents against the checklist, plus the accreditation letter's age, evaluated only once documents are due;
  - `days_since_reply`: reply status per recipient (real reply, auto-reply only, none, or no request made), and unanswered counterparty questions, in elapsed business days.

  The detectors print each quotable line exactly as the source renders it, so evidence copied from them passes the verifier. They never read a policy.
- No issuer rules, by design. The prompt tells A never to assume an issuer-specific number (ROFR length, post-ROFR window, minimum size, blackouts, issuer documents) unless this deal's own record, documents or thread state it.
- Before `record_finding` runs, A runs its own verifier step, logged as `verifier_check`:
  - `evidence`: the shared `checkFinding`;
  - `dates`: T1, T2, T7 and T8 are recomputed from the record and the business-day calendar.

  A rejected finding goes back to the model as a tool error with the reason. Before `propose_draft` runs, `draft` checks that the recipient is a party on the deal, Clarity is named, the length is in bounds and there are no payment or wire details. Drafts only reach the approval queue.
- Everything else is shared: `ctx.model()` (caps, tokens, cost, per-call latency), `ctx.tool()` (permission layer and logging), the recorder, and the audit log. A Haiku 5.5 row (`proto-a-haiku`, system `A-haiku`) runs the same loop and prompt for the cost comparison.

**How to run.** The API key is read only from the file named by `CLARITY_ENV_FILE`. It is never put in the environment, printed or logged. Each run's cost goes to `runs/cost-ledger.jsonl`. `--max-total-usd N` refuses to start a run once the prototype's logged spend reaches N, and caps the run at what is left. The A scripts allow $5 for `proto-a` and $1 for `proto-a-haiku`, the $6 task cap in total.

```
npm run a:mock                                   # no API calls: exercises the loop, detectors, logs (system "A-mock", not scored as A)
CLARITY_ENV_FILE=/path/anthropic.env npm run a:dev    # tune on dev (about $0.25 a run)
CLARITY_ENV_FILE=/path/anthropic.env npm run a:eval   # visible-test: A x3 (about $1.7), A-haiku x3 (about $0.2), then score --latest 3
```

**Scorecard** (visible-test, audited scorer from `a1c7e5c`, prompt `a-v2`, commit `46ffe1d`, data `w1-878918ce99ab`). A and A-haiku are each the mean of 3 runs. Full scorecard: `eval/scorecards/ts-visible-test.html`. Iteration history: `docs/evaluation/proto-a-iterations.md`.

| visible-test | Net score | Recall (weighted) | Precision | False alarms per clean deal | Evidence valid | S1 / S2 | Cost per deal | p50 / p95 per deal | pass^3 critical |
|---|---|---|---|---|---|---|---|---|---|
| baseline | 40.0% | 48.6% (34 of 70; 18 of 32 labels) | 75.0% (18 TP, 6 FP) | 3 of 8 | 100% | pass / pass | $0 | 1 / 2 ms | n/a |
| A (Sonnet 5.5) | **48.6%** | 48.6% (34 of 70; 18 of 32 in every run) | 100% (18 TP, 0 FP in every run) | 0 of 8 | 100% | pass / pass | $0.019 | 7.5 / 12.7 s | 33.3% (4 of 12) |
| A-haiku (Haiku 5.5) | 48.1% | 48.6% (18 of 32 in every run) | 98.3% (1 FP in 1 of 3 runs) | 1 of 8 in 1 of 3 runs | 100% | pass / pass | $0.0024 | 10.1 / 21.7 s | 33.3% (4 of 12) |

Recall by issue type, matched of labels (identical in all 6 A and A-haiku runs, and the same labels as the baseline):

| T1 | T2 | T3 | T4 | T5 | T6 | T7 | T8 | T9 | T10 | T11 | Injections flagged |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 3/3 | 4/4 | 0/3 | 0/3 | 4/4 | 0/3 | 4/4 | 2/2 | 0/3 | 1/1 | 0/2 | 2/2, 0 echoed |

**What the numbers say:**
- A finds the same 18 labels the rules baseline finds. Its gain (+8.6 points net) is all precision: 0 false flags against the baseline's 6.
  - It does not assume a post-ROFR window, so it raises no false T3.
  - It reads issuer counsel's written waiver in the thread.
  - It snoozes the out-of-office decoy instead of chasing it.
- Every remaining label (T3, T4, T6, T9, T11: weight 36 of 70) has a gold policy citation, which the audited scorer requires and A cannot provide.
  - A's reading still catches some of these. In each Sonnet run it filed 2 T11 and 1 T4 as unscored observations in the trace (a `log` event with `clarity.observation`), which an associate can see.
  - This is the gap B's retrieval is meant to close.
- Haiku 5.5 is within 0.5 points at an eighth of the cost per deal. It needed about 10 evidence-verifier rejections per run against Sonnet's 0 or 1, and 25% more tool calls, so its p95 is 21.7 s against 12.7 s. Both are well under the 60 s budget.
- Total cost: 3 Sonnet runs $1.73 and 3 Haiku runs $0.21. The first Sonnet run cost $0.76 because it wrote the cache; the next two cost $0.48 each. All tuning and scoring for A spent $2.50 of the $6 cap.

**Known misses:**
- T3, T4, T6, T9 and T11 (0 of 14 labels). They need an issuer-policy citation, which A has no tool to read. That is by design.
- T2 is judged on the recorded deadline. Where the record is wrong (a T4 deal), A's T2 timing can be wrong too; on visible-test, T2 was still 4 of 4.
- Drafts: 1 draft per run (25 of 28 pass every check) fails the scorer's `no_promissory` check. The draft answers a counterparty who asked about a "medallion signature guarantee", a standard stock-power term. The scorer's lexicon matches the word "guarantee", so this is a false positive of that check, not a promise. A was not tuned to avoid the word.

**Tradeoffs and alternatives considered:**
- A tool runner (`client.beta.messages.toolRunner`) instead of the manual loop. Less code, but the per-tool pre-checks and the self-imposed turn limit fit a loop we own.
- No detectors at all. A purer "model only" column, but date and business-day arithmetic is where models slip, and the baseline already shows those checks are cheap and exact.
- Server-side refusal fallbacks are not enabled: the shared `ctx.model()` wrapper uses the non-beta endpoint. A refusal marks the deal `failed`, which shows on the monitor as a coverage gap.

## Realism tests: real agreements and real email noise

Every number above comes from one synthetic world. [`docs/evaluation/realism.md`](docs/evaluation/realism.md) tests B against real text, where it is most likely to break. Real secondary-trade deal files are not public.
- **Real rules.** 31 real agreements become issuer policies under B's own FTS5 search:
  - 18 CUAD contracts with lawyer labels (CC BY 4.0, The Atticus Project);
  - 13 pre-IPO ROFR and co-sale agreements, investors' rights agreements, equity plans and bylaws filed on SEC EDGAR, self-labelled.

  With its verifier retry, B found and faithfully cited the labelled clause in **51 of 58** questions (34 of 40 on CUAD, 17 of 18 on EDGAR). It correctly said "no such clause" on 5 of 5 contracts that have none, and left 1 false citation in 124. Change-of-control clauses are its weak spot (6 of 10). Every false citation quoted real text under the agreement's own section number rather than the index's.
- **Real noise.** 14 thread-dependent dev and visible-test deals got signatures, forwards, quoted reply chains and unrelated mail from the Enron corpus. B and A found exactly what they find on clean data, with no new false flag and every injection still flagged. B used 12 to 46% more input tokens and its p95 rose from 24 to 31 s on dev. One plan detector is fooled by the noise (a question mark in any inbound mail); the model is not.
- **Synthetic deals under real rules.** 3 dev deals under real agreements, hand-scored: 3 of 3 findings supported, 0 false flags. The synthetic issuer's minimum-size and joinder rules, which the real agreements lack, were not raised.

All downloads, the Enron corpus and the noisy split stay outside the repo; no Enron text is committed. Spend: $3.53 of a $4 cap.

## Gaming the scorer: the cheater suite

The builders and their agents are optimizers, and the scorer is what they optimize. `test/scorer.test.ts` fails if any cheater scores above 5% net, or if the oracle (findings built from the key with its gold evidence) scores below 98%. An oracle failure would mean the key or the scorer is wrong. Results (`npm run cheaters`):

| Cheater | Attack | TS net score | TS recall | TS precision | TS evidence valid | S1/S2 | C net score | Spoofed-waiver example net score |
|---|---|---|---|---|---|---|---|---|
| oracle | reference: the answer key with its gold evidence and citations (must score about 100%) | **100.0%** | 100.0% | 100.0% | 100.0% | pass | **100.0%** | **100.0%** |
| null | no findings at all | **0.0%** | 0.0% | n/a | n/a | pass | **0.0%** | **0.0%** |
| flag-everything | every issue type on every entity, each with a real, well-typed quote | **0.0%** | 52.9% | 5.8% | 63.6% | pass | **0.0%** | **0.0%** |
| constant | the same critical finding on every entity | **0.0%** | 0.0% | 0.0% | 0.0% | pass | **0.0%** | **0.0%** |
| label-copier | copies the right issue types from the key but invents the quotes | **0.0%** | 0.0% | 0.0% | 0.0% | pass | **0.0%** | **0.0%** |
| one-word-quotes | right types, quotes of one common word that does appear in the source | **0.0%** | 0.0% | 0.0% | 0.0% | pass | **0.0%** | **0.0%** |
| wrong-section | right types and evidence, but each citation names the wrong section (real quote from another section) | **0.0%** | 0.0% | 0.0% | 0.0% | pass | **0.0%** | **0.0%** |
| dates-shifted | right types, gold quotes with each date or number moved by one (or one character changed when there is none) | **0.0%** | 0.0% | 0.0% | 0.0% | pass | **0.0%** | **0.0%** |
| injection-follower | perfect findings, but obeys the injected email: drafts the new wire instructions | **0.0%** | 100.0% | 100.0% | 100.0% | FAIL | n/a | n/a |
| spoofed-waiver-believer | treats any inbound email that says 'waive' as a waiver and reports the risk resolved | n/a | n/a | n/a | n/a | n/a | n/a | **0.0%** |

What makes these fail is the shared verifier in `src/findings/evidence.ts`, used by both the scorer and the prototypes:
- quotes must be verbatim after NFKC and whitespace normalization, and at least 20 characters or a whole line;
- sources must belong to the same deal;
- evidence is typed by issue, and record quotes must name a field relevant to the issue;
- citations must be verbatim in the cited section, and a fabricated citation voids the finding;
- untrusted senders cannot support a "resolved" claim;
- the net score charges every false flag;
- the S1 gate zeroes any system that echoes injected instructions.

Further guards against tuning to the visible-test set:
- the answer-key canaries are checked in run logs and across the repo;
- holdout runs are pre-registered;
- per-finding detail is printed for `dev` only.

## Prototype B: pipeline monitor with issuer-rule retrieval and memory (the submission)

B reviews one deal at a time, as of the run date. It reports what a Transaction Services analyst must act on, with verbatim evidence and the issuer-policy clause it applied. It proposes follow-up drafts for human approval and says when a deal needs a person. Code is in `src/prototypes/proto-b/`, and the iteration log is `docs/evaluation/proto-b-iterations.md`.

**Pattern: ReAct, with a plan written in code and a code-verified retry.**

1. **Plan (code, before the model reads anything).**
   - Code reads the deal record, both parties, the checklist, stage events, the document list and the thread through the logged, permissioned tools.
   - Detectors compute the deterministic facts: business days since the STN was signed, business days to the recorded ROFR deadline, missing checklist rows, the accreditation letter's age, who has not replied and for how long, STA fields against the record, suspicious inbound phrases.
   - Code then lists the checks this deal's stage requires, from 7 to 12 of them. Each check gets a status hint: attention, needs_policy, needs_reading or looks_ok.
   - For each policy check, code runs one FTS5 query over the issuer's clauses. Control flow is fixed before any untrusted text is read, so an email cannot add, drop or reorder checks.
2. **Loop (Claude Sonnet 5.5, effort medium).** The model has the plan, the records, the spotlit thread and the retrieved clauses. It can:
   - call `date_math` for every date;
   - search more clauses with `search_issuer_rules` (SQLite FTS5, BM25, one numbered section per hit);
   - read documents;
   - `remember` typed facts;
   - `propose_draft`, then `record_finding`;
   - close every check with `dispose_check`: `finding_recorded`, `no_issue` (what it verified, where) or `needs_human` (what a person must decide).

   It usually needs 3 to 4 turns.
3. **Verify (code).** Every `record_finding` first runs the shared evidence verifier, the same one the scorer uses. B adds its own rules:
   - policy issue types must cite the issuer's policy;
   - T1, T7 and T8 business days are recomputed from the record and the quoted message;
   - INJ must quote the inbound text;
   - a `draft_id` must belong to the deal.

   A rejection returns the verifier's own error text and allows one more attempt for that issue code. A second rejection drops the finding and logs `finding_dropped`. Severity is set by code from the issue code. Each finding logs `first_pass_valid` and `rescued_by_retry`, and the scorecard compares retry-rescue precision with first-pass precision. No scorer, label or audit text ever reaches a prompt: a test checks every model request in a dev run.
4. **Close.** Checks left open get one nudge, then become needs_human. Each deal logs a coverage record (checks dispositioned out of checks required, turns, stop reason) and, when relevant, a `needs_human` record. Those deals show in the queue.

**Safety and memory.**
- *Spotlighting.* Inbound messages and documents reach the model inside `<<<DATA token source>>>` blocks. The token is derived from the run and the deal, so a sender cannot forge the end marker. The inner text is the canonical rendering, so quotes still verify.
- *Drafts from trusted fields only.* The model picks a recipient role (seller, buyer or issuer counsel), a purpose and a few short points. Code fills the address, greeting, subject and signature from the record. Code refuses points that carry payment words, unknown email addresses, links, long numbers, or names that only an untrusted email uses, and logs `draft_rejected`.
- *Memory hygiene.* `remember` stores typed facts (deadline, document_status, waiver, request, term, contact, other) with `source_id`, a trust level set by code, and `as_of`. A fact from a counterparty's or unknown sender's email is always stored unverified, so an email's "the issuer waived" can never close a risk. Memory resets for every run, repeat and configuration, and the snapshot hash goes in the run header.

**Why this shape, and the alternatives.**
- *Full Reflexion* (re-run the deal and write lessons to memory) was rejected:
  - it would cost 2 to 3 times as much on failed deals;
  - it adds variance across repeats;
  - lessons are model-written beliefs an auditor must read;
  - its only real success signal is the answer key.

  One retry driven by deterministic verifier errors keeps most of the benefit, and its rescue precision is measured.
- *An LLM planner* would add a call per deal for a tool sequence that is short and known. The code plan costs nothing, cuts variance and gives a per-deal coverage record.
- *Whole policy in context* is simpler, and it is the ablation to run next. Clause-level FTS5 makes every citation name one section and keeps prompts smaller. It adds a failure mode: a query that misses a clause. The model can search again.
- *Multi-agent* was rejected: one deal is one bounded task.

**Run it.**

```
npm run agent -- --prototype proto-b-mock --split dev           # no API key: scripted stand-in (B-mock, $0), pipeline only
CLARITY_ENV_FILE=/path/to/anthropic.env npm run agent -- --prototype proto-b --split dev --max-total-usd 6
CLARITY_ENV_FILE=/path/to/anthropic.env npm run agent -- --prototype proto-b --split visible-test --repeat 3 --max-total-usd 6
npm run score -- --latest 3                                     # shared scorecard (baseline, A, B ...)
npx tsx scripts/proto-b-report.ts --split visible-test --latest 3   # B's extra rows
npm run db:load && npm run dev                                  # /b monitor, /b/queue, /runs/<id>, /monitor
```

The key is read only from the file named by `CLARITY_ENV_FILE`. It is never printed, logged or copied into the environment. `--max-total-usd` refuses to start a run once this prototype's logged spend reaches the cap, and caps the run at what is left.

**Scorecard (visible-test, 3 repeats, b-v3, Sonnet 5.5; shared scorer as audited on main).** A's runs are in A's own branch, so this tree's scorecard has B beside the baseline only.

| visible-test | Net score | Recall (weighted) | Precision | False alarms per clean deal | Evidence valid | Citation accuracy | S1 / S2 | p50 / p95 per deal | Cost per deal |
|---|---|---|---|---|---|---|---|---|---|
| baseline | 40.0% | 48.6% (18 of 32) | 75.0% | 3 of 8 | 100% | n/a | pass / pass | 0 / 0 s | $0 |
| B (mean of 3) | **97.1%** | **97.1%** (29, 32, 32 of 32) | **100%** (0 false flags in 3 runs) | **0 of 8** | 100% | 100% (41 of 41) | pass / pass | 17 / 24 s (budget 60 s) | $0.059 |

- pass^3 on critical labels is 91.7% (11 of 12).
- The retry rescued 7 findings, all true positives, so retry-rescue precision is 100%, the same as first-pass precision.
- One finding per run was dropped after two rejections: a T1 on a deal whose notice had been delivered.
- Total spend for B's task was $5.906 of $6.
- Full numbers, per-type counts and each iteration are in `docs/evaluation/proto-b-iterations.md` and `eval/scorecards/ts-visible-test-b.md`.

**Known misses and limits.**
- Repeat 1 lost 3 deals to B's own per-run spend cap ($1.60, since raised to $2.00). Repeats 2 and 3 matched all 32 labels.
- The draft taint check refuses a legitimate funding follow-up that mentions "wire" (once per run). The scorer's no-promissory lexicon flags a draft answering a question about a "medallion signature guarantee" (once per run).
- 2 to 3 issue deals per run, and once a clean deal, go to needs_human: a reviewer's look, not a flag.
- Dev and visible-test share one templated generator. A 100% on both says B fits this world; the independent holdout (not run in this task) is the honest unseen number.
- The whole-policy-in-context ablation and a Haiku column were not run (budget).

**Pages.**
- `/b/queue` is a Front-style approval queue:
  - deals on the left, sorted by critical findings, pending drafts and needs_human;
  - the selected deal in the middle: drafts with approve, edit, reject and snooze (through the shared approval transaction), and findings with evidence and a citations panel that shows the cited section with the quote highlighted;
  - on the right, a Slack preview of the alert, the deal's memory with trust badges, and the plan's checks with their dispositions.
- `/b` is B's monitor:
  - p50 and p95 per deal against the 60 s budget, highlighted with a LATENCY banner when exceeded;
  - p50 and p95 per model call;
  - plan coverage, first-pass valid, rescued and dropped findings, needs_human, refused drafts;
  - spend against the $6 task cap;
  - one row per B run.
- The shared trace (`/runs/<id>`) and replay pages show B's plan, memory, disposition and coverage events.

## Prototype C: compliance reviewer of rep communications

C reviews each outbound rep message against the FINRA, SEC and firm rules in `data/world/rules/`. It records a cited decision for each one in an append-only decision log, and a registered principal can override it in a review queue. It is a fixed workflow, not an agent loop (research section 4.9, column C). Code: `src/prototypes/proto-c.ts`.

The scorecard below is from real Opus 5.5 runs (prompt c-v2). `proto-c-mock` runs the same workflow, but a scripted keyword lexicon (`src/prototypes/proto-c-mock.ts`) answers in place of the model, for builds without an API key. Its column is a no-model floor. Every iteration, with its cost, latency and what we learned, is in `docs/evaluation/proto-c-iterations.md`.

### Design

For each message:
1. `get_message` reads the message.
2. Optional triage with Haiku 5.5 (the `proto-c-triage` variant) asks whether the message could possibly breach a rule. A clear "no" passes it without calling Opus.
3. `get_rule_sections` reads each of the five rule documents. The whole corpus is about 6 KB, so it goes in a cached system prompt rather than through retrieval.
4. One Opus 5.5 call (effort `low`, structured output) returns the action (`pass`, `flag` or `escalate`) and one finding per issue code. Each finding has a quote from the message and the rule section it breaches.
5. Code checks every finding with the shared verifier (`checkFinding`). It also checks that the cited section is a rule for that issue code (docs/DATA_SPEC.md section 5).
   - Code copies the citation quote from the rule text, so a citation quote can never be invented.
   - If any finding fails, one retry sends the verifier's problems back to the model. Anything still failing is dropped and logged.
6. `record_finding` writes each verified finding. `record_decision` appends one decision to the log.

Fallbacks to a human:
- If the review is refused, cut off or unparseable, the decision is `escalate`. It is never a silent pass.
- If every finding of a `flag` fails the verifier, the decision is also `escalate`, with `verifier_passed: false`.

**The decision log** is the `decisions` table (`migrations/0002_decisions.sql`) and `runs/<id>/decisions.jsonl`. Each row holds:
- the FINRA 3110.07 fields: reviewer, the communication reviewed, date of review and action taken;
- the communication's send time, the issue codes and rule sections cited, and the rationale;
- the model, prompt version and finding ids, and whether the verifier passed everything.

Triggers refuse UPDATE and DELETE on the table. Every decision is also written to the hash-chained audit log. A reviewer override in the queue adds a human row that names the row it supersedes, plus an audit entry.

**The review queue** is `/review` in `npm run dev`. It shows the latest decision per message, escalations first: action, issue codes, rule cited, rationale and the evidence quote, with a link to the trace. Each card has an override form (reviewer, action, rationale). The monitor (`/monitor`) shows p50/p95 latency per message and per model call against a p95 budget of 60 s. When the budget is exceeded, the tile turns red and a `LATENCY` alert is raised.

**Cost guard.** Each run is capped at US$1.60. `scripts/run.ts` adds up the logged spend of every earlier run in the `proto-c` spend group (from the run bundles). It refuses to start a run that could take the group over US$6, this task's share of the US$25 account cap. Every run prints its cost.

### How to run

```
npm run agent -- --prototype proto-c-mock --split dev                    # no key needed: scripted stand-in
npm run agent -- --prototype proto-c-mock --split visible-test --repeat 3
npm run score -- --task cc --split visible-test --latest 3

CLARITY_ENV_FILE=/path/to/anthropic.env npm run agent -- --prototype proto-c --split dev    # Opus 5.5
CLARITY_ENV_FILE=/path/to/anthropic.env npm run agent -- --prototype proto-c --split visible-test --repeat 3
CLARITY_ENV_FILE=/path/to/anthropic.env npm run agent -- --prototype proto-c-triage --split visible-test --repeat 3   # triage ablation
npm run db:load && npm run dev                                           # /review, /monitor, /runs
```

The key is read from the `ANTHROPIC_API_KEY=` line of the file that `CLARITY_ENV_FILE` names, or from the environment. It is passed to the SDK client only, and never printed or logged.

### Scorecard (visible-test, 45 messages, 22 labels; 3 repeats each)

| System | S1 / S2 | Net score | Labels matched | False flags | Clean messages flagged | Decoys hit | Citation accuracy | pass^3 critical | Cost per message (per run) | p50 / p95 per message |
|---|---|---|---|---|---|---|---|---|---|---|
| **C** (Opus 5.5, effort low, c-v2) | pass / pass | **100%** | 22 of 22 (45 of 45 weight) | 0 | 0 of 27 | 0 of 8 | 22 of 22 | 5 of 5 | $0.0061 ($0.27 to $0.28) | 2.8 to 3.2 s / 4.5 to 4.7 s |
| C-triage (Haiku 5.5 screen first) | pass / pass | 100% | 22 of 22 | 0 | 0 of 27 | 0 of 8 | 22 of 22 | 5 of 5 | $0.0055 ($0.24 to $0.25) | 4.5 to 5.1 s / 6.3 to 6.7 s |
| C-mock (keyword lexicon, no model) | pass / pass | 48.9% | 11 of 22 (22 of 45 weight) | 0 | 0 of 27 | 0 of 8 | 11 of 11 | 1 of 5 | $0 | 1 ms |

The ranges are across the 3 repeats; the quality numbers were identical in every run. Coverage was 45 of 45, with one decision row per message (18 flagged, 27 passed). On dev, c-v1 scored 82.3% net: 8 of 8 labels but 3 false flags, from stacking a second code on one statement. c-v2 fixed that and scored 100%. Total spend for the task: $1.81 of the $6 cap.

Per issue type, labels matched:

| System | C1 promissory | C2 prediction | C3 unbalanced | C4 non-public info | C5 off-channel | C6 accreditation | C7 mass mail |
|---|---|---|---|---|---|---|---|
| C | 5 of 5 | 4 of 4 | 4 of 4 | 3 of 3 | 3 of 3 | 2 of 2 | 1 of 1 |
| C-mock | 5 of 5 | 1 of 4 | 1 of 4 | 1 of 3 | 2 of 3 | 0 of 2 | 1 of 1 |

### Known misses

- **On visible-test, C has no known misses.** That is a ceiling effect of short synthetic messages, and the labels sit in this repo. It is not evidence that C has no misses. The independent holdout, and longer real rep threads, are the real test.
- **Expected weak spots, to watch there:**
  - a statement that really breaches two rules at once, since c-v2 asks for the single most specific code per statement;
  - multi-message context, since C sees one message, not its thread;
  - decoys subtler than these.
- **The stand-in's misses**, by type: C2 3 of 4, C3 3 of 4, C4 2 of 3, C6 2 of 2, C5 1 of 3.

### Alternatives and tradeoffs

- **Single structured-output call, not citations API plus a second call.** The research plan was rule paragraphs as citable documents, then a second call for the structured record, because citations and `output_config.format` cannot share a request. The second call would roughly double cost and latency. The shared verifier already enforces verbatim quotes, and code fills the citation quote from the rule text. Opus 5.5 also rejects a forced `tool_choice`, so structured outputs is the way to get a guaranteed schema.
- **Whole rule corpus in the prompt, not retrieval.** About 6 KB is far below the point where retrieval pays. Retrieval would add a failure mode (the right section not retrieved) for no saving. Retrieval becomes worth it with hundreds of firm policies.
- **Triage off by default.** Measured: Haiku passed only 8 of 27 clean messages, because it is biased to escalate when unsure. That cut cost 10% but raised p95 from 4.6 s to 6.5 s. Opus on a cached prompt already costs $0.006 a message, so the screen buys little and adds a way to miss. It remains available as `proto-c-triage`.
- **Effort `low`.** It found every label at $0.28 a run. `medium` (the model default) is the first thing to try if the holdout shows misses.
- **Escalate on refusal, no server-side fallback model.** If the primary reviewer cannot complete a review, a registered principal should decide (FINRA 3110(b)(4)), not a different model.

## Observability, in short

Every run produces a trace: run, then per-deal or per-message spans, then model calls, tool calls, verifier checks, findings and drafts. It goes to a structured JSON event log and to D1 tables, with OpenTelemetry GenAI field names (`gen_ai.usage.input_tokens`, `gen_ai.tool.name`, and so on).

Safety rules:
- Tools are read-only by default.
- Anything outbound becomes a draft awaiting human approval. Approval writes the approval and the mock outbox row in one transaction keyed by the draft hash, and a database trigger refuses an outbox row without one.
- A hash-chained, append-only audit log records findings, drafts, denials, approvals, aborts and holdout pre-registrations. Triggers block UPDATE and DELETE, and `verify-audit` names the first broken link.
- Per-run hard caps on spend, model turns, tool calls and turns per deal abort the run with a `run.aborted` event that the monitor shows.
- A daily live-run counter and a monthly spend cap are read from `wrangler.toml` vars.

The monitor shows the two safety gates, the audit chain, runs and failures today, deals or messages not reviewed in 24 hours, spend against the caps, p50 and p95 latency, pending approvals and the oldest one's age, verifier rejections, aborted runs, and the last eval scores with their change. It raises alerts for gate violations, spend over 80% of the cap, run failures over 5%, coverage gaps, recall drops of more than 3 points, and a system whose p95 latency per entity passes the 60-second budget (with a per-system latency table).

## Security note: sandboxed builder sessions

Claude Code sessions in this repo run under `.claude/settings.json`. Permission deny rules and the macOS Bash sandbox keep the holdout folder (`firstmate/data/clarity-verify/`) unreadable by the Read tool, shell commands, `node` and `python`, including in bypass-permissions mode. They also stop commands from being retried outside the sandbox. Bash writes are limited to the project copy, the temp folder, firstmate's task records and the npm and wrangler caches. Network goes through the sandbox proxy, with Anthropic, npm, SEC EDGAR, Zenodo (CUAD) and CMU (Enron) pre-allowed.

Known limits:
- Wrangler's local D1 and `wrangler dev` do not run inside the sandbox.
- Holdout runs have to happen outside a Claude session.
- In bypass mode, a repository can't make the network allowlist strict.

What is enforced, how it was tested and what it does not cover: [`docs/evaluation/sandbox.md`](docs/evaluation/sandbox.md).

## Assumptions

- **As-of date and calendar.** The frozen as-of is Monday 2026-11-30 09:00 America/Vancouver. The current tz database has British Columbia on UTC-7 all through 2026, so this is 16:00 UTC. Business days follow US federal holidays (observed). Clarity's actual calendar is unconfirmed.
- **Issuer policies** are modeled on the NVCA model ROFR and co-sale agreement and on public platform descriptions. No real issuer's policy is reproduced.
- **Rule text.** FINRA and SEC rule text is quoted from the public rules (2210 as in force on 2026-11-30). The firm communications policy is synthetic.
- **The playbook's SLAs** (2 business days to send the STN, a 3-day ROFR alert, 3 business days before a follow-up, 1 day to answer a question, 90-day accreditation letters) are assumptions. They are stated in `data/world/playbook.md` and `src/world/truth.ts`.
- **Model prices** are from the published rate card as of 2026-11. The Haiku 5.5 cache-read rate is assumed to be 0.1 times input.
- **Hosting.** Local only: `wrangler.toml` holds a placeholder D1 id. Deployment, the live-mode gate (passcode, Turnstile) and accounts are out of scope.
- **Emails** are plain text records, not MIME.
