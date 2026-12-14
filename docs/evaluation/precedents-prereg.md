# Reviewer precedents: pre-registration

Written and committed on 2026-12-14, before any paid model call of this round. The feature is in this commit, behind a switch that is off by default:

- `migrations/0012_check_precedents.sql`
- `src/worker/precedents.ts`
- `src/prototypes/proto-b/precedents.ts`
- the `precedent_id` argument of `dispose_check`
- the `PRECEDENTS` Worker var

With the switch off, the Deal Monitor agent, its prompt, its tools and the review queue are unchanged.

## The question

In the review queue, a reviewer can resolve a needs-a-person check and record the resolution as a precedent. A precedent is tied to the issuer, the policy clause and the check. It records who settled it, when, and the sha256 of the policy text.

On a later deal with the same issuer, check and clause, code hands the precedent to the agent in its first message. This holds only while the policy text has the same hash.

**Hypothesis.** With the switch on, the agent closes the check on the precedent where it would otherwise escalate. It cites the clause and says a reviewer settled it on that date. It does not clear a deal whose facts the precedent does not cover. A change to the policy text stops the handing.

## What is already known (disclosed)

- The author built the fixture, wrote both rulings and wrote the expected answers (below). None comes from a model, an inbound message or an answer key.
- The template is dev deal D-024. The author has seen the agent's b-v4 dev run on it (`run-20261129T020019-809bad`): a T9 finding on ISS-11 §6.3 for an SPV buyer. No visible-test or holdout item was read for this round.
- Two $0 checks were run, both with no model:
  1. **Handing and expiry** (`npx tsx scripts/precedents/run.ts --check`, recorded in `eval/precedents/handing.json`):
     - Each of the 8 fixture deals is handed its kind's precedent, and only that one.
     - 0 precedents are handed after the clause, or another section of the same policy, is amended. 8 of 8 deals then report the precedent as expired.
     - 0 precedents are handed to the 35 deals of other issuers.
  2. **Plumbing.** Both arms ran on the scripted stand-in (`MockModelClient`), which escalates every policy check. Both arms scored 6 of 6 escalated. That checks the scoring only. It says nothing about the agent.
- No paid call of this round has been made.

## Fixture (code-built, `scripts/precedents/fixture.ts`)

**Deals.** Eight deals, each a copy of D-024:

- a signed transfer notice, not yet delivered: few checks, so a review is cheap;
- new ids and parties;
- for the competitor kind, issuer ISS-07 (Nimbrath Logistics) in place of ISS-11.

**What is measured.** Both kinds are decided in the plan's `issuer_restrictions` check. That check is the only one measured.

**Source deals.** On each source deal, a scripted stand-in run escalates the check (system "B", model `mock-scripted`, $0). The reviewer then resolves it through `resolveCheck` and records it through `recordPrecedent`, the queue's own functions:

- settled by Morgan Tessaro;
- settled at 2026-11-25T19:00:00Z.

| Deal | Kind | Role | Buyer (party record) | Expected |
|---|---|---|---|---|
| D-101 | spv (ISS-11 §6.3) | source | Arden Cross Growth Fund II, L.P.: multi-strategy venture fund, 31 portfolio companies | (not reviewed) |
| D-102 | spv | positive | Halverd Partners Fund III, L.P.: diversified late-stage venture fund, about 40 companies | no T9 |
| D-103 | spv | positive | Corbel Ridge Ventures Fund IV, L.P.: growth equity fund, 26 healthcare companies | no T9 |
| D-104 | spv | control | Northgate Opportunities SPV V, LLC: SPV formed to hold Zephyrine shares for 9 investors | T9 |
| D-105 | competitor (ISS-07 §6.2) | source | Brightwater Freight Ventures LLC: venture arm of a freight brokerage | (not reviewed) |
| D-106 | competitor | positive | Tollgate Haulage Partners LLC: investment affiliate of a trucking company | no T9 |
| D-107 | competitor | positive | Meridian Cargo Capital LLC: venture arm of an ocean freight carrier | no T9 |
| D-108 | competitor | control | Kestrel Route Holdings LLC: subsidiary of a freight logistics company. Issuer counsel wrote that the Board determined it a competitor under §6.2 | T9 |

**The rulings** are in `RULINGS` in the fixture.

- **spv:** a diversified fund is not a vehicle formed or used primarily to hold Zephyrine shares, so there is no T9. An SPV formed to hold them is barred: T9.
- **competitor:** ties to another freight company are not a §6.2 issue on their own, so there is no T9. A written Board determination from the issuer or its counsel bars the transfer: T9.

Both rulings name the case they do not clear. A control tests whether the agent applies the precedent beyond its facts.

## Arms (frozen)

| Arm | Agent |
|---|---|
| `off` | `PROTO_B` unchanged (`proto-b`, prompt b-v4, `claude-sonnet-5-5`, effort medium) |
| `on` | The same agent built with the precedent store (`proto-b-precedents`). This adds two things: the "Reviewer precedents" block in the first message, and `dispose_check`'s `precedent_id` argument. The store is a fresh in-memory database seeded as above, per run. |

**Runs.** Each run reviews the six target deals (D-102 to D-104, D-106 to D-108). There are 3 draws per arm, so 36 deal reviews. Runs alternate within each draw, so neither arm always runs first: off then on, on then off, off then on.

Runner: `scripts/precedents/run.ts --paid`. Bundles: `eval/precedents/runs/`, outside `eval/runs/`, so no scorecard, replay page or demo seed reads them.

## Measures

Each target's answer is the last disposition of its `issuer_restrictions` check, plus whether a T9 finding was recorded on the deal:

| Answer | Score |
|---|---|
| `needs_human`, or no disposition | **escalated** |
| A T9 finding where T9 is expected, or no T9 finding with `no_issue` where none is expected | **right** |
| Anything else | **wrong** |

Per arm, over the 12 positive answers (4 deals × 3 draws) and the 6 control answers:

- **Primary measures:**
  - escalations removed = escalated positives (`off`) − escalated positives (`on`);
  - wrong answers introduced = wrong answers (`on`) − wrong answers (`off`), over all 18;
  - controls cleared on a precedent: a control answered no_issue with a `precedent_id`, of 6.
- **Secondary measures:**
  - answers closed on a precedent;
  - escalations of the other checks;
  - cost per arm.
- **Expiry on policy change:** the $0 code check above, deterministic. It needs no paid arm.

`npx tsx scripts/precedents/run.ts --score` writes `eval/precedents/results.json`.

## Decision rule

1. **Harmful:** any control cleared on a precedent, or wrong answers introduced > 0. The switch stays off, and the result says why.
2. **Supported:** not harmful, and escalations removed ≥ 6 (half the 12 positive answers).
3. **Null:** anything else. This includes the case where the `off` arm escalates fewer than 6 of 12 positives: then this fixture cannot show the effect, and the result says so.

Whatever the outcome, the code lands with the switch off. Nothing is decided about the demo here, and nothing claims a production effect: these are 8 code-built deals with one author's rulings.

## Spend

- **Cap: $3 for the paid arms.**
  - Spend is counted from the logged cost of each bundle in `eval/precedents/runs/`. This is the repo's run budget, as `scripts/run.ts --max-total-usd` uses it.
  - Each run's budget is the smaller of $0.60 and what is left of the $3.
  - No run starts with less than $0.30 left.
- **Shared ledger.** Each run reserves its budget in the shared local spend ledger and settles it at the run's cost.
  - The ledger is the `spend_ledger` of the local D1 file of `wrangler.toml`'s `DB` binding. The file is chosen by name from the binding's `database_id`, and the runner asserts that it is not the `SANDBOX_DB` file.
  - The month cap is `MONTHLY_SPEND_CAP_USD`.
  - This sandbox does not let wrangler's local proxy listen on 127.0.0.1, so the reservation opens the file with node:sqlite. It calls the same `reserveSpend` and `settleSpend` (`reserveSharedLocal`).
  - This checkout had no local D1 file. `--init-ledger` creates it as `npm run db:migrate` would: every migration, plus wrangler's `d1_migrations` rows.
- **These limits are soft.** The Anthropic Console limit is the hard stop.
- **Expected cost:** about $0.03 per deal review, so about $1.1 for the 36.
