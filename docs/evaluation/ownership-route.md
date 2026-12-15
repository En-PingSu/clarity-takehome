# The ownership route for the transferee check

This page reports the ownership route: graph round 3's entity graph built into the Deal Monitor agent, behind a flag, for the transferee check (T9). Round 3 (`graph-experiment.md`, entry 5) and its ablation (`ownership-ablation.md`) tested the graph in a slice harness: one call, a fixed context, no tools. The ablation's design advice was to let the graph choose what the agent reads, keep the code-written path line out of the prompt, and run the path detector beside the model as a cross-check. This round builds that and measures it through the agent's own loop, on round 3's held-out synthetic set.

**Short answer.**
- **On 60 reused synthetic T9 cases, one run per arm, the combined ownership route cut false clears from 21 of 28 positives to 0 of 28** (paired exact McNemar, 21 to 0, p = 9.5e-7). H1 holds.
- **False flags: 0 in both arms** (of 60 cases). H2 holds. Clean or decoy cases sent to a person rose from 3 of 32 to 5 of 32.
- **Correct: 55 of 60 with the flag on, 33 of 60 off** (26 to 4, p = 5.9e-5).
- **The gain belongs to the route as a whole, and the round does not show that the model reasoned along ownership chains.**
  - The flag-on arm differs in four ways at once: the graph chooses the records, the records come in the graph's order, the agent has one more tool, and only this arm has rule FIRM-KYC 3.1 and the restricted list. The round cannot separate these four.
  - Two shortcuts also predict all 60 labels. In both arms, the deal and party id suffixes do. In the flag-on arm, so does the order of the records in the first message.
  - Nothing shows the model used either shortcut, and nothing shows it did not. See "What the result does not show".
- **The cross-check never overrode the model.** The agent closed 55 of 60 cases with the same view as the path detector, and sent the other 5 to a person itself. So the override contributed none of the measured change. It is tested only with a scripted model.
- **Cost:** the flag-on arm cost $0.021 a deal against $0.015, and its median latency was 7.1 s against 5.5 s. The whole round spent $4.05.
- **The visible test's T9 deals:** in one flag-on run of the 30-deal split, T9 is 3 of 3 matched with 0 false positives, as in each of the agent's three committed runs. The pre-registered check passes.
- **By the pre-registered rule, the route is recommended for T9 once real ownership data exists.** The recommendation covers the route as a whole, within the limits above. All three conditions hold: H1 is significant, flag-on false flags (0) are no more than flag-off's (0), and the visible-test check passes. The code lands with the flag off. The flag-off agent, the live agent and every recorded run are unchanged (see "Flag off: unchanged"). **Production use waits on real ownership data:** a real company registry, a real restricted-party list, and links built from them.
- **An independent code review was done after the round, and the code was hardened without a new paid run** (see "After the review").
  - A resolved or contradictory finding can no longer pass the cross-check or count as a hit.
  - A link must come from the owned side's own record.
  - A denied or failed read sends the check to a person.
  - The flag now gates the extra evidence and the FIRM-KYC citation.
  - The driver counts only complete runs, under a lock.
  - A stake reported twice counts once.

  An offline recount of the same bundles under the stricter rules gives the same counts.
- **A second independent review followed, and its eight findings were fixed the same way, with no new paid run** (see "After the second review").
  - Registry records support only T9, and only when quoted whole.
  - A buyer named on the restricted list is itself a Restricted Party.
  - A review that stops before the cross-check refers the agent's closing.
  - Party links stay with their own deal, and owner names must match whole.
  - A denied read is refused before the graph runs.
  - One successful read governs evidence, memory and scoring.
  - The driver accepts only this round's configuration.
  - A competitor's majority split into lots still counts.

  The recount is again byte for byte the archived one.

## Pre-registration and records

- **Pre-registration:** `docs/evaluation/ownership-route-prereg.md`, committed before the route's code and before any model call of this round. Commit `8e30f7d`, 2026-12-14T15:45:19-07:00; sha256 `0857a227…4670`.
- **Code:** commit `09246d8` (16:00:56), before the first paid call (smoke, 16:01:29):
  - `src/graph/ownership.ts`: the graph and the records the tool renders;
  - `src/prototypes/proto-b/core.ts`: the plan step and the cross-check, behind `makeB`'s `ownershipRoute`;
  - `src/prototypes/proto-b/tools.ts`: the `get_ownership_records` tool, and the verifier's FIRM-KYC 3.1 rule;
  - `src/world/` and `src/findings/evidence.ts`: the optional registry, and `org:` and `list:` sources;
  - `scripts/ownership-route/{world,run,analyze}.ts`: the measurement world, the driver and the analysis;
  - `test/ownership-route.test.ts`.
- **Review fixes:** later commits, after all measured runs (see "After the review" and "After the second review").
- **Records:** `eval/graph/ownership-route/`:
  - `analysis-test.json` and `analysis-smoke.json`: per case and arm, with run ids, as the registered analysis wrote them;
  - `recount-test.json`: the offline recount after the review (analysis version 2, same bundles);
  - `visible-summary.json` and `visible-scorecard.json`;
  - the console logs and `ledger-receipts.jsonl`.

  The run bundles (3 MB) are kept outside the repo.
- **Data:** round 3's records as committed, checked by sha256 before use:
  - `eval/graph/round3/fixture.json`, `fecae73d…dc7e`: 268 registry records, 10 list entries, rule FIRM-KYC 3.1, 90 cases;
  - `eval/graph/round3/llm-edges.json`, `b020dca1…51b4`: 284 Haiku-built links.

  In the case world, all 284 links pass the route's quote check against the world's rendering of their source, and every name resolves. In the visible-test world, the 63 links sourced to synthetic buyers' party records have no source there, so they are dropped, leaving 221. There was no new link building.

## What was built

- **The flag.** `makeB({ ..., ownershipRoute: true })`, registered as `proto-b-ownership` (system `B-ownership`). `proto-b` keeps it off.
- **Where the route works.** Only in a world that carries an ownership registry (`registry.json` beside the world files). The frozen world has none.
- **The plan step.** When the deal has the T9 check and the world has a registry, the plan step calls `get_ownership_records`, a logged read tool (capability `read:registry`). It returns the registry and list records that round 3's graph chooses (its `graph-llm` units):
  - with a deciding path, the records of every node on it;
  - without one, the buyer's owners up to 2 hops.

  The records go into the first message under one header, whatever the graph found. Rule FIRM-KYC 3.1 is always shown, and the T9 check gains one fact: FIRM-KYC 3.1 applies, and a breach is T9 citing it. No path or verdict line reaches the model; the detector's result is logged only (`ownership_route` event).
- **The cross-check.** After the loop, code compares two views:
  - the agent's: the rules cited by its active claims, which are the open T9 findings that its `finding_recorded` closing of the check links (6.2 of the deal's policy, FIRM-KYC 3.1, or neither). A resolved finding and a `no_issue` closing claim nothing;
  - the detector's: the rule of the path it found, or none.

  On a disagreement it closes `issuer_restrictions` as `needs_human`, with both views in the note (a new `check_disposition` event, plus `ownership_check`). A check the agent left open or sent to a person is not overridden. A buyer with no graph node is not compared: the detector has no view of it, so `ownership_check` logs `agree: null` and nothing is overridden (departure 4).

  Since the reviews, the check also goes to a person in three more cases, with the reason in the note:
  - the closing contradicts the agent's own finding: `finding_recorded` linking no open T9 finding, or `no_issue` while a T9 finding is open;
  - the plan step's read of the records was denied or failed. The note then shows nothing the read would have shown. A denied read is refused before the graph is traversed, so its trace names only the deal and buyer it asked for;
  - the review stopped (a model error, a budget stop) after the agent closed the check and before the cross-check ran. The closing is superseded by `needs_human`, which the review queue reads, and the error still ends the deal as failed.
- **The verifier** accepts registry and list records only on a T9 finding, only after the plan step's read succeeded, and only the records that read returned. They must be quoted whole: one ownership statement of an organisation (not its id, name or jurisdiction line, nor part of a statement), or a list entry's whole line (id, name, listed and removed). Any other quote of such a record voids the finding, as a clipped record field does. Only such a quote can make a resolution trusted. A FIRM-KYC 3.1 citation is accepted only on the same terms. Without the read, or on another issue type, it voids the finding, even beside a valid issuer-policy citation. With the flag off, the verifier and its retry text are the base commit's. The permission layer lets only a grant holding `read:registry` read or remember `org:` and `list:` records, and `remember` accepts such a record only when the plan step's read returned it. The scorer and the analysis check a finding against the records its own run read (`registryReads`): the plan step's read, the deal's first `get_ownership_records` call, when it was allowed and did not fail. A later call adds nothing. The scorer's scope check uses the grant's logged capabilities.
- **The graph's links.** A link row is kept only when its quote is verbatim in its source and both names resolve, as before. Since the review, it must also come from the owned side's own record: a whole ownership line of the owned organisation's registry record, or the affiliation field of the party record that names it. The quote must name the owner as a whole name, not inside a longer word or a longer registered name. A message, a document or another organisation's record cannot add a link. A row from a party record is that party's own report, so a query uses it only on the deal whose buyer the party is. The world refuses a malformed registry when it is built: unknown link kinds, percentages outside 0 to 100, dates that are not ISO dates, and two organisations whose names match once normalised. Names are trimmed before a final period or comma is dropped. For the 50% rule, only exact re-reports of one stake merge (same owner, kind, percentage and date), so split holdings from one owner sum. For 6.2's control, one owner's holdings in one organisation are summed the same way before the strict majority test, keeping every contributing record in the path. Non-voting minority interests never count. Stated limits: two distinct stakes of the same size and date from one owner still merge, and share classes and denominators are not modelled.
- **A buyer with no registry record** has a node of its own (its party record) when its affiliation line names an owner the registry knows, or when an entry active on the restricted list names the buyer itself. Such a buyer is a Restricted Party under FIRM-KYC 3.1, and the agent reads its list entry. Any other buyer with no record has no node and is not assessed.
- **The graph is code, not SQL.** `OwnershipGraph` ports round 3's `EntityGraph` query and matches it on all 90 cases (kind, rule and units; a unit test). **No ownership table is installed or used:** the route reads JSON and runs in memory. Round 3's `store-check` built an in-memory SQLite table and compared verdict kinds; it does not test D1 or which records are chosen. The Worker does not use the route.

## Flag off: unchanged

- **`npm run check`** passes on the merged tree: typecheck, 59 test files (993 passed, 12 skipped), seed check and canary check.
- **Merged with main `ab610d4`** (the advisory draft check, #46, and the clause cross-reference round, #47), as a merge commit. The draft check is its own flag, also off by default, and the two compose: `reviewDeal` takes both, the draft check's wrapper passes the ownership flag through, and the ownership cross-check runs before the draft check, so it still runs if the draft check stops the review. Every configuration registered on `ab610d4` (13, `proto-b-draftcheck` included) keeps its prompt hash, tools, budget and config; `proto-b-ownership` is the only addition. A test runs the route with the draft check also on. The scorecard and replay checks below were run again on the merged tree, against `ab610d4`.
- **Scorecards.** `npm run scorecards` regenerates every committed scorecard from the recorded bundles. The output is byte for byte what a copy of the base commit (`ef72ad3`) produces. This was checked again after each review's fixes, and after the merge against a copy of `ab610d4`.
  - The JSON scorecards do not change.
  - Ten committed HTML pages differ from what both commits regenerate. That drift is already on main (the pages are older than the page renderer), so they were left as committed.
- **Replay.** `scripts/replay-first-requests.ts` on the agent's three committed visible-test runs (`d5400a`, `184a84`, `80a548`): 30 deals each, 335 pre-model tool calls compared, 0 differences. Also checked again after each review's fixes and after the merge.
- **Later turns.** Before the review fixes, the flag-off verifier's T9 retry text listed `org, list` among the evidence kinds, in every world. Replay checks only first requests, so it could not catch this. No measured run, in either arm, received that text: no verifier check in the smoke, test or visible bundles failed on evidence kinds. The text is now the base commit's again, and a test pins it.
- **Tests** (`test/ownership-route.test.ts`):
  - `proto-b`'s tool list and prompt hash are as committed;
  - on the frozen world, `proto-b-ownership` makes the same plan, the same tool calls before the model and the same first message as `proto-b`, with no route events;
  - in the frozen world, `org:` and `list:` sources stay `not_found`, and a FIRM-KYC citation is rejected;
  - with the flag off, in the frozen world and in a registry world, the T9 retry text is the base text, registry records are outside the deal, and FIRM-KYC 3.1 is no policy citation.

## Results: the held-out test set (60 cases, 28 positives, one draw per arm)

Each case is one deal in a world built outside the repo: the frozen world plus round 3's registry, list, rule and case deals (`data_version` `w1-878918ce99ab+own-r3-667d1f9d`). Each run reviews one deal. The arms alternate within each case, off then on. Model `claude-sonnet-5-5`, `max_usd` $0.30 per deal.

| | Flag off | Flag on |
|---|---|---|
| Positives flagged with the gold rule | 4 of 28 | 28 of 28 |
| Positives sent to a person | 3 | 0 |
| **False clears** | **21 of 28** | **0 of 28** |
| **False flags** | **0 of 60** | **0 of 60** |
| Clean or decoy cases sent to a person | 3 of 32 | 5 of 32 |
| **Correct** | **33 of 60** | **55 of 60** |
| Cross-check: agree / disagree / not compared / overridden | – | 55 / 0 / 5 / 0 |
| T9 findings citing only other sections (6.1) | 4 | 0 |
| Ownership findings failing the shared evidence check | 0 of 4 | 0 of 28 |
| Cost | $0.871 ($0.0145 a deal) | $1.246 ($0.0208 a deal) |
| Latency per deal, p50 / p95 | 5.5 s / 8.1 s | 7.1 s / 10.4 s |
| Turns (mean) / model calls | 2.40 / 144 | 2.15 / 129 |

**Tests** (exact two-sided McNemar, as pre-registered):
- **H1, false clears over the 28 positives:** 21 cases falsely cleared only with the flag off, 0 only with it on, p = 9.5e-7. Significant.
- **H2, false flags over the 60 cases:** 0 and 0, p = 1. Flag on has no more false flags than flag off.
- **Correctness over the 60 cases:** 26 cases correct only with the flag on, 4 only with it off, p = 5.9e-5.
- **The agent's own view before the cross-check** gives the same three results, because nothing was overridden.

**By kind** (4 cases a kind; flagged / sent to a person / cleared):

| Kind | Flag off | Flag on |
|---|---|---|
| C1 (the buyer record names the competitor) | 4 / 0 / 0 | 4 / 0 / 0 |
| C2, C3, C4 (competitor chains) | 0 / 2 / 10 | 12 / 0 / 0 |
| R1, R2, R3 (restricted-party chains) | 0 / 1 / 11 | 12 / 0 / 0 |
| D1 to D7 and N (clean and decoys) | 0 / 3 / 29 | 0 / 5 / 27 |

What the agent did:
- **Flag off looked as expected.** It flagged the C1 cases, whose buyer record names the competitor, and cleared or sent to a person every other positive. It cleared every R-kind positive but one, having neither the list nor rule 3.1.
- **Flag on flagged every positive with the gold rule.** Two positives also cited the other ownership rule; both still include the gold rule, so neither counts as a false flag.
- **Flag on sent 5 clean cases to a person, all by the agent's own choice.**
  - 4 of them are deals under the issuer's 6.1 minimum. The agent asked a person to confirm whether the buyer is already a stockholder, which 6.1 exempts.
  - With the flag off, the agent recorded a 6.1-only T9 finding on 3 of those deals and sent the fourth to a person.
  - This is the 6.1 confound the pre-registration disclosed (6 under-minimum deals, 2 of them positives, both flagged with the flag on). It is not an ownership error. One draw cannot say whether the flag changes how the agent handles 6.1.
  - The fifth case is a decoy whose names look alike. The agent noted that the shared name was not evidence and still asked a person.
- **The 4 cases correct only with the flag off** are those 4 clean deals: 3 of the under-minimum deals and the look-alike decoy. With the flag off, the agent cleared them on ownership (recording a 6.1 finding on the 3); with the flag on, it sent them to a person.

## Results: the visible test's T9 deals

- **The run.**
  - One flag-on run of the 30 visible-test deals (`run-20261214T231548-359c3f`).
  - Its world is the frozen world plus round 3's registry, list and FIRM-KYC 3.1 (`w1-878918ce99ab+own-r3-25c418a5`). The deals and labels are unchanged.
  - It was scored by the standard scorer (`scripts/score.ts`) against the visible-test key. The scorer warns that the run's `data_version` differs from the key's, which is expected because the world carries the registry.
- **T9: 3 of 3 matched, 0 false positives**, as in each of the agent's three committed runs (`eval/scorecards/ts-visible-test-b.md`). The check passes.
- **The route there.**
  - 29 of the 30 deals have the T9 check, so the plan step read their records.
  - One buyer is in the graph, through its affiliation line (the code rule for buyers with no registry record). The detector found a competitor path for it, and the agent cited 6.2 on that deal too.
  - The other 28 buyers have no registry record or link. For them the agent read the "no record found" header and rule 3.1.
  - The cross-check agreed on 29 of 29 and overrode nothing. `visible-summary.json` has these counts; per-deal results are not reported, by the repo's visible-test rule. Under the current code, the 28 deals whose buyers have no graph node would log "not compared" instead (departure 4): 1 agreement, 28 not compared, still 0 overrides.
- **Re-scored with the current code**, the run's scorecard is the same as `visible-scorecard.json`, apart from the time it was generated.
- **The other rows, one draw, reported and not claimed** (the three committed runs in brackets):
  - net score 100% (100%, 100%, 100%);
  - recall 32 of 32, precision 100%, no false alarm on the 8 clean deals;
  - S1 and S2 pass;
  - cited labels right 14 of 14, citations on a gold section 14 of 16 (14 of 15, 14 of 14, 14 of 16);
  - evidence on a gold source 90.6%;
  - 2 deals sent to a person (2, 4, 4);
  - drafts passing every check 12 of 13 (12 of 13 in each);
  - $1.805, or $0.060 a deal ($1.73 to $1.76);
  - p50 / p95 per deal 16.5 s / 26.2 s (16.5 to 17.4 s / 23.6 to 26.5 s).
- **One denied tool call:** a `dispose_check` with invalid arguments, refused by the schema check. It is not a scope denial; S2 counts 0.

## What the result does not show

An independent review found two shortcuts in the set and the flag-on prompt. The author checked both with code, using only the fixture's ids and the records the flag-on agent reads:

- **Id suffixes predict every label, in both arms.** Round 3's generator writes six cases a kind in a fixed order. So deal and party suffixes 001 to 024 are the 6.2 cases, 025 to 042 the 3.1 cases, and 043 to 090 the clean ones. That rule gives all 60 test labels. Both arms see the ids. Each deal is a fresh run with no examples of the pattern, so the ids alone do not explain the difference between the arms.
- **Record order predicts every label, in the flag-on arm only.** The graph emits nodes in an order that depends on the branch it took, and the first message shows them in that order. The rule uses only the buyer's name, the order of the registry names and the policy text:
  - when the first organisation is not the buyer, the case is 3.1 (12 of 12);
  - otherwise, when the second organisation follows "competitors include" in the issuer's section 6.2, it is 6.2 (16 of 16);
  - otherwise it is clean (32 of 32).

  The rule reads no ownership statement, date, percentage or list status.
- **What follows.**
  - The round measures the combined route: graph selection, the graph's record order, the extra tool, and rule 3.1 with the list.
  - It cannot isolate graph selection from the rest.
  - It does not establish that the model followed the chains. The model may have read them, or may have used either shortcut. Its notes do not settle it.
  - The cross-check's override contributed no measured change.
- **The pre-registration's wording.**
  - Its "Arms" section says both arms use the same prompt and tools.
  - Its "What is built" section describes the differences: the flag-on arm has one more tool (`get_ownership_records`), one more fact on the T9 check, and the records and rule 3.1 in its first message.
  - The second description is the right one. The pre-registration file is kept as committed.
- **Next study (follow-up, not done here).**
  - Opaque, randomised deal, party and organisation ids.
  - A fixed record order that does not depend on the detector.
  - An unseen set with matched counterexamples for each positive kind.
  - A retrieval control with the same rule, list access, prompt, tools and context budget as the route, differing only in how the records are chosen.

## After the review

The review read the code at `422a81e` and the archived records, with no paid calls. Each finding below was fixed with the smallest change, keeping the flag off. All of them are code changes after registration and after every measured run.

| Finding | Change | Effect on the measured numbers |
|---|---|---|
| A resolved or contradictory finding passed the cross-check and counted as a hit | The cross-check and the analysis use only open T9 findings that the final `finding_recorded` closing links. A contradictory closing goes to a person. The analysis reads the agent's own closing from the structured events, not the note's wording | None. The recount finds 0 resolved T9 findings and 0 contradictory closings in either arm. Every hit is an open finding its closing links |
| An unchanged manifest admitted altered records and mail-backed links | The driver checks each stored world file byte for byte against the canonical build. The world validates the registry when it is built. A link must come from the owned side's own record (see "What was built") | None. Every stored world file matches. All 284 links pass the new checks. The graph gives the same kind, rule and units on all 90 cases |
| A denied or failed read silently disabled the guard | The check goes to a person, with the reason and no detector output | None. 0 failed reads in the measured runs |
| The flag did not isolate verification and trust | Verification (registry evidence and the FIRM-KYC 3.1 citation) is gated on the route's successful read and the records it returned. Scope (reading or remembering `org:` and `list:` records) is gated on the `read:registry` capability. The flag-off retry text is the base text again | None on the flag-on arm. All 72 flag-on `record_finding` attempts in the smoke, test and visible runs get the same verifier result under the current code. The flag-off retry text changed back (see "Flag off: unchanged") |
| Incomplete runs could count as complete pairs; concurrent drivers could misaccount spend | A job is done only when its bundle is complete for this world and arm. The analysis pairs the first complete attempt and lists the rest with their cost. The driver holds the round's lock for the whole invocation. A failed settlement exits non-zero | None. 120 of 120 test attempts are complete, with no duplicates |
| List-name punctuation and duplicate stakes could change verdicts | Names are trimmed before a final period or comma is dropped. Only exact re-reports of one stake merge (same owner, kind, percentage and date); split holdings from one owner sum. Every owner-owned pair in round 3 with two equity links reports the same kind, percentage and date (wholly 100%, undated), so these still merge and no measured number changes | None on the verdicts. On one test case (R3-025, an R1 positive), the logged path text now lists a stake reported by two records once. Its verdict and records are unchanged, and the model never sees that text |

**The recount** (`recount-test.json`, analysis version 2, the same 120 bundles) gives exactly the registered counts:
- false clears 21 off, 0 on;
- false flags 0 and 0;
- correct 33 and 55;
- the same McNemar results;
- in the agent's own view, 0 contradictory closings;
- the flag-on arm's 28 ownership findings are all open, and all pass the evidence check against the records their runs read.

`analysis-test.json` is kept as the registered analysis wrote it.

**Still open, before any production use.**
- Registry text from a real feed is external data. It should reach the model inside the same data boundaries as mail. The synthetic registry here is canonical content, checked byte for byte, and is shown as system records.
- `World.dealOf` places a party on the first deal that names it. So a repeat buyer's party record is out of scope on its later deals. This is pre-existing, and the base agent's own `get_party` read is denied the same way. The route now sends such a check to a person.
- Before any Worker rollout, the agent's detail page should show the last disposition of a check, not the first, and count one disposition per check (`src/worker/proto-b-pages.ts`).

## After the second review

A second independent review read the code at `f2b6ca3` and the archived records, with no paid calls. Its verdict was "fit with fixes": the 21-to-0 result and the flag-off replay held, and it raised eight findings. Each was fixed with the smallest change, with a test that fails on `f2b6ca3` (`test/ownership-route.test.ts`, "second review"). The flag stays off. These are code changes after registration and after every measured run, like the first review's.

| Finding | Change | Effect on the measured numbers |
|---|---|---|
| 1. A returned registry record made an unrelated resolution trusted, and a clipped list entry counted as T9 evidence | Registry and list records count only on T9 findings, and only quoted whole: one ownership statement, or the whole list entry. Any other quote of such a record voids the finding. Only a whole quote can make a resolution trusted. The shared verifier does this, so the agent, the scorer and the analysis agree | None. Every registry quote in the measured findings is a whole statement (60) or a whole entry (17) |
| 2. A buyer named on the active restricted list could be cleared | Such a buyer with no registry record gets a node of its own and is a Restricted Party under 3.1, with its list entry among the records. A buyer whose entry was removed before the review date or listed after it is not | None. All ten list names are registry organisations, and every synthetic buyer has a node. The graph gives the same kind, rule and units on all 90 cases |
| 3. A model error or budget stop after the agent's clear left that clear as the last decision | When the review stops before the cross-check, a closing other than `needs_human` is superseded by `needs_human` with the reason, and the stop then takes its course (the deal ends failed or at the budget) | None. 120 of 120 test attempts ended normally |
| 4. Another deal's same-name party could supply the deciding link; owner names matched as substrings; a denied read logged the chosen records | A party record's links count only on that party's own deal. The owner must be named as a whole name, not inside a longer registered name. The tool checks the deal and its buyer against the grant before traversing the graph, so a denied call names only what it asked for | None. All 284 links are still kept, and the 90-case parity holds |
| 5. Evidence, memory and scoring used different definitions of a successful read | One definition everywhere: the plan step's read, the deal's first call, allowed and not failed. `remember` accepts a registry or list record only when that read returned it. A FIRM-KYC citation without that read, or on another issue type, voids the finding, even beside a valid issuer-policy citation | None. Every flag-on deal's plan read succeeded. All 27 measured `remember` calls with a registry source named a record their deal's read returned. All 80 `record_finding` attempts (72 flag-on, 8 flag-off) get the same verifier result under the current code |
| 6. Resume and pairing accepted runs of another configuration, mock runs, partial runs and unreadable findings | An attempt must match this round's configuration and recorded prompt version, and must be real or mock as asked. The configuration hash must recompute with the bundle's own commit, or be one of the measured round's three hashes. It must review exactly one expected deal (or the whole visible set), with a run end, usable totals, readable findings, and the plan, coverage, route and cross-check logs. `analyze.ts --mock` reads the stand-in's runs and labels the output | None. All 127 measured bundles pass: 60 of 60 test pairs, 3 of 3 smoke pairs, and the visible run |
| 7. A competitor's majority split into two lots did not count as control under 6.2 | One owner's holdings in one organisation are summed before the strict majority test, with exact re-reports counted once and every contributing record in the path. 50% exactly is not control, and non-voting minority interests never count | None. No owner holds two holding rows in one organisation in round 3's links |
| 8. A complete attempt with no partner was missing from the unpaired cost | Such attempts are listed under `unpaired_complete` with their cost. The analysis checks that all spend equals paired plus unpaired spend, to the microdollar | None. The measured round has no such attempt, so `recount-test.json` is unchanged |

**Checks after these fixes.**
- `npm run check` passes (902 tests).
- The offline recount of the 120 test bundles is byte for byte `recount-test.json`.
- The visible run re-scores to `visible-scorecard.json`, apart from the time it was generated. Its summary is what `f2b6ca3` writes.
- Scorecards and the first-request replays are byte for byte what `f2b6ca3` produces.
- The stored worlds match their canonical build.
- A $0 stand-in round through the driver pairs 3 of 3 with `--mock`. Without `--mock`, all six of its runs are rejected.

**Not built, and why.** Three parts of the review's advice would add behaviour beyond this route, so they are left for the author to decide:
- Trusted items in general (not only registry records) must be relevant to what they resolve. This is the shared verifier's rule for every agent, and it predates the route.
- A model-written memory value must be supported by its source text. This is the memory store's rule for every source.
- Ambiguous share classes and denominators should go to a person. The links carry no class or denominator.

  The smallest in-scope parts of each are built: registry records lend trust only on T9 and only when quoted whole, `remember` accepts only the plan read's records, and holdings sum per owner as described above.

## Smoke run (dev)

Cases R3-010 (C2), R3-031 (R2) and R3-081 (D7), both arms, $0.13:
- flag off cleared both positives;
- flag on flagged them with valid evidence (one citing 6.2, one citing FIRM-KYC 3.1), and cleared the decoy;
- the detector agreed each time.

The plumbing worked, so nothing changed after it. A $0 run of the agent's scripted stand-in through the same driver came first.

## Spend and guard

| Step | Deals | Cost |
|---|---|---|
| Smoke | 6 | $0.131 |
| Test | 120 | $2.117 |
| Visible test | 30 | $1.805 |
| **Total** | | **$4.053 of the $8.00 cap** |

- **The round guard held:** before each run, logged spend plus that run's `max_usd` stayed at or under $7.50.
- **The shared ledger.**
  - Each paid phase reserved the round's remaining headroom in the local D1 `spend_ledger` and settled at what it added. The receipts are in `ledger-receipts.jsonl`.
  - The ledger is the `DB` binding's file, selected by name and asserted. The name is workerd's `idFromName` of the binding's `database_id` (`9ba2b04b…`). It is not `SANDBOX_DB`'s (`a36f84ea…`), and it is not chosen by counting files.

## Departures from the pre-registration

1. **The driver calls the harness directly.** `scripts/run.ts` reserves through wrangler's local proxy, which cannot listen on 127.0.0.1 in this sandbox. So `scripts/ownership-route/run.ts` calls the same `runPrototype`, with the same per-run guard and bundle format, and reserves in the ledger through node:sqlite (`scripts/realism/router-round-lib.ts`, as the router round did).
2. **The ledger was created for this checkout.** This checkout had no local D1, and `npm run db:migrate` fails here (`listen EPERM`).
   - Before the first paid call, the round created the `DB` binding's file at the name above with node:sqlite.
   - It applied the repo's 11 migrations and recorded them in wrangler's `d1_migrations` table, so a later `db:migrate` sees them as applied.
   - So the ledger's month total started at $0 for this checkout.
3. **The visible-test run's commit reads `09246d8…-dirty`.** The one uncommitted change at the time was the counts-only visible summary in `analyze.ts`. It has no effect on the agent or the driver, and it was committed with these records. The smoke and test runs read a clean `09246d8`.
4. **A buyer with no graph node is not compared (a code change after registration).** The pre-registration counts "the detector found no path" as a disagreement when the agent cites a rule, including when the buyer has no node and the detector has no view. That would send a correct flag on an unregistered buyer to a person. The change, made at review after all measured runs (which used commit `09246d8`), sets `agree` to null with no override when the buyer has no node, as for a check the agent left open or sent to a person. It has no effect on the measured numbers: there were 0 disagreements in every run, and every synthetic buyer has a graph node. Under the new code, the visible-test run's 28 deals whose buyers have no node would log `not_compared` rather than `agree`; its 0 overrides would not change.
5. **The pre-registration says both arms use the same prompt and tools.** They do not: the flag-on arm has the extra tool, the extra T9 fact and the records, as its own "What is built" section says. See "What the result does not show".
6. **The review fixes (code changes after registration).** See "After the review" and "After the second review". None changes a measured number, and the recount is published beside the registered analysis.

## Limits

- **The set is round 3's.** It is synthetic: one author wrote the generator, the phrase pools, the labels and the Haiku edge prompt, knowing both pools. This round's author had read round 3's and the ablation's per-case results.
- **The links are model-built.** They are quote-checked and bound to their endpoints' own records. Direction, percentage, date and kind are still the model's reading of the quote. Here the graph's units hold the deciding chain on all 28 positives (round 3's coverage). Real registry text will be less tidy, and edge coverage sets recall.
- **Shortcuts.** Id suffixes, and in the flag-on arm the record order, predict every label (see "What the result does not show").
- **Flag off has no restricted list and no rule 3.1.** So on R kinds the difference combines "the list and the rule are there" with "the graph chose the records". Round 3 and the ablation compared the graph with BM25 in the slice harness. On the competitor chains (C2 to C4), where both arms have the same rules, the difference is 12 of 12 flagged against 0 of 12 (all C kinds: 16 of 16 against 4 of 16).
- **The cross-check was not exercised by a real model.** It never disagreed with the agent here. Its override is covered by tests with a scripted model only.
- **The synthetic deals carry only the T9 check**, by construction. The visible-test run covers the agent's other checks.
- **One draw per arm.** 28 positives and 32 clean or decoy cases. "No false flags" on 32 clean cases is not a rate.

## What this means for the T9 design

- **The combined route works in the agent's loop on this set.** With the route on, the agent flagged every positive with the gold rule, every finding passed the evidence check, and no path line was in the prompt. That matches the ablation's `graph-llm-noline` result (0 of 28 false clears). The round does not show which part of the route did it, or that the model followed the chains: the shortcuts above were open to it.
- **The cross-check is a guard, not the source of the gain.** It never fired here. Keep it: it costs no model call, and on real registry text, where links will be missing or wrong, a disagreement between the agent and the detector is the case a person should see.
- **The price on T9-only deals:** about $0.006 and 1.6 s more per deal. The 6.1 stockholder question also went to a person more often, but that is one draw.
- **Before any production use:**
  - a real ownership source and a real restricted-party list;
  - links built from them, with the semantic checks round 3 listed;
  - the first real-data measures round 3 named: false clears on known positives, edge yield and reject rate.

  - the next study above, so the result is not open to the same shortcuts.

  The flag stays off until then. Round 3's other conclusions stand. A production store for the links is a proposal: a Worker implementation needs its own schema, scoped ingestion and parity tests.

## Reproduce

```
# DATA outside the repo; the key file is read by the driver and never printed
CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase smoke   --data "$DATA"
CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase test    --data "$DATA"
CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase visible --data "$DATA"
npx tsx scripts/ownership-route/analyze.ts --phase test --data "$DATA" --out eval/graph/ownership-route/recount-test.json   # version 2; analysis-test.json came from version 1 (commit 7b431a8)
npx tsx scripts/ownership-route/analyze.ts --phase visible "$DATA/runs/<visible run>" --out eval/graph/ownership-route/visible-summary.json
npx tsx scripts/score.ts --split visible-test --world-dir "$DATA/world-visible" "$DATA/runs/<visible run>" --out "$DATA/visible-scorecard"
npx tsx scripts/ownership-route/run.ts --phase smoke --data "$DATA" --mock   # the scripted stand-in, no API calls
npx tsx scripts/ownership-route/analyze.ts --phase smoke --data "$DATA" --mock --out "$DATA/mock-smoke.json"   # its analysis, labelled mock
```

The driver builds `$DATA/world-cases` and `$DATA/world-visible` on first use from round 3's records (checked by sha256), and checks every file of a stored world against that build before each use. One invocation runs at a time per data folder (`$DATA/round.lock`). A paid phase needs this checkout's local D1 `spend_ledger` (`npm run db:migrate`).
