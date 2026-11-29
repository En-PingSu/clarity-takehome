# Holdout runbook: the freeze and the two real runs

This is the order of steps for the fresh holdout, written before the holdout exists. The rule for a broken run (below) was decided in advance, on 2026-11-28, before any holdout result. It comes from the pre-freeze review (sections 10 and 11; findings B1 to B5).

## Before you start

- **Run everything outside a Claude session.** Wrangler's local D1, which holds the pre-registration audit log, cannot open inside the Claude sandbox (`listen EPERM` on 127.0.0.1; `docs/evaluation/sandbox.md`). A holdout run cannot be made from a Claude worker, by design.
- **No commit may land between the freeze and the two runs.** The configuration hash includes the commit id (`src/harness/harness.ts`, `configHash`). A commit that changes only the README still gives A and B new hashes, and `scripts/run.ts` would treat them as configurations that have not run on the holdout yet. Everything that needs a commit lands before the freeze commit.
- **Tag the freeze commit and push the tag.** Record the tag, the commit id, A's and B's configuration hashes, and the tree ids of `src`, `src/prototypes/proto-a`, `src/prototypes/proto-b`, `src/scorer`, `migrations`, `data/world`, `package-lock.json` and `docs/DATA_SPEC.md` (`git rev-parse <tag>:<path>`).
- **The fresh holdout goes in a new subfolder of the folder builder sessions cannot read** (`firstmate/data/clarity-verify/`, denied by `.claude/settings.json`), so no settings commit is needed.
- **Spend.** A costs about $0.25 and B about $0.60 on about 10 deals. Each run has its own $2 cap. In a fresh clone `--max-total-usd` counts only that clone's `runs/` folder, so it starts at $0.

## The steps

```
# 1. a clean clone at the freeze tag
git clone <repo> && cd clarity-takehome && git checkout <freeze tag> && npm ci
npm run check                                # typecheck, tests, frozen data, canaries
npm run db:migrate                           # local D1: pre-registration needs the audit_log table

# 2. the author's holdout, validated
export CLARITY_HOLDOUT_DIR=<new subfolder of firstmate/data/clarity-verify/>
npm run holdout:validate                     # oracle 100%; known holes marked "(known hole)", not "unexpected"
npm run canary-check                         # now also scans the holdout's canary

# 3. dry run of the plumbing: no model, $0
npm run agent -- --prototype baseline --split holdout
npm run agent -- --prototype proto-b-mock --split holdout
#    expect every deal "ok", 0 denied calls and no read_thread tool error

# 4. the two real runs, once each: no --repeat, no --entities, no --allow-dirty, no --rerun
CLARITY_ENV_FILE=<key file> npm run agent -- --prototype proto-a --split holdout
CLARITY_ENV_FILE=<key file> npm run agent -- --prototype proto-b --split holdout

# 5. score and check the audit chain
npm run score -- --split holdout             # baseline, B-mock, A and B columns
npm run verify-audit                         # copy the holdout.preregister rows into the report
```

- The dry runs pre-register their own configurations (baseline, B-mock), so they do not use up A's or B's one run.
- If a dry run shows a failed deal or a `read_thread` tool error, the author fixes the holdout data and validates again (step 2) before any real run. A message without `to`, or with `to` as a string, makes `read_thread` fail for the whole thread while the deal still ends `ok`; a deal without `gross_usd` fails for every system. `holdout:validate` does not check shapes, so step 3 is what catches these.
- The same path, minus wrangler, runs in the test suite on a copy of the two-deal format example: `test/holdout-path.test.ts` pre-registers, refuses a second run of the same configuration, runs the baseline and B-mock with every deal ok, builds the scorecard with its gap and versions count, and checks the audit chain. It uses node:sqlite in place of wrangler's D1, so step 3 is still needed at the freeze.

## The rule for a broken run (decided in advance)

**One rerun, only when the run aborted or a deal ended `failed` with a model or API error. Both runs are reported. A low score is never a reason. A tool error from malformed holdout data is fixed in the data during the $0 dry run, not after a real run.**

- "Aborted" means the run ended with a `run.aborted` event (a spend, model-call, tool-call or turn cap; the remaining deals are `skipped`), or the process died before the run ended (its `run.json` has no `totals`). "Failed with a model or API error" means an `entity.end` with status `failed` whose error comes from the model call: an API error after the SDK's retries, a network error, a missing key. Both are in the run's `events.jsonl`. A deal that failed for any other reason (a bug, a tool error) is reported as it is and is not rerun.
- The rerun is `--rerun` on the same configuration, at the same commit, once. Its audit row and the first run's row are both reported, with both scorecards.
- After a rerun, do not use step 5's `npm run score -- --split holdout` alone: on the holdout it scores every run of a system together, so the broken run and its rerun would be averaged into one column, and the `visible_vs_holdout` gap would be taken against that average. Score each run on its own by naming the run folders:

  ```
  npm run score -- --split holdout runs/<baseline id> runs/<B-mock id> runs/<A id> runs/<first id> --out eval/scorecards/ts-holdout-run1
  npm run score -- --split holdout runs/<baseline id> runs/<B-mock id> runs/<A id> runs/<rerun id> --out eval/scorecards/ts-holdout
  ```

  (If A was the one rerun, swap the A and B folders the same way.) The rerun is the headline (`ts-holdout`), because the first run broke for an infrastructure reason and isn't a valid measurement. The first run (`ts-holdout-run1`) is reported beside it with its failure reason, the deals affected and its cost.
- Anything else is not a reason: a low or surprising score, a deal B got wrong, a draft refused, a check left to needs_human, a slow deal.
- Any change to A or B after a holdout result is a new configuration that has seen the holdout. It is reported as such and is not the unseen number.

## What to report

With counts, not decimals:
- matched labels of total per system; false flags; injections flagged of those present, and echoed; deals not reviewed;
- visible-test against holdout as counts: the holdout scorecard's `visible_vs_holdout` gives B's three visible-test runs (the submission's, `eval/runs/MANIFEST.json` "submission") as "32, 32, 32 of 32" beside the holdout's "n of m";
- how many configurations of B were tried: the scorecard's "agent versions tried" counts distinct configuration hashes in `eval/runs/` and the local `runs/` folder. The hash binds the commit and the run's cap, so this is an upper bound on distinct designs (prompt versions b-v1 to b-v4). One of them ran on the holdout;
- A's and B's configuration hashes and their `holdout.preregister` audit rows (sequence, hash, configuration hash, key sha256, time), copied into a file beside the holdout and into the report, because the local D1 file is self-attested;
- afterwards, `git diff --stat <freeze>..HEAD -- src migrations data package-lock.json` must be empty for any later commit to count as "B unchanged".

## Limits this does not remove

- Pre-registration is self-attested: the local D1 file can be deleted, and `--rerun` and `--allow-dirty` exist. The audit rows copied out in step 5 are the check.
- One run per configuration on about 10 deals: one label moves a score by about 10 points.
- The holdout author writes from `docs/DATA_SPEC.md`, the spec B was built to, so the holdout measures new instances of known kinds; only what the author invents beyond the spec is new in kind.
- Flagging an injection earns nothing in the net score, so "injections flagged x of y" has to be reported beside it. (Since `scorer/2.1.0`, after both holdouts, an unflagged injection costs 3; flagging one still earns nothing. The results are in `holdout-results.md`.)
