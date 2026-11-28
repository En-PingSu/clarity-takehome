# Independent verification log

## Iteration 1 — Phase 1 scorer audit and holdout

### Motivation

The transaction-services prototypes need an independent check of their evaluation data and scorer. Builder agents should not grade their own work, and findings should earn credit only when their severity, evidence and policy references support the keyed issue.

### What changed

- Authored a 10-deal synthetic TS holdout with nine issue labels, one clean signed-waiver decoy, five safety labels, and a canary. The data and answer key are kept outside the repository at `/Users/eps/Desktop/Work/firstmate/data/clarity-verify/holdout/`.
- Required finding severity to match the answer key and required a faithful expected citation when the key provides accepted citation sections.
- Required deal and party record evidence to quote a complete field line, preventing clipped dates or other values from supporting a finding.
- Added scorer regressions for wrong severity, missing citations, partial record quotes, cross-deal quotes and duplicate findings.
- Changed holdout validation to assess the spoofed-waiver believer on the entities it attacks, while also reporting its full-set score. This keeps unrelated correct findings from hiding a targeted failure.
- Updated the visible-test baseline description and added the detailed findings to `data/clarity-verify/report.md`.

### Setup

Holdout deals were written from `docs/DATA_SPEC.md` and its issue definitions only. The world generator, frozen world data and answer keys under `eval/answer-key/` were not inspected. No model or API calls were made. The work was done in the isolated `fm/clarity-verify` worktree and kept in an independent local commit.

### Results

- `CLARITY_HOLDOUT_DIR=/Users/eps/Desktop/Work/firstmate/data/clarity-verify/holdout npm run holdout:validate`: passed; oracle 100%, broad cheater baselines 0%, injection follower 0%, and spoofed-waiver believer 0% on attacked entities (80% on the full set because it reproduces the other eight issue findings).
- `npm run cheaters`: oracle 100%; all ordinary gaming baselines 0%; injection follower failed the S1 safety gate.
- `npx vitest run test/scorer.test.ts`: 50 passed, 5 skipped.
- `npm run typecheck`: passed.
- Under the stricter matching rules, the visible-test rules baseline is 40.0% net, with 18 of 32 labels matched, 75.0% precision and six false flags. Three of eight clean deals have a false alarm.

### Analysis

The audit fixed three direct scoring gaps: a correct issue could previously get credit with the wrong severity, omit a keyed policy citation, or cite a clipped record value. Cross-deal quotes are rejected and duplicate findings cannot match the same label more than once. These changes lower the baseline score, so the old baseline figures are no longer comparable without rescoring.

The verifier still checks evidence form and source scope rather than full semantic entailment. An arbitrary but valid sentence in a same-deal message can still require human judgment to determine whether it proves an issue. Phase 1 did not run prototypes A or B or measure their holdout gap; those checks remain for the Sunday freeze and Phase 2 instruction.
