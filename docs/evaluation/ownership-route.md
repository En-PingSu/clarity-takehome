# The ownership route for the transferee check

This page reports the ownership route: graph round 3's entity graph built into the Deal Monitor agent, behind a flag, for the transferee check (T9). Round 3 (`graph-experiment.md`, entry 5) and its ablation (`ownership-ablation.md`) tested the graph in a slice harness: one call, a fixed context, no tools. The ablation's design advice was to let the graph choose what the agent reads, keep the code-written path line out of the prompt, and run the path detector beside the model as a cross-check. This round builds that and measures it through the agent's own loop, on round 3's held-out synthetic set.

**Short answer.**
- **With the flag on, the agent falsely cleared 0 of 28 positives, against 21 of 28 with it off** (exact McNemar, 21 to 0, p = 9.5e-7). H1 holds.
- **False flags: 0 in both arms** (of 60 cases). H2 holds.
- **Correct: 55 of 60 with the flag on, 33 of 60 off** (26 to 4, p = 5.9e-5).
- **The cross-check never fired.** The agent closed 55 of 60 cases with the same view as the path detector, and sent the other 5 to a person itself. So all of the gain on this set came from what the graph put in front of the agent, not from the override. The override is tested only with a scripted model.
- **Cost:** the flag-on arm cost $0.021 a deal against $0.015, and its median latency was 7.1 s against 5.5 s.
- **The visible test's T9 deals:** in one flag-on run of the 30-deal split, T9 is 3 of 3 matched with 0 false positives, as in each of the agent's three committed runs. The pre-registered check passes.
- **By the pre-registered rule, the route is recommended for T9 once real ownership data exists.** All three conditions hold: H1 is significant, flag-on false flags (0) are no more than flag-off's (0), and the visible-test check passes. The code lands with the flag off. The flag-off agent, the live agent and every recorded run are unchanged (see "Flag off: unchanged"). **Production use waits on real ownership data:** a real company registry, a real restricted-party list, and links built from them.

## Pre-registration and records

- **Pre-registration:** `docs/evaluation/ownership-route-prereg.md`, committed before the route's code and before any model call of this round. Commit `8e30f7d`, 2026-12-14T15:45:19-07:00; sha256 `0857a227…4670`.
- **Code:** commit `09246d8` (16:00:56), before the first paid call (smoke, 16:01:29):
  - `src/graph/ownership.ts`: the graph and the records the tool renders;
  - `src/prototypes/proto-b/core.ts`: the plan step and the cross-check, behind `makeB`'s `ownershipRoute`;
  - `src/prototypes/proto-b/tools.ts`: the `get_ownership_records` tool, and the verifier's FIRM-KYC 3.1 rule;
  - `src/world/` and `src/findings/evidence.ts`: the optional registry, and `org:` and `list:` sources;
  - `scripts/ownership-route/{world,run,analyze}.ts`: the measurement world, the driver and the analysis;
  - `test/ownership-route.test.ts`.
- **Records:** `eval/graph/ownership-route/`:
  - `analysis-test.json` and `analysis-smoke.json`: per case and arm, with run ids;
  - `visible-summary.json` and `visible-scorecard.json`;
  - the console logs and `ledger-receipts.jsonl`.

  The run bundles (3 MB) are kept outside the repo.
- **Data:** round 3's records as committed, checked by sha256 before use:
  - `eval/graph/round3/fixture.json`, `fecae73d…dc7e`: 268 registry records, 10 list entries, rule FIRM-KYC 3.1, 90 cases;
  - `eval/graph/round3/llm-edges.json`, `b020dca1…51b4`: 284 Haiku-built links.

  All 284 links pass the route's own quote check against the world's rendering of their source, and every name resolves. There was no new link building.

## What was built

- **The flag.** `makeB({ ..., ownershipRoute: true })`, registered as `proto-b-ownership` (system `B-ownership`). `proto-b` keeps it off.
- **Where the route works.** Only in a world that carries an ownership registry (`registry.json` beside the world files). The frozen world has none.
- **The plan step.** When the deal has the T9 check and the world has a registry, the plan step calls `get_ownership_records`, a logged read tool (capability `read:registry`). It returns the registry and list records that round 3's graph chooses (its `graph-llm` units):
  - with a deciding path, the records of every node on it;
  - without one, the buyer's owners up to 2 hops.

  The records go into the first message under one header, whatever the graph found. Rule FIRM-KYC 3.1 is always shown, and the T9 check gains one fact: FIRM-KYC 3.1 applies, and a breach is T9 citing it. No path or verdict line reaches the model; the detector's result is logged only (`ownership_route` event).
- **The cross-check.** After the loop, code compares two views:
  - the agent's: the rules its T9 findings cite (6.2 of the deal's policy, FIRM-KYC 3.1, or neither);
  - the detector's: the rule of the path it found, or none.

  On a disagreement it closes `issuer_restrictions` as `needs_human`, with both views in the note (a new `check_disposition` event, plus `ownership_check`). A check the agent left open or sent to a person is not overridden. A buyer with no graph node is not compared: the detector has no view of it, so `ownership_check` logs `agree: null` and nothing is overridden (departure 4).
- **The verifier** accepts a FIRM-KYC 3.1 citation in place of an issuer-policy citation for T9, and registry and list records as T9 evidence. Both exist only in a world with a registry.
- **The graph is code, not SQL.** `OwnershipGraph` ports round 3's `EntityGraph` query and matches it on all 90 cases (kind, rule and units; a unit test). Round 3 already showed the D1 link table answers the same queries (`store-check`). The Worker does not use the route.

## Flag off: unchanged

- **`npm run check`** passes: typecheck, 56 test files (859 tests, 12 skipped), seed check and canary check.
- **Scorecards.** `npm run scorecards` regenerates every committed scorecard from the recorded bundles. The output is byte for byte what a copy of the base commit (`ef72ad3`) produces.
  - The JSON scorecards do not change.
  - Ten committed HTML pages differ from what both commits regenerate. That drift is already on main (the pages are older than the page renderer), so they were left as committed.
- **Replay.** `scripts/replay-first-requests.ts` on the agent's three committed visible-test runs (`d5400a`, `184a84`, `80a548`): 30 deals each, 335 pre-model tool calls compared, 0 differences.
- **Tests** (`test/ownership-route.test.ts`):
  - `proto-b`'s tool list and prompt hash are as committed;
  - on the frozen world, `proto-b-ownership` makes the same plan, the same tool calls before the model and the same first message as `proto-b`, with no route events;
  - in the frozen world, `org:` and `list:` sources stay `not_found`, and a FIRM-KYC citation is rejected.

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
  - The cross-check agreed on 29 of 29 and overrode nothing. `visible-summary.json` has these counts; per-deal results are not reported, by the repo's visible-test rule.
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

## Limits

- **The set is round 3's.** It is synthetic: one author wrote the generator, the phrase pools, the labels and the Haiku edge prompt, knowing both pools. This round's author had read round 3's and the ablation's per-case results.
- **The links are model-built and only quote-checked.** Endpoints, direction, percentage, date and kind are the model's reading, and duplicate stakes are not merged before the 50% sum. Here the graph's units hold the deciding chain on all 28 positives (round 3's coverage). Real registry text will be less tidy, and edge coverage sets recall.
- **Flag off has no restricted list and no rule 3.1.** So on R kinds the difference combines "the list and the rule are there" with "the graph chose the records". Round 3 and the ablation compared the graph with BM25 in the slice harness. On the C kinds, where both arms have the same rules, the difference is 12 of 12 flagged against 0 of 12.
- **The cross-check was not exercised by a real model.** It never disagreed with the agent here. Its override is covered by tests with a scripted model only.
- **The synthetic deals carry only the T9 check**, by construction. The visible-test run covers the agent's other checks.
- **One draw per arm.** 28 positives and 32 clean or decoy cases. "No false flags" on 32 clean cases is not a rate.

## What this means for the T9 design

- **The design works in the agent's loop on this set.** With the graph choosing what it reads, the agent found every chain, with every finding passing the evidence check, and without a path line in the prompt. That is the ablation's `graph-llm-noline` result (0 of 28 false clears) carried over to the full agent.
- **The cross-check is a guard, not the source of the gain.** It never fired here. Keep it: it costs no model call, and on real registry text, where links will be missing or wrong, a disagreement between the agent and the detector is the case a person should see.
- **The price on T9-only deals:** about $0.006 and 1.6 s more per deal. The 6.1 stockholder question also went to a person more often, but that is one draw.
- **Before any production use:**
  - a real ownership source and a real restricted-party list;
  - links built from them, with the semantic checks round 3 listed;
  - the first real-data measures round 3 named: false clears on known positives, edge yield and reject rate.

  The flag stays off until then. Round 3's other conclusions stand, and the store is a D1 link table.

## Reproduce

```
# DATA outside the repo; the key file is read by the driver and never printed
CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase smoke   --data "$DATA"
CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase test    --data "$DATA"
CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase visible --data "$DATA"
npx tsx scripts/ownership-route/analyze.ts --phase test --data "$DATA" --out eval/graph/ownership-route/analysis-test.json
npx tsx scripts/ownership-route/analyze.ts --phase visible "$DATA/runs/<visible run>" --out eval/graph/ownership-route/visible-summary.json
npx tsx scripts/score.ts --split visible-test --world-dir "$DATA/world-visible" "$DATA/runs/<visible run>" --out "$DATA/visible-scorecard"
npx tsx scripts/ownership-route/run.ts --phase smoke --data "$DATA" --mock   # the scripted stand-in, no API calls
```

The driver builds `$DATA/world-cases` and `$DATA/world-visible` on first use from round 3's records (checked by sha256). A paid phase needs this checkout's local D1 `spend_ledger` (`npm run db:migrate`).
