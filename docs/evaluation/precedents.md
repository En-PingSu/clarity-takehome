# Reviewer precedents

The pre-registration is `precedents-prereg.md`: round 1 (commit `0b8df44`) and its round-2 addendum (commit `1a4c306`), each committed before that round's paid calls.

- **Round 1.** The fixture, runner, agent and decision rule had no changes between the pre-registration and the runs.
- **Between the rounds.** An independent review of the change found that a precedent could clear a case its ruling bars, among other faults. The fixes are in `0a3f0c5` and listed under "What was built". They change what the agent with precedents on sees.
- **Round 2.** It measured the fixed `on` arm again, at commit `1a4c306` (as its bundles record; its results were recorded in `4e4e00d`, whose code is the same), against round 1's `off` arm. With the switch off, the code path is unchanged.
- **After the second review.** A second independent review found more faults: a retry could undo code's referral, the table took looser rows than the writer makes, and a refused submission could still save a resolution, among others. The fixes are listed under "After the second review". They were not measured with paid calls. They change one line of what the agent with precedents on sees: the first message counts the words a condition excludes rather than quoting them. Code hands the same precedents on the fixture (`eval/precedents/handing.json` reproduces byte for byte). On the review's finding 2, the author chose the smaller rule: a `no_issue` that cites a precedent must name every other section of the check, or code refuses it. Every cited clearance recorded in round 2 already does (12 of 12; 11 of 12 in round 1).

## Result

**Supported by the pre-registered rule in both rounds, on a small code-built fixture.** Round 2 measured commit `1a4c306`, which was before the second review's fixes.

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
- `resolveWithPrecedent` (`src/worker/precedents.ts`) writes the `check_reviews` resolution, the `record` row in `check_precedents` and their two audit entries in one batch: all of them are recorded, or none. The table is `migrations/0012_check_precedents.sql` with `0013_check_precedent_conditions.sql`, both additive. The row holds:
  - the issuer;
  - the clause, and the check id, which is the question kind;
  - the ruling, which is the resolution note;
  - who settled it and when;
  - the policy's effective date, and the sha256 of its text;
  - the condition, as JSON.
- Only a `resolved` check in the shared view can become a precedent. A demo visitor's own resolutions never can.
- Every check runs before anything is written:
  - The ruling is the resolution's own note, 1 to 600 characters.
  - The card sends back the policy hash it showed. If the text changed since, neither the resolution nor the precedent is recorded.
  - The clause is one the check is read against, and the condition has the form code checks.
  - A ruling that carries tokens only the deal's inbound mail uses (an account number, a link, a payment word) is refused. This check is a heuristic. It does not prove where a reviewer's text came from: an ordinary sentence copied from a message passes (tested).
- **Trigger guards.** Rows written around the helper, by an importer for example, meet the same rules. The table's trigger refuses:
  - a reviewer name outside 1 to 80 characters, or a note outside 1 to 600;
  - a record whose condition is not of the form the writer makes;
  - a record whose note differs from its resolution's;
  - a precedent without a resolved shared-view review of the same check;
  - one whose resolution a later shared row supersedes, so a dismissal that lands first wins.

  Plans and the panel read the ruling from the resolution, not from the note stored beside it.

  So the code writes a precedent only from a reviewer's resolution submitted in the queue, or, in the fixture, through the same function. The agent has no tool that writes the table, and no path reads the model's output, inbound mail or an answer key into it.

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
  - the block names the condition code checked. It gives the buyer type and how many words the condition excludes, not the words: the only reviewer-typed text in the message is the ruling, inside its data block;
  - the reviewer's name is left out.
- **Reading.** With the switch on, anyone who can open `/review` can read the panel, rulings included. Use synthetic data there.
- A `precedents` log event lists the handed, expired and withheld precedents, with the reasons.

**Closing on a precedent.**

- `dispose_check` gains a `precedent_id` argument only when the switch is on.
- A `no_issue` or `finding_recorded` may name a precedent handed to that check. Its note must then cite the clause's section number and the date a reviewer settled it, or the call is refused. Code does not check that the note uses the word "reviewer".
- A precedent settles its own clause only. So a `no_issue` on one must also name every other section of the check, or the call is refused: on a §6.3 precedent, `issuer_restrictions` needs 6.1, 6.2 and 6.4 named. Code checks that each section is named, not how the note reads it.
- A `finding_recorded` on a precedent must link findings of the check's issue codes.
- `needs_human` cannot rest on a precedent.
- A `no_issue` that names a precedent code withheld or expired on this deal is not accepted as `no_issue`: code closes the check `needs_human`, with the reasons, so a person decides.
- **That referral is final for the run.** Any later `dispose_check` of the check is refused, in the same response or a later turn. So the final event, the review queue and the scorer all see the referral.
- A precedent is never shown where it is withheld. Where one is handed and the agent closes the check without naming it, the answer is listed as "shown, not cited".

**Expiry.** Any change to the issuer's policy text changes its hash. The precedent is then expired: it is no longer handed, and the panel says so.

**Revocation.**

- A `revoke` row withdraws a precedent from every later plan.
- A precedent can be revoked at most once.
- The table is append-only: UPDATE and DELETE are refused by trigger.
- The insert guard refuses a REPLACE that reuses a resolution, a revoked precedent or an overridden answer under a fresh id, whatever the recursive-triggers setting.
- When a reviewer changes the resolution a precedent came from, the precedent is withheld and the panel marks it until it is revoked.
- Where precedents cannot be written, a change to a resolution that backs an active precedent is refused: it would withdraw the precedent. A reviewer revokes it on localhost first.

**Overrides.**

- The review queue's precedents panel lists the answers the agent closed on a precedent, and those it closed with one handed to the check without naming it ("shown, not cited").
- A reviewer can override any of them. That adds an `override` row, at most one per answer.
- The review-loop report (`src/obs/review-loop.ts`) counts:
  - precedents recorded and revoked;
  - answers closed on a precedent, and answers closed with one shown but not cited;
  - how many of those a reviewer overrode, and how long after.
- The reviewer-override count is the precedents' error signal: an override means a reviewer judged an answer the agent closed on a precedent to be wrong. In both rounds it was 0, because the fixture had no overrides.

## After the second review

A second independent review of `4e4e00d` found eight faults. Each was fixed with a test in `test/precedents.test.ts`. Finding 2 is fixed only in part, as described in that row.

| Finding | Fix | Test |
|---|---|---|
| 1. A retry erased code's referral: a later `dispose_check` replaced it | A referral code made for a refused precedent is final for the run: any later disposition of that check is refused | "keeps a referral code made final for the run": a retry on the next turn, a retry in the same response, the citation after a clearance, and an expired precedent; checked in the final event, the queue and the scorer. Without the fix, the test fails |
| 2. Matching a condition does not establish the ruling's outcome | **Fixed in part, by the author's decision.** A `no_issue` that cites a precedent must name every other section of the check in its note, or code refuses it, so a clearance on one clause has to address the rest. The full guarantee, code establishing the ruling's conclusion from positive evidence on trusted records and settling the other clauses itself, was raised for a decision and is out of scope. The limit is stated under Limits, and an answer closed with a precedent shown but not cited is listed, counted apart and can be overridden | "accepts a precedent handed to the check": a cited `no_issue` naming only §6.3 is refused, as is one that decides §6.2 in words without its number, and one naming 6.1, 6.2 and 6.4 is accepted. "does not establish a ruling's outcome": a fund formed solely to own the shares, and a sale below §6.1's minimum. In both, the precedent is handed, a cited clearance naming §6.3 alone is refused, and the same clearance naming every section is accepted and listed. An uncited clearance is listed as "shown, not cited", counted, and overridden. Without the rule, both tests fail |
| 3. Policy freshness was checked after the resolution was saved | `resolveWithPrecedent` runs every check first, then writes the resolution, the precedent and their audit entries in one batch. No promotion of an earlier resolution remains | "records the resolution and its precedent in one write": twelve refusals leave reviews, precedents, audit entries and the existing precedent's status unchanged. A racing dismissal refuses both. A stale or wrong-clause submission on the route records nothing |
| 4. A condition's words were in the prompt outside the data block | The first message counts the excluded words and does not quote them. The inbound-token check is described as a heuristic | A quoted phrase and a fake boundary marker in a condition stay out of the first message. A quoted ruling with a sentence copied from inbound mail stays inside its data block |
| 5. A host that cannot write precedents could withdraw one by changing its source resolution | Refused there, with or without a precedent sent, and for a dismissal too | The read-only deployment test: the status stays active and the next plan does not withhold it; another check still resolves there |
| 6. The revised `0012` could not upgrade a database that applied the first | `0012` is restored to its first form. `0013` adds the condition column and replaces the insert guard | "upgrades a database that applied the first 0012": a legacy record is withheld as unreadable, its ruling is read from the resolution, and the new guard holds with recursive triggers off and on |
| 7. A stored condition could switch off the counsel check, and a different stored note was accepted | The parser and the trigger accept only the form the writer makes. The counsel check runs whatever the condition says. The ruling is read from the resolution | Ten malformed conditions refused by the table, and four by the parser. A condition with the counsel part off still withholds on D-108. A note mismatch is refused |
| 8. The scorer accepted other prototypes, and `precedent_refused` read only the final event; finding ids of unrelated types were accepted | The scorer requires the arm's prototype, the split, a unique run id and six targets that ended ok. It counts a refusal from any disposition. A precedent-backed `finding_recorded` must link findings of the check's issue codes | Four scorer refusals; a refusal followed by an uncited clearance scores as wrong and counts the refusal; a `finding_recorded` on a precedent linking a T1 is refused |

Also corrected: `review-loop.md` said every count is zero while precedents are off. The report counts whatever rows the database holds; the committed seed has none.

**Upgrading a local database.** A database from main, or one that applied the first `0012`, upgrades with `npm run db:migrate`. This was checked on a copy of this experiment's ledger database: its 18 spend rows ($1.548567) are kept. A database built from this branch's revised `0012` (commits `0a3f0c5` to `4e4e00d`) already has the column, so `0013` fails on it with a duplicate-column error. Those were disposable test and review copies: build a fresh one.

## With the switch off, the runtime is unchanged

Each check below was run on this branch:

| Check | Result |
|---|---|
| `npm run check` (typecheck, 63 test files, seed:check, canary-check) | Passes after the merge with main `10e7cbe` (through the ownership route, #48) and the rule for cited clearances: 1069 tests passed and 12 skipped, 31 of them in `test/precedents.test.ts`. After the merge with `ab610d4`: 960 and 12. Before any merge: 870 passed and 12 skipped; before the change, 839 and 12 |
| `test/precedents.test.ts`, the switched-off cases | The agent's prompt hash, configuration and tools equal `PROTO_B`'s. `liveB(db)` equals it too. `dispose_check` has no `precedent_id` argument and refuses one. `/review` shows no precedent choice and no panel. The precedent routes return 404. A `precedent_section` sent to the switched-off queue records the resolution only. |
| `scripts/replay-first-requests.ts` on the b-v4 runs | 0 differences on each: dev `809bad` (10 deals, 109 pre-model tool calls) and visible-test `d5400a`, `184a84`, `80a548` (30 deals and 335 calls each). The configuration hash, plan events, pre-model tool calls and first request are all unchanged. Run again after the second review's fixes, and after each merge with main (`ab610d4`, `10e7cbe`): the same 100 first-request hashes. |
| `npm run scorecards` (run again after the fixes and after each merge) | Every JSON and Markdown scorecard regenerates byte for byte. The HTML scorecards regenerate with a different layout, but main `ef72ad3` already differs this way: the renderer (`src/scorer/html.ts`) changed in #24, after the HTML files were last written in #7, and this branch changes no scorer code. They were left as committed. |
| `eval/review-loop/seed.{json,md}` | Regenerated. The only change is a new precedents block with every count at zero. The offline report reads the table whenever it exists, whatever the switch. So this is the one output that changes with the switch off. |
| `npm run b:parity` | Not run here: it needs a local port, which this sandbox refuses. The replay check above covers the same requests. The independent reviews ran it on fresh local D1 and found 0 differences, the second at `4e4e00d`. It has not been run since the second review's fixes. |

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
   - **Matching the condition establishes that the precedent applies, not that its ruling's outcome holds.** A deal that differs in a way the condition cannot see still gets the precedent, and the agent must notice the difference itself. Tested in code: a buyer recorded as a fund, "created solely to own Zephyrine shares for nine investors", gets the SPV precedent, and a cited clearance that names every section of the check is accepted. The error signal is a reviewer's override, and the panel lists every answer closed with a precedent handed to the check, cited or not. Making code establish the outcome would need positive evidence for the ruling's conclusion on trusted records. It was raised for a decision and is out of scope: the author chose the smaller rule under limit 5 instead. Model behaviour on such cases is not measured.
3. **One author.** The author wrote the fixture, the rulings and the expected answers, knowing the policies. Real precedents would be written by reviewers, in their own words, and some would be wrong. The reviewer-override count in the review-loop report is the precedents' error signal for that. It is 0 in both rounds, because the fixture had no overrides.
4. **The source escalations are scripted.** The two source checks were escalated by the scripted stand-in, not by the agent. The question here is what happens after a reviewer has resolved one.
5. **A precedent settles one clause, not the whole check.** `issuer_restrictions` covers §6.1 to §6.4. A precedent on §6.3 says nothing about a blackout (§6.4) or the minimum size (§6.1).
   - The first message says so, and code refuses a `no_issue` on the precedent whose note does not name each other section (6.1, 6.2 and 6.4). It checks that each is named, not how the note reads it: a note that wrongly says the sale meets §6.1 is accepted.
   - A `no_issue` resting on a §6.3 precedent on a deal inside a blackout is the agent's error, as it would be without precedents.
   - Tested in code: a sale below §6.1's minimum still gets the §6.3 precedent. A cited clearance naming §6.3 alone is refused, and one naming every section is accepted. No fixture deal has a second restriction, so the model's behaviour there is not measured.
6. **Expiry is coarse.** The hash covers the issuer's whole policy text. Any amendment expires every precedent of that issuer, even one on an untouched clause. That is safe but loses precedents. Per-clause hashes would keep them, at the cost of missing a definition changed in another section.
7. **Not run on the demo.** The live demo was not touched. With the var unset, a deployment behaves as before.
8. **Not measured since the second review.** Round 2 measured `1a4c306`. The fixes after it change the first message's condition text and add refusals, including the rule that a cited clearance names every other section of the check. On the fixture, code hands and withholds the same precedents. Read offline, every cited clearance recorded in round 2 already names each other section (12 of 12), so the rule would have refused none of them. In round 1 it would have refused 1 of 12, a note that decided §6.2 in words without its number; what the agent would have done next is not known. A re-run of round 2's `on` arm would cost about $0.51, within the $1.45 left of the cap.
9. **A precedent can reach only 10 of the 40 deals.** The condition always includes "no message from the issuer's counsel on the deal" (`no_issuer_message`, always on in `src/prototypes/proto-b/precedents.ts`), and any inbound message from counsel's address counts, a routine acknowledgment of receipt included (`trustOf` in `src/findings/evidence.ts`). In the frozen world, 30 of the 40 deals have such a message, so even the broadest precedent is withheld from them: every deal at funding (6), at closing documents (15) or closed (1), and 8 of the 13 at ROFR. Only D-001, D-004, D-009, D-012, D-017, D-019, D-023, D-024, D-025 and D-034 could be handed one. The fixture did not show this, because its eight deals are copies of dev deal D-024, at STN signed, the one stage where no deal has counsel mail. Counted offline with the world loader, `buildPlan` and `conditionFails`, no model calls. A later fix would count only counsel messages dated after the precedent was settled, or leave out receipt acknowledgments.
