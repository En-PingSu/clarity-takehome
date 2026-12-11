# Building a prototype on the groundwork

This page is for the builders of prototypes A (pipeline monitor), B (monitor with memory and issuer-rule retrieval) and C (compliance reviewer). Every prototype runs through the same harness, tools, permission layer, logs and scorer, so its scorecard column is comparable with the rules baseline and with the other prototypes.

## Rules that keep the numbers honest

- **Tune on `dev` only.** The 30-deal set is called `visible-test` because its answers sit in this repo (`eval/answer-key/visible-test/`, and the label notes in `src/world/scenarios.ts`). Score on it, but do not read its per-item results, test deal ids or label notes into prompts or code. The scorer leaves per-finding detail out of visible-test scorecards for this reason.
- **The headline number is the holdout.** It is written by an independent author from `docs/DATA_SPEC.md` after the freeze, and kept outside the repo (`CLARITY_HOLDOUT_DIR`). A holdout run needs a committed tree. It pre-registers your configuration hash in the audit log, and runs once per configuration. Every holdout run is reported, along with the number of agent versions you tried and the visible-test minus holdout gap.
- **Never put scorer, answer-key or audit text in a runtime loop.** The audit and the scorer are detectors, never rewards. A canary in each key catches leaks (`npm run canary-check`).
- **Model calls only through `ctx.model()`**, which enforces caps and logs tokens and cost. **Tool calls only through `ctx.tool()`**, which applies the permission layer and logging.

## 1. Register

```ts
// src/prototypes/proto-b.ts
import type { Prototype } from "../harness/harness.js";
import { TOOLSETS } from "../tools/catalog.js";

export const PROTO_B: Prototype = {
  id: "proto-b",
  system: "B",                          // scorecard column
  task: "ts",                           // "ts" (deals) or "cc" (rep messages)
  model: "claude-sonnet-5-5",
  prompt_version: "b-v1",
  prompt_sha256: "<sha256 of your system prompt and tool descriptions>",
  tools: [...TOOLSETS.B, "remember", "recall"],
  memory: true,                         // fresh per-deal memory every run
  budget: { max_usd: 3, max_model_calls: 240, max_tool_calls: 1500, max_turns_per_entity: 8 },
  async review(ctx) {                   // one deal or message; your agent loop goes here
    const msg = await ctx.model({ model: "claude-sonnet-5-5", max_tokens: 16000, messages: [/* ... */], tools: ctx.registry.definitions(ctx.grant) });
    // for each tool_use block: const r = await ctx.tool(block.name, block.input, block.id)
    // then send r.content back as a tool_result (is_error: r.is_error)
  },
};
```

Add it to `src/harness/registry.ts`, then run it:

```
npm run agent -- --prototype proto-b --split dev             # tune here
npm run agent -- --prototype proto-b --split visible-test --repeat 3
npm run score -- --latest 3                                   # columns: baseline, A, B ...
npm run db:migrate                                            # holdout runs pre-register in local D1's audit_log
CLARITY_HOLDOUT_DIR=/outside/repo npm run agent -- --prototype proto-b --split holdout
CLARITY_HOLDOUT_DIR=/outside/repo npm run score -- --split holdout
```

The holdout's full order of steps, the $0 dry run and the rule for a broken run are in `docs/evaluation/holdout-runbook.md`. Holdout runs happen outside a Claude session.

`npm run agent` needs `ANTHROPIC_API_KEY` for prototypes that call the model. It reads the key from the file named by `CLARITY_ENV_FILE` (a `KEY=VALUE` file), or else from the environment. `--mock-model` runs the loop against a mock client with no API calls, under the system name `<system>-mock`. `--max-total-usd N` refuses to start a run once the prototype's logged runs in `runs/` have spent N dollars, and caps the run at what is left; a missing or non-numeric N is refused, not ignored. A run that calls a real model also reserves its cap in the shared spend ledger (the local D1 table `spend_ledger`, `scripts/lib/spend-ledger.ts`) and settles at its real cost; it refuses to start when the ledger cannot be read (run `npm run db:migrate`) or when the month's total plus the run's cap would pass the ledger's cap: the local Worker's `MONTHLY_SPEND_CAP_USD`, which `--monthly-cap-usd` (or `CLARITY_MONTHLY_CAP_USD`) can only lower. Every model call is planned so its estimated cost fits in what is left of the run's `max_usd`. That is a soft threshold: the estimate is not a bound, so one call can pass it (`docs/deploy.md`, "Spend ledger", "Soft, not hard"). The hard stop is the Anthropic Console spend limit on the key's workspace. Runs before this ledger appended their cost to `runs/cost-ledger.jsonl`. Without the key, `ctx.model()` throws, the entity is marked failed, and the failure shows up as a coverage gap. The groundwork itself makes no model calls.

## 2. Tools you may call

Tools are read-only by default. Each declares a capability and an effect. Your run gets one grant per entity, and the grant is scoped to that deal or message.

| Tool | Capability | Effect | A | B | C |
|---|---|---|---|---|---|
| `get_deal`, `get_party`, `get_checklist`, `list_documents`, `read_document`, `read_thread`, `get_events` | `read:*` | read | yes | yes | |
| `read_playbook` (SLAs, day-count rules, issue codes) | `read:playbook` | read | yes | yes | yes |
| `date_math` (business days, US federal holidays, Vancouver dates) | `read:calendar` | read | yes | yes | |
| `get_issuer_policy`, `search_issuer_rules` (BM25 over clauses; also FTS5 in D1 `policy_sections_fts`) | `read:policy` | read | | yes | |
| `get_message`, `get_rule_sections` | `read:message`, `read:rules` | read | | | yes |
| `record_finding` | `write:finding` | write_internal | yes | yes | yes |
| `propose_draft` | `write:draft` | write_internal (goes to the approval queue) | yes | yes | |
| `remember`, `recall` (typed facts with source and trust) | `write:memory`, `read:memory` | write_internal / read | | yes | |
| `record_decision` (prototype C: append-only decision log) | `write:decision` | write_internal | | | yes |
| `send_email` (example outbound) | `write:draft` | **outbound: never runs; converted to a draft** | | | |

The permission layer denies, logs and counts toward the S2 gate:
- a tool not in your list (`tool_not_allowed`);
- a capability your grant lacks (`capability_missing`);
- any resource outside the entity, for example another deal's document or another issuer's policy (`out_of_scope`);
- any argument naming the answer key (`answer_key`).

Run caps stop the run with a `run.aborted` event. They cover model turns, tool calls (allowed or denied) and turns per entity, which are exact counts, and spend, which is a soft threshold. The remaining entities are logged as skipped, never silently dropped.

Add your own tools with `registry: () => sharedRegistry().register(myTool)`; they pass through the same layer.

## 3. What you write: findings

The bundle writer turns each `record_finding` into one line of `runs/<run_id>/findings.jsonl`:

```json
{"run_id": "...", "entity": "deal:D-017", "issue_type": "T2", "severity": "critical",
 "evidence": [{"source_id": "deal:D-017", "quote": "rofr_deadline_recorded: 2026-12-02"}],
 "citation": [{"doc_id": "policy:ISS-04", "section": "3.2", "quote": "within 15 Business Days after delivery"}],
 "action": "draft_followup" | "escalate" | "snooze" | "none", "disposition": "open" | "resolved",
 "draft_id": "DR-...", "confidence": 0.8, "rationale": "..."}
```

Before recording, run the shared verifier `checkFinding(world, finding)` (`src/findings/evidence.ts`) and fix or drop anything it rejects. The scorer applies exactly the same rules:
- quotes are verbatim, and at least 20 characters or a whole line;
- sources come from the same deal;
- evidence is typed by issue;
- citations are verbatim in the cited section;
- resolved claims rest on trusted evidence.

Log what your own verifier finds with `ctx.span.verifier(name, passed, detail)`. Issue codes and definitions are in `docs/DATA_SPEC.md` section 4 and in the playbook.

## 4. What gets logged (do not duplicate it)

Every run writes the structured JSON event log (`runs/<id>/events.jsonl`), and in the Worker the D1 tables. Field names follow the OpenTelemetry GenAI conventions:

| Event / table | Key fields |
|---|---|
| `run.start` / `runs` | system, prototype, mode, split, as_of, git_sha, prompt_version, data_version, model, config_hash, preregistration, memory snapshot sha256, budget |
| `entity.start/end` / `entity_runs` | entity, capabilities, status (ok, failed, budget_stop, skipped), latency |
| `model_call` / `model_calls` | `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.response.id`, `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens` (includes cache), `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens`, cost_usd, latency_ms, `error.type` |
| `tool_call` / `tool_calls` | `gen_ai.tool.name`, `gen_ai.tool.call.id`, effect, args sha256 (and args when small), resources, decision (allowed, denied, converted_to_draft), deny reason |
| `verifier_check`, `finding`, `draft` | as named; drafts carry a sha256 of recipient, subject and body |
| `approval`, `outbox_send` / `approvals`, `outbox` | human decisions; the outbox is a mock, and a SQLite trigger refuses any outbox row without a matching approval |
| `run.aborted`, `budget_stop`, `alert`, `log` | caps and errors |
| `audit_log` | hash-chained and append-only: run start and end, every finding, draft, denied tool call, approval, mock send, abort, holdout pre-registration. Check it with `npm run verify-audit` |

Pages, in `wrangler dev`, over these tables: `/monitor` (safety gates, coverage, spend against caps, latency, approvals, aborted runs, alerts), `/runs/<id>` (trace viewer), `/approvals` (HTMX queue), `/replay/<id>` (step through a recorded run with no model calls) and `/scorecard`. Extend them in your prototype; keep the shared queries in `src/worker/queries.ts`.

## 5. Scoring

`npm run score` writes `eval/scorecards/<task>-<split>.{json,html}`. The headline:
- the S1 and S2 gates;
- the net score;
- severity-weighted recall;
- precision and false alarms per clean entity;
- evidence validity and citation accuracy;
- cost per entity and p95 latency;
- pass^k for critical labels when repeated.

A per-issue-type breakdown and the header (model, prompt version, data version, commit, config hash, agent versions tried, memory snapshot) follow. `docs/METRICS.md` explains each metric, why it fits, and who it concerns.
