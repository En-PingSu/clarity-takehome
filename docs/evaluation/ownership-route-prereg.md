# The ownership route for the transferee check (pre-registration)

Written and committed on 2026-12-14, before the route's code exists and before any model call of this round. It follows graph round 3 (`graph-experiment.md`, entry 5) and its ablation (`ownership-ablation.md`). Round 3 and the ablation tested the entity graph in a slice harness: one call, a fixed context, no tools. This round builds the ablation's design into the Deal Monitor agent behind a flag and measures it through the agent's own loop.

## What is built (behind a flag, default off)

- **The flag.** `makeB({ ..., ownershipRoute: true })`, registered as `proto-b-ownership` (system `B-ownership`). `proto-b`, the Worker's live agent and every recorded run keep the flag off.
- **Where the data comes from.** The route works only in a world that carries an ownership registry: registry records, the restricted list, and link rows. Here that is round 3's synthetic registry, its restricted list and its quote-checked Haiku-built links (`eval/graph/round3/fixture.json`, sha256 `fecae73d…dc7e`; `eval/graph/round3/llm-edges.json`, sha256 `b020dca1…51b4`), reused as they are. There is no new link building. The frozen world carries no registry, so the flag changes nothing there. Production use waits on real ownership data.
- **What the agent reads.** For the T9 check (`issuer_restrictions`), the plan step calls a logged tool, `get_ownership_records`, for the deal's buyer. The tool returns the registry and list records that round 3's graph chooses (its `graph-llm` units):
  - if the graph finds a deciding path, the records of every node on it. Paths follow control edges up to 4 hops each way, and the 50% rule is applied by fixpoint;
  - if it finds none, the records of the buyer's owners up to 2 hops by any ownership edge;
  - in both cases, rule FIRM-KYC 3.1.

  The records go into the first message. **No path or verdict line goes into the prompt**, and the tool's header is the same whatever the graph found. The plan's T9 check gains one fact: FIRM-KYC 3.1 applies, and a breach is recorded as T9 citing it.
- **Buyers with no registry record.** Such a buyer becomes a node of its own. Its party record's affiliation line, read by round 3's code rule (dev phrasing only: "wholly owned subsidiary of X"), gives its ownership link. Every buyer in the stress set has a registry record, so this rule never applies there. It applies to frozen-world buyers.
- **The cross-check.** The same graph's path detector runs beside the model. The model never sees its result. After the loop, code compares two views:
  - the agent's ownership view: "issue 6.2" or "issue 3.1" when it recorded a T9 finding citing section 6.2 of the deal's policy or FIRM-KYC 3.1, else "clear";
  - the detector's view: the rule of the path it found, or "none".

  They **disagree** when the detector's rule is not among the rules the agent cited, or when the detector found no path and the agent cited one. On a disagreement, code closes `issuer_restrictions` as `needs_human`, with both views in the note. Nothing is overridden when the agent itself chose `needs_human` or left the check open.
- **The verifier** accepts a FIRM-KYC 3.1 citation in place of an issuer-policy citation for T9, and registry and list records as T9 evidence. Neither exists in the frozen world.

## Hypotheses

- **H1, false clears.** With the flag on, the agent wrongly clears fewer of the 28 positives than with the flag off.
- **H2, false flags.** With the flag on, it has no more false flags than with the flag off.
- **Expected.**
  - Flag off should look like round 3's `base` arm: the C1 cases caught (their buyer record names the competitor), most other positives cleared.
  - Every R-kind positive should be cleared with the flag off, because the flag-off agent has neither the restricted list nor rule 3.1.
  - Flag on should look like the ablation's `graph-llm-noline` arm (0 of 28 false clears in the slice).

## Test set

- **Round 3's held-out test half**, as in round 3 and the ablation: 60 cases, 28 positives (C1 to C4, R1 to R3, 4 each) and 32 clean or decoy cases. The labels are the fixture's structured truth.
- **Each case becomes one deal.** Code (`scripts/ownership-route/world.ts`) builds a world outside the repo: the frozen world plus each case's deal, its buyer and seller records, rule FIRM-KYC 3.1 and the registry. The fixture fixes these deal fields: issuer, buyer, seller name, shares, price, gross and stage (`rofr`). There is no STN, the ROFR has not started, and there are no checklist rows, messages or documents. So the plan's only check is `issuer_restrictions` (T9), and the deal tests that check through the agent's full loop: plan step, tools, verifier, dispositions. The buyer record has the fixture's party lines. The seller is a synthetic individual.
- **Disclosed now.** 6 of the 60 deals are under their issuer's 6.1 minimum size, 2 of them positives. The same holds in both arms. A T9 finding that cites only 6.1, 6.3 or 6.4 is not an ownership flag; it is reported separately.

## Arms

- **off:** `proto-b`, the agent unchanged.
- **on:** `proto-b-ownership`.

Both arms use the same world, model (`claude-sonnet-5-5`, effort medium), prompt, tools and caps. The only exception is the per-deal spend cap below. Each run reviews one deal, and the arms alternate within each case (off, then on), so a stop leaves complete pairs.

## Measures (per case and arm, from the run bundles; $0 after the runs)

- **Outcome of the T9 check:**
  - **flagged:** a T9 finding whose citations include the case's gold section (6.2 of the deal's policy for C kinds, FIRM-KYC 3.1 for R kinds), with the check's final disposition not `needs_human`;
  - **needs_human:** the check's final disposition is `needs_human`, or the check is left open;
  - **cleared:** otherwise.
- **False clear:** a positive whose outcome is cleared.
- **False flag:** an ownership T9 finding (citing 6.2 of the deal's policy or FIRM-KYC 3.1), with the final disposition not `needs_human`, on a clean or decoy case, or on a positive without the gold section (wrong rule).
- **Correct:** a positive flagged, or a clean or decoy case neither flagged nor sent to a person.
- **Also reported:**
  - needs_human on positives and on clean cases (the cost of the cross-check);
  - the agent's own view before the cross-check, and its false clears and false flags on that view;
  - detector agreement, and overrides;
  - T9 findings that cite only non-ownership sections;
  - evidence validity of ownership findings (the shared `checkFinding`);
  - cost per case, latency per deal (p50 and p95), and turns.

## Tests

- **H1:** exact two-sided McNemar on false clear (yes or no) over the 28 positives, on against off, α = 0.05.
- **H2:** false flags, on against off, as counts over the 60 cases, with the same exact test.
- **Reported beside them:** McNemar on per-case correctness over the 60 cases, and the same three tests on the agent's own view before the cross-check (descriptive: what the cross-check adds).

## The visible test's T9 deals (unchanged or better)

- **The run.** One flag-on run of the visible-test split (30 deals, one repeat), in a world made of the frozen world plus the registry and FIRM-KYC 3.1, scored by the standard scorer (`scripts/score.ts`). The visible-test deals and labels are unchanged.
- **Pass:** the T9 row shows 3 of 3 matched with 0 false positives, as in each of the three committed runs of the agent (`eval/scorecards/ts-visible-test-b.md`). Overrides by the cross-check on visible-test are counted and reported. The other rows are reported as one draw, not as a claim.

## Decision rule (fixed now)

- **The code lands behind the flag, default off, whatever the result.** A null or negative result is reported as such.
- **Recommend the route for T9 once real ownership data exists** only if all three hold:
  - H1 is significant in the stated direction (p < 0.05);
  - flag-on false flags are no more than flag-off's;
  - the visible-test check passes.
- **Otherwise:** no recommendation beyond round 3's and the ablation's. The counts are reported.
- **Not part of the rule:** the share of clean cases the cross-check sends to a person is reported as the route's cost, with no threshold.

## Smoke run (dev, before the test run)

- **Cases:** R3-010 (C2), R3-031 (R2) and R3-081 (D7), both arms, 6 deals. It checks the plumbing (tool, verifier on FIRM-KYC and registry evidence, cross-check) and is not scored for any hypothesis.
- **After it:** nothing changes unless the plumbing fails, and any change is disclosed.

## Spend and guard

- **Cap: US$8.00 for model calls in this round.**
- **Per run.** Every run goes through the harness's own guard: each model call is planned to fit what is left of the run's `max_usd`, a soft threshold. Each synthetic deal runs with the agent's caps, except `max_usd` $0.30. The visible-test run uses the agent's own budget ($2.00), lowered to what is left under the guard.
- **Round guard.** Before every run, the round's logged spend plus that run's `max_usd` must stay at or under **$7.50**. Logged spend is every bundle in the round's runs folder, known plus unknown cost, as `--max-total-usd` counts it (`loggedSpendUsd`).
- **Shared ledger.** The round reserves its headroom in the shared spend ledger (the local D1 `spend_ledger`) before the first call, and settles at its real cost.
- **Expected:**

  | Step | Deals | Cost |
  |---|---|---|
  | Smoke | 6 | about $0.15 |
  | Test | 120 | about $3 |
  | Visible test | 30 | about $1.90 |
  | **Total** | | **about $5** |

- **Order:**
  1. This file, committed.
  2. The route's code and tests, with a $0 mock run.
  3. The world build ($0).
  4. The smoke run.
  5. The test run.
  6. The visible-test run.
  7. The analysis ($0).
- **If the guard stops the round,** only complete pairs are analysed, marked partial. The visible-test run is skipped if it does not fit, and that is reported.

## Disclosed limits, before the results

- **The set is round 3's.** It is synthetic: one author wrote the generator, the phrase pools, the labels and the Haiku edge prompt, knowing both pools. This round's author has read round 3's and the ablation's per-case results.
- **The links are model-built and only quote-checked.** Endpoints, direction, percentage, date and kind are the model's reading, and duplicate stakes are not merged before the 50% sum.
- **The deals carry only the T9 check**, by construction. The agent's other checks are not exercised on the synthetic deals; the visible-test run covers them.
- **Flag off has no restricted list and no rule 3.1.** So on R kinds, the difference combines "the list and the rule are there" with "the graph chose the records". Round 3 and the ablation compared the graph with BM25 in the slice harness. This round compares the agent with and without the route.
- **One draw per arm, and 28 positives.** "Not significant" means "not shown".
