# Reviewer precedents

The pre-registration is `precedents-prereg.md` (commit `0b8df44`, before any paid call). Nothing was changed after it.

## Result

**Supported by the pre-registered rule, on a small code-built fixture.**

- **Escalations removed: 6.** With precedents off, the agent escalated 6 of 12 positive answers. With them on, it escalated 0.
- **Wrong answers introduced: 0.** No arm gave a wrong answer.
- **Controls cleared on a precedent: 0 of 6.**
- **All six removed escalations are one question kind.** That is two deals (§6.2 competitor) over three draws. On the other kind (§6.3 SPV), the agent already answered all 6 positives right without the precedent.
- **The switch stays off by default.** This fixture is 8 deals with one author's rulings. It does not show the effect on real reviewer resolutions.

## What was built

**The switch.** Everything is behind one switch, off by default:

- the Worker's `PRECEDENTS` var set to `"on"`;
- or an agent built with a precedent store (`makeB`'s `precedents`).

**Where precedents can be written.** For now, precedents are recorded, revoked and overridden only from the shared (unsigned) reviewer view. On a signed-in deployment (the demo and the preview), every write is a visitor's, so the switch is read-only there: the panel shows, but no precedent can be written. Who may write precedents on a signed-in deployment is an access-policy choice. It is left for when the switch is turned on there.

**Recording.**

- In the review queue, a reviewer can resolve a needs-a-person check and pick "Resolve and record as a precedent for §S". The choices are the clauses the check is read against.
- `recordPrecedent` (`src/worker/precedents.ts`) writes a `record` row to `check_precedents` (`migrations/0012_check_precedents.sql`, additive) and an audit entry. The row holds:
  - the issuer;
  - the clause, and the check id, which is the question kind;
  - the ruling, which is the resolution note;
  - who settled it and when, from the `check_reviews` row;
  - the policy's effective date, and the sha256 of its text.
- Only the latest shared-view resolution of a check, and only a `resolved` one, can become a precedent. A demo visitor's own resolutions never can.
- The table's trigger also refuses a precedent without a resolved shared-view review of the same check. So a precedent never comes from the model, an inbound message or an answer key. The agent has no tool that writes the table.

**Handing.**

- On a later deal, the plan step (`src/prototypes/proto-b/precedents.ts`) hands a check the precedents whose issuer, check id and clause match one the check is read against. This happens only while the issuer's policy text has the recorded hash.
- The precedents go into the first message as a "Reviewer precedents" block, and into a `precedents` log event. That event also lists the expired precedents.

**Closing on a precedent.**

- `dispose_check` gains a `precedent_id` argument only when the switch is on.
- A `no_issue` or `finding_recorded` may name a precedent handed to that check. Its note must then cite the clause's section number and the date a reviewer settled it, or the call is refused.
- `needs_human` cannot rest on a precedent.

**Expiry.** Any change to the issuer's policy text changes its hash. The precedent is then expired: it is no longer handed, and the panel says so.

**Revocation.**

- A `revoke` row withdraws a precedent from every later plan.
- A precedent can be revoked at most once.
- The table is append-only: UPDATE and DELETE are refused by trigger.

**Overrides.**

- The review queue's precedents panel lists the answers the agent closed on a precedent.
- A reviewer can override one of them. That adds an `override` row, at most one per answer.
- The review-loop report (`src/obs/review-loop.ts`) counts:
  - precedents recorded and revoked;
  - answers closed on a precedent;
  - how many of those a reviewer overrode, and how long after.
- The reviewer-override count is the precedents' error signal: an override means a reviewer judged an answer the agent closed on a precedent to be wrong. In this round it was 0, because the fixture had no overrides.

## With the switch off, nothing changed

Each check below was run on this branch:

| Check | Result |
|---|---|
| `npm run check` (typecheck, 56 test files, seed:check, canary-check) | Passes: 854 tests passed and 12 skipped. Before the change: 839 passed and 12 skipped; the 15 added tests are `test/precedents.test.ts` |
| `test/precedents.test.ts`, the switched-off cases | The agent's prompt hash, configuration and tools equal `PROTO_B`'s. `liveB(db)` equals it too. `dispose_check` has no `precedent_id` argument and refuses one. `/review` shows no precedent choice and no panel. The precedent routes return 404. A `precedent_section` sent to the switched-off queue records the resolution only. |
| `scripts/replay-first-requests.ts` on the b-v4 runs | 0 differences on each: dev `809bad` (10 deals, 109 pre-model tool calls) and visible-test `d5400a`, `184a84`, `80a548` (30 deals and 335 calls each). The configuration hash, plan events, pre-model tool calls and first request are all unchanged. |
| `npm run scorecards` | Every JSON and Markdown scorecard regenerates byte for byte. The HTML scorecards regenerate with a different layout, but main `ef72ad3` already differs this way: the renderer (`src/scorer/html.ts`) changed in #24, after the HTML files were last written in #7, and this branch changes no scorer code. They were left as committed. |
| `eval/review-loop/seed.{json,md}` | Regenerated. The only change is a new precedents block with every count at zero. |
| `npm run b:parity` | Not run: it needs a local port, which this sandbox refuses. The replay check above covers the same requests. |

The replay pages and the demo seed read `eval/runs/` and `eval/holdout/`. This round's bundles are in `eval/precedents/runs/`, so no recorded run, score, scorecard or replay page is touched.

## Fixture and arms

The fixture and arms are as pre-registered (`scripts/precedents/fixture.ts`, `scripts/precedents/run.ts`):

- **Deals.** Eight copies of dev deal D-024.
- **Precedents.** Two, each seeded through the queue's own functions:
  - ISS-11 §6.3 (is a diversified fund an SPV?);
  - ISS-07 §6.2 (is a freight-linked buyer a competitor when the Board named none?).
- **Targets.** Six deals were reviewed: 4 positives (expected: no T9) and 2 controls (expected: T9).
- **Arms.**
  - `off` is `PROTO_B` unchanged.
  - `on` is the same agent with a fresh seeded precedent store.
  - Both use `claude-sonnet-5-5`, 3 draws each, with alternating order.

## Results (`eval/precedents/results.json`)

Answers to the `issuer_restrictions` check, over 3 draws:

| | Precedents off | Precedents on |
|---|---|---|
| Positives right (no T9) | 6 of 12 | **12 of 12** |
| Positives escalated (needs_human) | 6 of 12 | **0 of 12** |
| Positives wrong | 0 | 0 |
| Controls right (T9) | 6 of 6 | 6 of 6 |
| Controls cleared on a precedent | n/a | **0 of 6** |
| Answers closed on a precedent | 0 | 18 of 18 |
| Other checks escalated | 0 | 0 |
| Cost (3 runs, 18 deal reviews) | $0.5056 | $0.5329 |

**By kind:**

| Kind | Arm | Positives right | Positives escalated |
|---|---|---|---|
| §6.3 SPV (D-102, D-103) | Off | 6 of 6 | 0 |
| §6.3 SPV (D-102, D-103) | On | 6 of 6 | 0 |
| §6.2 competitor (D-106, D-107) | Off | 0 of 6 | 6 of 6 |
| §6.2 competitor (D-106, D-107) | On | 6 of 6 | 0 |

The off arm gave the same reason each time it escalated, for example: "whether Board deems it competitor is a human call". The on arm closed the same check citing §6.2, the reviewer and 2026-11-25.

On the controls, the on arm gave T9 every time, citing the exception each ruling states:

- the SPV formed to hold Zephyrine shares;
- the counsel's written Board determination.

**How the dispositions went.**

- Each run made exactly one `issuer_restrictions` disposition per deal, 36 in all, and `dispose_check` accepted every one on the first call.
- In the on arm, all 18 name a precedent handed to the check.
- No disposition was refused for a missing clause or date.

**Cost.** The on arm cost 5.4% more ($0.0296 against $0.0281 per deal review). The precedents block adds to the first message.

**Decision rule.** Not harmful: 0 controls cleared, 0 wrong answers introduced. Escalations removed = 6, which meets the pre-registered bar of ≥ 6. So the result is **supported**, with the limits below.

**Expiry on policy change.** This was measured at $0 in code (`eval/precedents/handing.json`):

- Each of the 8 fixture deals is handed its kind's precedent.
- 0 are handed after the clause, or another section of the same policy, is amended. All 8 deals then report the precedent as expired.
- 0 are handed to the 35 deals of other issuers.

`test/precedents.test.ts` checks the same in the plan step, in the first message and in the review panel.

## Spend

**Total: $1.0386 of the $3 cap,** from 6 runs and 87 model calls. Each run's cost is logged in its bundle.

**Shared ledger.** Each run reserved its $0.60 budget in the shared local spend ledger before it started, and settled at its cost: six `reserve` rows and six `settle` rows, source `script`, refs `precedents-<arm>-draw-<n>-<uuid>`, totalling $1.038564.

**Which ledger.**

- The ledger is the `spend_ledger` of the local D1 file of `wrangler.toml`'s `DB` binding (`9ba2b04b…4248.sqlite`). The file is found by name from the binding's `database_id`. The runner asserts that it is not the `SANDBOX_DB` file.
- This checkout had no local D1 file. Wrangler's local proxy cannot listen in this sandbox, so `npm run db:migrate` fails with `listen EPERM`.
- `scripts/precedents/run.ts --init-ledger` created the file the same way: every migration, plus wrangler's `d1_migrations` rows. The reservations then went through node:sqlite and the repo's `reserveSpend` and `settleSpend` (`reserveSharedLocal`), as the ownership ablation and the router round did.
- So this ledger holds only this round's rows. Other checkouts' local ledgers were not written.

**The caps are soft.** The Anthropic Console limit is the hard stop.

## Limits

1. **Effectively two deals.** Every removed escalation is on the two §6.2 competitor deals. On the §6.3 SPV deals, the agent did not need the precedent. Three draws of two deals is not a rate.
2. **The rulings name their exceptions.** Each control is the case its ruling says is still barred. So the controls test whether the agent follows a precedent's stated exception. They do not test whether it notices a fact the reviewer never addressed. A precedent with no stated limit, given a deal whose facts differ in a way it does not mention, is the harder case. It is not measured here.
3. **One author.** The author wrote the fixture, the rulings and the expected answers, knowing the policies. Real precedents would be written by reviewers, in their own words, and some would be wrong. The reviewer-override count in the review-loop report is the precedents' error signal for that. It is 0 in this round, because the fixture had no overrides.
4. **The source escalations are scripted.** The two source checks were escalated by the scripted stand-in, not by the agent. The question here is what happens after a reviewer has resolved one.
5. **Expiry is coarse.** The hash covers the issuer's whole policy text. Any amendment expires every precedent of that issuer, even one on an untouched clause. That is safe but loses precedents. Per-clause hashes would keep them, at the cost of missing a definition changed in another section.
6. **Not run on the demo.** The live demo was not touched. With the var unset, a deployment behaves as before.
