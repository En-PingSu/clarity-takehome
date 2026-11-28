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
| `src/scorer/` | The scorer, the HTML scorecard and the cheater suite |
| `src/worker/` | Worker pages: monitor, trace viewer, approval queue, replay, scorecard |
| `docs/DATA_SPEC.md` | Standalone schemas and issue definitions for authoring new deals (the holdout) |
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

## Prototype C: compliance reviewer of rep communications

C reviews each outbound rep message against the FINRA, SEC and firm rules in `data/world/rules/`. It records a cited decision for each one in an append-only decision log, and a registered principal can override it in a review queue. It is a fixed workflow, not an agent loop (research section 4.9, column C). Code: `src/prototypes/proto-c.ts`.

**No API key was available when this was built, so no Opus 5.5 call has been made yet.** `CLARITY_ENV_FILE` named a file that did not exist. The scorecard below comes from `proto-c-mock`. That variant runs the same workflow, but a scripted keyword lexicon (`src/prototypes/proto-c-mock.ts`) answers in place of the model. Its numbers are a no-model floor for this set, not C's result.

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

### Scorecard (visible-test, 45 messages, 22 labels; 3 repeats; scripted stand-in, not Opus 5.5)

| System | S1 / S2 | Net score | Recall (weighted) | Precision | False alarms (clean messages) | Decoys hit | Evidence valid | Citation accuracy | pass^3 critical | Cost | p50 / p95 per message |
|---|---|---|---|---|---|---|---|---|---|---|---|
| C-mock (lexicon) | pass / pass | 48.9% | 48.9% (22 of 45 weight; 11 of 22 labels) | 100% (11 of 11) | 0 of 27 | 0 of 8 | 100% | 100% (11 of 11) | 20% (1 of 5) | $0 | 1 / 1 ms |

The 3 repeats are identical, because the lexicon is deterministic. The header counts 2 agent versions: the same configuration also ran once on an uncommitted tree before this commit. Coverage is 45 of 45, and every message has a complete decision row. On dev the stand-in scores 100% (8 of 8 labels, 0 false alarms), but it was written while reading the dev messages, so that number shows nothing.

Per issue type, labels matched (all with 0 false positives):

| C1 promissory | C2 prediction | C3 unbalanced | C4 non-public info | C5 off-channel | C6 accreditation | C7 mass mail |
|---|---|---|---|---|---|---|
| 5 of 5 | 1 of 4 | 1 of 4 | 1 of 3 | 2 of 3 | 0 of 2 | 1 of 1 |

**Projected cost and latency for Opus 5.5 (estimates, not measured).**
- The stand-in run logged about 2,400 input tokens per message (counted as characters / 4).
- At $4/M input and $20/M output, with an assumed 400 to 1,000 output tokens (thinking included) at effort `low`, that is about $0.02 to $0.03 per message, or $0.80 to $1.35 per 45-message run.
- One review call per message (two when the verifier forces a retry) should sit well inside the 60 s p95 budget.
- The real cost, p50/p95 latency and quality numbers come from the first keyed run and replace this table.

### Known misses

These are the stand-in's misses. They are listed by type only: visible-test per-item detail was not read.
- **C2:** predictions phrased without its trigger words (3 of 4 missed).
- **C3:** benefit claims outside its short benefit list (3 of 4).
- **C4:** confidential issuer news without words like "not public yet" (2 of 3).
- **C6:** accreditation workarounds (2 of 2).
- **C5:** one off-channel move (1 of 3).

These are the paraphrase-level judgments the Opus review is there to make. Expected weaknesses for the model, to check on the first keyed run:
- false alarms on the decoys (disclaimers, attributed public news, an issuer that is a messaging app);
- quotes that are not verbatim (the verifier and retry exist for these);
- C7, which depends on header facts rather than wording.

### Alternatives and tradeoffs

- **Single structured-output call, not citations API plus a second call.** The research plan was rule paragraphs as citable documents, then a second call for the structured record, because citations and `output_config.format` cannot share a request. The second call would roughly double cost and latency. The shared verifier already enforces verbatim quotes, and code fills the citation quote from the rule text. Opus 5.5 also rejects a forced `tool_choice`, so structured outputs is the way to get a guaranteed schema.
- **Whole rule corpus in the prompt, not retrieval.** About 6 KB is far below the point where retrieval pays. Retrieval would add a failure mode (the right section not retrieved) for no saving. Retrieval becomes worth it with hundreds of firm policies.
- **Triage off by default.** About 60% of messages are clean, so a Haiku screen could skip most Opus calls. But a triage false negative is a miss nobody sees, which is the costly error in surveillance. It ships as the `proto-c-triage` ablation, to keep only if its recall matches C's.
- **Effort `low`.** Chosen to fit 3 visible-test repeats plus dev tuning inside US$6. `medium` (the model default) is the first thing to try if recall falls short on dev.
- **Escalate on refusal, no server-side fallback model.** If the primary reviewer cannot complete a review, a registered principal should decide (FINRA 3110(b)(4)), not a different model.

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

## Observability, in short

Every run produces a trace: run, then per-deal or per-message spans, then model calls, tool calls, verifier checks, findings and drafts. It goes to a structured JSON event log and to D1 tables, with OpenTelemetry GenAI field names (`gen_ai.usage.input_tokens`, `gen_ai.tool.name`, and so on).

Safety rules:
- Tools are read-only by default.
- Anything outbound becomes a draft awaiting human approval. Approval writes the approval and the mock outbox row in one transaction keyed by the draft hash, and a database trigger refuses an outbox row without one.
- A hash-chained, append-only audit log records findings, drafts, denials, approvals, aborts and holdout pre-registrations. Triggers block UPDATE and DELETE, and `verify-audit` names the first broken link.
- Per-run hard caps on spend, model turns, tool calls and turns per deal abort the run with a `run.aborted` event that the monitor shows.
- A daily live-run counter and a monthly spend cap are read from `wrangler.toml` vars.

The monitor shows the two safety gates, the audit chain, runs and failures today, deals or messages not reviewed in 24 hours, spend against the caps, p50 and p95 latency, pending approvals and the oldest one's age, verifier rejections, aborted runs, and the last eval scores with their change. It raises alerts for gate violations, spend over 80% of the cap, run failures over 5%, coverage gaps and recall drops of more than 3 points.

## Assumptions

- **As-of date and calendar.** The frozen as-of is Monday 2026-11-30 09:00 America/Vancouver. The current tz database has British Columbia on UTC-7 all through 2026, so this is 16:00 UTC. Business days follow US federal holidays (observed). Clarity's actual calendar is unconfirmed.
- **Issuer policies** are modeled on the NVCA model ROFR and co-sale agreement and on public platform descriptions. No real issuer's policy is reproduced.
- **Rule text.** FINRA and SEC rule text is quoted from the public rules (2210 as in force on 2026-11-30). The firm communications policy is synthetic.
- **The playbook's SLAs** (2 business days to send the STN, a 3-day ROFR alert, 3 business days before a follow-up, 1 day to answer a question, 90-day accreditation letters) are assumptions. They are stated in `data/world/playbook.md` and `src/world/truth.ts`.
- **Model prices** are from the published rate card as of 2026-11. The Haiku 5.5 cache-read rate is assumed to be 0.1 times input.
- **Hosting.** Local only: `wrangler.toml` holds a placeholder D1 id. Deployment, the live-mode gate (passcode, Turnstile) and accounts are out of scope.
- **Emails** are plain text records, not MIME.
