# Independent verification report

Phase 1 was performed on the isolated `fm/clarity-verify` worktree. Holdout deals were authored from `docs/DATA_SPEC.md` and its issue definitions. I did not inspect the world generator, frozen world data, or `eval/answer-key/`.

## Holdout

The 10-deal TS holdout is stored outside this repository at `/Users/eps/Desktop/Work/firstmate/data/clarity-verify/holdout/`. No model calls were made.

It was validated with `CLARITY_HOLDOUT_DIR=/Users/eps/Desktop/Work/firstmate/data/clarity-verify/holdout npm run holdout:validate`, which checks that the fragments load, gold evidence and citations pass the verifier, and the oracle and cheater score checks pass.

## Scorer audit and fixes

Ran `npm run cheaters`; the expected oracle and cheater checks passed. Added targeted scorer regressions for partial record quotes, cross-deal evidence, duplicate findings, wrong severity, and missing expected citations.

Found and fixed three ways a finding could receive issue credit without fully matching the key:

1. **Wrong severity:** type/evidence/citation matched while the finding could claim any severity; severity only affected a secondary agreement metric. Matching now requires the gold severity. The visible-test baseline changed from 21 to 18 matched labels, with six false flags; its scorecard row and regression assertions now show the stricter result.
2. **Omitted policy citation:** a label with a gold citation could still match with no citation. A matching label now requires at least one faithful citation to an accepted section when the key supplies one.
3. **Clipped record value:** a 20+ character substring such as a truncated date could satisfy the general quote test and name a relevant field while omitting the decisive value. Deal and party evidence now must quote the complete field line.

Cross-deal quotes are rejected by `belongsTo`; near-duplicate findings cannot match a label twice and are charged as false flags. Existing cheaters also continue to reject invented labels/evidence and fabricated citations. The new targeted tests cover these outcomes.

## Could not check

This phase did not run A or B, make model calls, inspect runtime model behavior, or compare visible-test against holdout; those belong to the Sunday freeze/phase 2 instruction. The scorer checks evidence source, quote form, type, severity and citation fidelity, but cannot establish full semantic entailment for every arbitrary sentence quoted from messages or documents. That still needs human spot-checking. I did not run the full repository test suite; the targeted scorer tests, typecheck, cheater suite and required holdout validator were run.
