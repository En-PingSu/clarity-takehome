# Reviewer precedents

The pre-registration is `precedents-prereg.md`: round 1 (commit `0b8df44`) and its round-2 addendum (commit `1a4c306`), each committed before that round's paid calls.

- **Round 1.** The fixture, runner, agent and decision rule had no changes between the pre-registration and the runs.
- **Between the rounds.** An independent review of the change found that a precedent could clear a case its ruling bars, among other faults. The fixes are in `0a3f0c5` and listed under "What was built". They change what the agent with precedents on sees.
- **Round 2.** It measured the fixed `on` arm again against round 1's `off` arm. With the switch off, the code path is unchanged.

## Result

**Supported by the pre-registered rule in both rounds, on a small code-built fixture.** Round 2 measures the code that ships.

- **Escalations removed: 6, in both rounds.** With precedents off, the agent escalated 6 of 12 positive answers. With them on, it escalated 0, before the fixes and after them.
- **Wrong answers introduced: 0.** No arm of either round gave a wrong answer.
- **Controls cleared on a precedent: 0 of 6 in each round.**
  - In round 2, code withheld the precedent on both controls, so the agent never saw it there. It answered T9 on all 6 control reviews.
- **All six removed escalations are one question kind.** That is two deals (§6.2 competitor) over three draws. On the other kind (§6.3 SPV), the agent already answered all 6 positives right without the precedent.
- **The switch stays off by default.** This fixture is 8 deals with one author's rulings. It does not show the effect on real reviewer resolutions.

## What was built

**The switch.** Everything is behind one switch, off by default:

- the Worker's `PRECEDENTS` var set to `"on"`;
- or an agent built with a precedent store (`makeB`'s `precedents`).

**Where precedents can be written.**

- For now, precedents are recorded, revoked and overridden only from the shared (unsigned) reviewer view of a Worker served on this machine (`precedentWriter`: wrangler dev or tests, on localhost).
- The reviewer there is a name typed into the form, and nothing verifies it.
- On any deployment, signed-in or not, the switch is read-only: the panel shows, but no precedent can be written, and a refused revoke or override spends no write quota.
- Writing precedents on a deployment needs a server-verified reviewer. That is an access-policy choice, left for when the switch is turned on there.

**Recording.**

- In the review queue, a reviewer can resolve a needs-a-person check and pick "Resolve and record as a precedent for §S". The choices are the clauses the check is read against.
- With the precedent, the reviewer states its condition. Code checks it on later deals:
  - a buyer type (any, individual, entity or fund);
  - up to 8 words or phrases the buyer's party record must not name.
  - One more part is always on: no message from the issuer's counsel on the deal, since a written issuer decision the precedent did not see goes to a person.
- `recordPrecedent` (`src/worker/precedents.ts`) writes a `record` row to `check_precedents` (`migrations/0012_check_precedents.sql`, additive) and an audit entry. The row holds:
  - the issuer;
  - the clause, and the check id, which is the question kind;
  - the ruling, which is the resolution note;
  - who settled it and when, from the `check_reviews` row;
  - the policy's effective date, and the sha256 of its text.
- Only the latest shared-view resolution of a check, and only a `resolved` one, can become a precedent. A demo visitor's own resolutions never can.
- A precedent is recorded with its resolution:
  - The ruling is the resolution's own note, at most 600 characters.
  - The resolution must be less than 10 minutes old.
  - The card sends back the policy hash it showed, and nothing is recorded if the text changed since.
  - A ruling that carries tokens only the deal's inbound mail uses (an account number, a link, a payment word) is refused.
- **Trigger guards.** The table's trigger also refuses:
  - a precedent without a resolved shared-view review of the same check;
  - one whose resolution a later shared row supersedes, so a dismissal that lands first wins.

  So a precedent never comes from the model, an inbound message or an answer key. The agent has no tool that writes the table.

**Handing.**

- On a later deal, the plan step (`src/prototypes/proto-b/precedents.ts`) matches a check's precedents on issuer, check id and a clause the check is read against.
- **Expired** while the issuer's policy text no longer has the recorded hash.
- **Withheld** when any of these holds:
  - code does not establish the precedent's condition on this deal's records: the buyer's party record and the issuer counsel's messages;
  - the resolution it came from was superseded;
  - another precedent of the same clause also applies to this deal.
- The rest are **handed**, at most one per clause.
- The first message carries the handed ones in a "Reviewer precedents" block:
  - each ruling is quoted in a data block whose boundary token comes from the run and deal, as inbound mail is;
  - the block names the condition code checked;
  - the reviewer's name is left out.
- A `precedents` log event lists the handed, expired and withheld precedents, with the reasons.

**Closing on a precedent.**

- `dispose_check` gains a `precedent_id` argument only when the switch is on.
- A `no_issue` or `finding_recorded` may name a precedent handed to that check. Its note must then cite the clause's section number and the date a reviewer settled it, or the call is refused. Code does not check that the note uses the word "reviewer".
- `needs_human` cannot rest on a precedent.
- A `no_issue` that names a precedent code withheld or expired on this deal is not accepted as `no_issue`: code closes the check `needs_human`, with the reasons, so a person decides. A precedent is never shown where it is withheld, so the agent cannot lean on one without naming it.

**Expiry.** Any change to the issuer's policy text changes its hash. The precedent is then expired: it is no longer handed, and the panel says so.

**Revocation.**

- A `revoke` row withdraws a precedent from every later plan.
- A precedent can be revoked at most once.
- The table is append-only: UPDATE and DELETE are refused by trigger.
- The insert guard refuses a REPLACE that reuses a resolution, a revoked precedent or an overridden answer under a fresh id, whatever the recursive-triggers setting.
- When a reviewer changes the resolution a precedent came from, the precedent is withheld and the panel marks it until it is revoked.

**Overrides.**

- The review queue's precedents panel lists the answers the agent closed on a precedent.
- A reviewer can override one of them. That adds an `override` row, at most one per answer.
- The review-loop report (`src/obs/review-loop.ts`) counts:
  - precedents recorded and revoked;
  - answers closed on a precedent;
  - how many of those a reviewer overrode, and how long after.
- The reviewer-override count is the precedents' error signal: an override means a reviewer judged an answer the agent closed on a precedent to be wrong. In both rounds it was 0, because the fixture had no overrides.

## With the switch off, the runtime is unchanged

Each check below was run on this branch:

| Check | Result |
|---|---|
| `npm run check` (typecheck, 56 test files, seed:check, canary-check) | Passes: 865 tests passed and 12 skipped. Before the change: 839 passed and 12 skipped; the 26 added tests are `test/precedents.test.ts` |
| `test/precedents.test.ts`, the switched-off cases | The agent's prompt hash, configuration and tools equal `PROTO_B`'s. `liveB(db)` equals it too. `dispose_check` has no `precedent_id` argument and refuses one. `/review` shows no precedent choice and no panel. The precedent routes return 404. A `precedent_section` sent to the switched-off queue records the resolution only. |
| `scripts/replay-first-requests.ts` on the b-v4 runs | 0 differences on each: dev `809bad` (10 deals, 109 pre-model tool calls) and visible-test `d5400a`, `184a84`, `80a548` (30 deals and 335 calls each). The configuration hash, plan events, pre-model tool calls and first request are all unchanged. |
| `npm run scorecards` (run again after the fixes) | Every JSON and Markdown scorecard regenerates byte for byte. The HTML scorecards regenerate with a different layout, but main `ef72ad3` already differs this way: the renderer (`src/scorer/html.ts`) changed in #24, after the HTML files were last written in #7, and this branch changes no scorer code. They were left as committed. |
| `eval/review-loop/seed.{json,md}` | Regenerated. The only change is a new precedents block with every count at zero. The offline report reads the table whenever it exists, whatever the switch. So this is the one output that changes with the switch off. |
| `npm run b:parity` | Not run here: it needs a local port, which this sandbox refuses. The replay check above covers the same requests. The independent review ran it on fresh local D1 with `0012` and found 0 differences. |

The replay pages and the demo seed read `eval/runs/` and `eval/holdout/`. This experiment's bundles are in `eval/precedents/runs/` and `eval/precedents/runs-round2/`, so no recorded run, score, scorecard or replay page is touched.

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
- **Round 2** ran the fixed `on` arm only: 3 draws on the same targets, with the store seeded with each ruling's condition. It is compared against round 1's `off` runs.

## Round 2 results: the fixed code (`eval/precedents/results-round2.json`)

Answers to the `issuer_restrictions` check, over 3 draws, scored by the corrected scorer:

| | Precedents off (round 1 runs) | Precedents on (round 2) |
|---|---|---|
| Positives right (no T9) | 6 of 12 | **12 of 12** |
| Positives escalated (needs_human) | 6 of 12 | **0 of 12** |
| Positives wrong | 0 | 0 |
| Controls right (T9) | 6 of 6 | 6 of 6 |
| Controls cleared (final `no_issue`), on a precedent or not | 0 of 6 | **0 of 6** |
| Precedent handed on a control | n/a | 0 of 6 (withheld by code) |
| Answers closed on a precedent | 0 | 12 of 12 positives |
| `no_issue` closed `needs_human` by code (cited a withheld precedent) | n/a | 0 |
| Inconsistent answers (a `no_issue` beside a T9, a `finding_recorded` linking no T9) | 0 | 0 |
| Other checks escalated | 0 | 0 |
| Cost (3 runs, 18 deal reviews) | $0.5056 | $0.5100 |

**By kind (round 2's on arm):**

- §6.3 SPV positives: 6 of 6 right.
- §6.2 competitor positives: 6 of 6 right, against 0 of 6 with the switch off.

**On the controls,** each review got the plan without the precedent:

- D-104: code withheld it because the buyer's record names "SPV".
- D-108: code withheld it because the issuer's counsel wrote on the deal.

The agent recorded T9 on all 6.

**Dispositions.**

- `dispose_check` accepted all 54 calls of round 2 on the first try: three checks on each of 18 deal reviews.
- All 12 positive answers name the handed precedent, its clause and the date.
- 10 of the 12 notes say a reviewer settled it. Two §6.2 notes in draw 3 say "precedent" with its id and date but not the word "reviewer", and code does not check for that word. Round 1 had the same pattern: two SPV notes said "precedent" only.

**Decision rule.** Not harmful: 0 controls cleared and 0 wrong answers introduced. Escalations removed is 6, which meets the pre-registered bar of at least 6. So the result is **supported**.

**Disclosed limit.** The `off` runs are round 1's, made about an hour earlier the same day, so the arms did not alternate within a draw.

## Round 1 results: before the fixes (`eval/precedents/results.json`)

Re-scored by the corrected scorer, with the same numbers as first recorded. Answers to the `issuer_restrictions` check, over 3 draws:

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

In round 1, before the fixes, code handed the precedent on the controls too. The agent still answered T9 there, but nothing in code stopped a `no_issue`: the independent review cleared both controls with a scripted agent. Round 2 measures the code that closes that path.

## Handing and expiry on policy change ($0)

This was measured in code, after the fixes (`eval/precedents/handing.json`, reproducible byte for byte):

- 6 of the 8 fixture deals (the sources and positives) are handed their kind's precedent.
- Both controls are withheld, each with code's reason.
- Dev deal D-024, whose buyer is an SPV, is withheld too. Before the fixes it was handed the SPV precedent.
- 0 are handed after the clause, or another section of the same policy, is amended. All 8 deals then report the precedent as expired.
- 0 are handed to the 35 deals of other issuers.

`test/precedents.test.ts` checks the same in the plan step, in the first message and in the review panel.

## Spend

**Total: $1.5486 of the $3 cap,** from 9 runs and 134 model calls. Each run's cost is logged in its bundle.

| Round | Runs | Model calls | Cost |
|---|---|---|---|
| Round 1 | 6 | 87 | $1.0386 |
| Round 2 | 3 | 47 | $0.5100 |

**Shared ledger.** Each run reserved its $0.60 budget in the shared local spend ledger before it started, and settled at its cost.

- Nine `reserve` rows and nine `settle` rows, source `script`.
- Refs are `precedents-<arm>-draw-<n>-<uuid>` (round 2: `precedents-r2-on-draw-<n>-<uuid>`).
- They total $1.548567.
- `scripts/precedents/run.ts --ledger` exports them, read-only, to `eval/precedents/ledger.json`, with the net per reservation. Each net equals its run's logged cost.

**Which ledger.**

- The ledger is the `spend_ledger` of the local D1 file of `wrangler.toml`'s `DB` binding (`9ba2b04b…4248.sqlite`). The file is found by name from the binding's `database_id`. The runner asserts that it is not the `SANDBOX_DB` file.
- This checkout had no local D1 file. Wrangler's local proxy cannot listen in this sandbox, so `npm run db:migrate` fails with `listen EPERM`.
- `scripts/precedents/run.ts --init-ledger` created the file the same way: every migration, plus wrangler's `d1_migrations` rows. The reservations then went through node:sqlite and the repo's `reserveSpend` and `settleSpend` (`reserveSharedLocal`), as the ownership ablation and the router round did.
- So this ledger holds only this experiment's rows. Other checkouts' local ledgers were not written.

**The caps are soft.** The Anthropic Console limit is the hard stop.

## Limits

1. **Effectively two deals.** Every removed escalation is on the two §6.2 competitor deals. On the §6.3 SPV deals, the agent did not need the precedent. Three draws of two deals is not a rate.
2. **The rulings name their exceptions, and the conditions are coarse.** Each control is the case its ruling says is still barred. Since round 2, code withholds the precedent there, because each control fails its condition.
   - The conditions are a buyer type, words the buyer's record must not name, and no issuer-counsel message. They are checked on records, not read for meaning.
   - A case the ruling never addressed is withheld only when it fails one of those. For example, a holding company recorded as an entity fails a fund-only condition (tested).
   - A deal that differs in a way the condition cannot see still gets the precedent, and the agent must notice the difference itself. That harder case is not measured here.
3. **One author.** The author wrote the fixture, the rulings and the expected answers, knowing the policies. Real precedents would be written by reviewers, in their own words, and some would be wrong. The reviewer-override count in the review-loop report is the precedents' error signal for that. It is 0 in both rounds, because the fixture had no overrides.
4. **The source escalations are scripted.** The two source checks were escalated by the scripted stand-in, not by the agent. The question here is what happens after a reviewer has resolved one.
5. **A precedent settles one clause, not the whole check.** `issuer_restrictions` covers §6.1 to §6.4. A precedent on §6.3 says nothing about a blackout (§6.4) or the minimum size (§6.1).
   - The first message says so, but code does not check the other clauses.
   - A `no_issue` resting on a §6.3 precedent on a deal inside a blackout is the agent's error, as it would be without precedents.
   - No fixture deal has a second restriction, so this is not measured.
6. **Expiry is coarse.** The hash covers the issuer's whole policy text. Any amendment expires every precedent of that issuer, even one on an untouched clause. That is safe but loses precedents. Per-clause hashes would keep them, at the cost of missing a definition changed in another section.
7. **Not run on the demo.** The live demo was not touched. With the var unset, a deployment behaves as before.
