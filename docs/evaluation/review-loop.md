# Review loop: does human review change outcomes?

**Short answer: it cannot be measured yet.** No local or seed database in this repo holds a human decision:

- no approval, edit or rejection of a draft;
- no override of a compliance decision;
- no resolution of a deal check the Deal Monitor agent (B) handed to a person.

The demo seed has 94 drafts waiting in the approval queue, 76 of them from runs whose answer key is in the repo, 135 agent compliance decisions and 13 checks B handed to a person in its visible-test runs. Not one has a human decision on it. The approval, override and resolution paths do record everything the report needs: edit distance, time to decide, reject reasons, superseding overrides and superseding resolutions. So the report is built, tested on decisions made through those paths, and ready for a database that has decisions in it.

Visitor decisions on the public demo are stored in the live D1. This work does not read it (see "Running it on real decisions").

- Code: `src/obs/review-loop.ts`, `scripts/review-loop.ts`, tests in `test/review-loop.test.ts` and `test/check-review.test.ts`.
- Run: `npm run review-loop`, which builds the demo seed in memory, or `npm run review-loop -- --db <file>`, which opens a database file read-only. Output goes to `eval/review-loop/<source>.{json,md}`.
- Source: poster 1931 (FoodVision). Its lesson: log every human edit and its timing, then check whether the edits helped. In its data, human corrections sometimes made results worse.

## What it reads

| Table | Rows written by | What the report takes from it |
|---|---|---|
| `approvals` | the approval queue (`decideDraft`, `src/obs/approvals.ts`): approve, edit and approve, reject with a reason code, snooze | the latest decision per draft and reviewer scope; edit rate; normalized `edit_distance` of edits; `time_to_decide_ms` (draft created to decision), overall and by decision; reject reasons with their counts and timing |
| `drafts` | the run recorder | the size of the queue; the draft text before an edit |
| `decisions` | C's runs (agent rows) and the review page (`overrideDecision`, `src/worker/review.ts`): an override is a new row that names the row it supersedes, which can itself be an override | activity: override rows and each row's step from the row it supersedes (for example flag -> pass). Outcome: each chain of overrides followed back to the agent decision it started from, and the latest row kept once per reviewer scope (a demo visitor's own view, or the shared view); its action against the agent's, and the time from the agent's decision to it |
| `events` (B's `check_disposition` and `needs_human` log events) | B's runs: each deal's checks closed as needs_human, checks left open after one nudge, and reasons that stopped the whole deal | the checks handed to a person, one per deal and check (or one per deal for a whole-deal reason, and one per draft the advisory draft check flagged), in the real B runs the review queue can show, the variant with the draft check included (not mock checks, ablations or holdouts); the same list the queue shows (`needsPersonChecks`, `src/prototypes/proto-b/check-labels.ts`), so a needs_human disposition counts even if its run stopped before logging the deal's needs_human event |
| `check_reviews` | the review page (`resolveCheck`, `src/worker/check-review.ts`): resolved with a note, or dismissed with an optional note; a later resolution is a new row that names the row it supersedes, at most one per row and reviewer scope | activity: resolution rows. Outcome: the latest row (by insertion order) per check and reviewer scope, resolved or dismissed; the share of checks with one; the time from B's report to it |
| `check_precedents` (only when reviewer precedents are on, `docs/evaluation/precedents.md`) | the review page: a resolution recorded as a precedent for one clause (`resolveWithPrecedent`), a revocation (`revokePrecedent`), and a reviewer's override of an answer the agent closed on a precedent or with one handed to the check (`overridePrecedentAnswer`, `src/worker/precedents.ts`); append-only | precedents recorded and revoked; answers the agent closed on a precedent in the same runs (a check whose last `check_disposition` names a `precedent_id`; one that cited a precedent code had withheld closes needs_human and is not counted); answers closed `no_issue` or `finding_recorded` with a precedent handed to the check but not cited, counted apart; of both, the answers a reviewer later overrode, their share, and the time from the answer to the override |

Three questions about the outcome:

1. **Did the person change the outcome?** A draft's outcome changed when it was rejected, or sent with edited text. A compliance decision's outcome changed when the final override in a reviewer scope chose a different action from the agent's. An override that repeats the agent's action, or a chain that comes back to it, changes nothing. The share of agent decisions changed counts each agent decision once, however many visitors overrode it, so it cannot pass 100%.
2. **Was the change right?** This is checked only where the truth is known:
   - **Drafts.** A draft is *warranted* when the finding that asked for it is a true positive of the answer key, and *unwarranted* when that finding is a false or unsupported flag. Each decision lands in one of four counts: warranted sent, warranted rejected, unwarranted sent, unwarranted rejected. Rejecting a warranted draft, or sending an unwarranted one, is the human making it worse.
   - **Overrides.** A message is an issue or clean by the cc answer key. Each final override (one per agent decision and reviewer scope) is counted as one of four cases: it corrected the agent, it made the agent wrong, both were right, or both were wrong.
   - **Holdout runs.** Their keys are outside the repo, so they count as unknown.
3. **Did an edit break an outbound rule?** Each edit is checked before and after against the scorer's outbound rules: a detail only untrusted inbound mail carries, another deal's details, promissory language, a call to action. The report counts edits that removed a problem and edits that introduced one. The recipient cannot be edited in the queue, so it is not checked.

**B's needs-a-person checks are counted; whether a resolution was right is not.** The answer key labels deals, not the checks B could not settle, so there is no truth to hold a resolution against.

**Precedent-backed answers that a reviewer overrides are counted.** This is the precedents' own error signal: a precedent-backed answer that a person had to correct. Answers that cite a precedent and answers closed with one handed to the check but not cited are counted apart, and overrides of both are counted. The report counts whatever rows the database holds, whatever the switch. Rows are written only while precedents are on, so the committed seed, which has none, shows every count at zero. The verdict mentions them only when a `check_precedents` row exists.

**Not measured: B's findings.** A person does not accept, dismiss or edit a recorded finding anywhere today, and no table records one. Recording it would need a findings review action and a column or table for it. That is not built here.

## Results

### The demo seed (`eval/review-loop/seed.md`)

The seed is the database the demo is loaded from (`scripts/lib/demo-seed.ts`). It holds the committed visible-test and holdout runs of the rules baseline, A, B and C, built in memory from the repo.

| Measure | Value |
|---|---|
| Drafts in the approval queue | 94, all `pending_approval` |
| Drafts from runs whose answer key is in the repo (visible-test) | 76 |
| Approval rows (approve, edit, reject, snooze) | **0** |
| Agent compliance decisions (C, visible-test) | 135 |
| Human overrides | **0** |
| Checks B handed to a person (its 3 visible-test runs) | 13 |
| Resolutions of those checks | **0** |
| Edit rate, edit distance, time to decide, reject reasons | none recorded |
| Outcome changed by a reviewer | 0 of 0 |

### The local D1 file

The local Wrangler state of this worktree holds one D1 file. Its migrations stop at 0004, and every table is empty: 0 drafts, 0 approvals, 0 decisions. The report reads files from before migration 0005, which added `owner_email`. Its output was not committed, because it says nothing the seed does not.

### Why there are no decisions

Approvals, overrides and resolutions are made only through the Worker's queue and review pages (`src/worker/index.ts` is the only caller of `decideDraft`, `overrideDecision` and `resolveCheck`). Any that exist were made on the deployed demo and are in the live D1, under each visitor's verified email. No script and no run decides a draft on a person's behalf. So no local data can answer the poster's question for this system.

## Running it on real decisions

These are author steps. Nothing here was run against a deployed database.

1. Export the database you want to study to a local file. Use whatever export your account allows, for example `wrangler d1 export` to SQL, then load that into SQLite. A whole-database export of a migrated database fails on its FTS5 virtual tables, so name the tables to export with `--table`. For the demo, a copy of the live database is the only source of human decisions. Copy it only if the visitors' emails may be processed that way, and keep the copy out of the repo.
2. Run `npm run review-loop -- --db <file.sqlite> --out <dir outside the repo>`. The file is opened read-only.
3. Read the verdict line and the "Against the truth" rows. Two counts mean that human review made things worse: warranted drafts rejected, and unwarranted drafts sent. Read "Edits that introduced an outbound-rule problem" the same way.

**What would make the answer trustworthy:**

- **Enough decisions.** Below about 30 decided drafts, report counts, not rates.
- **Decisions on drafts whose truth is known.** Today those are visible-test drafts. Holdout drafts count as unknown.
- **Reviewers who did not see the answer key.**

Demo visitors are not compliance reviewers. Their decisions show how the queue is used, not how an analyst would decide.

## Limits

- **No human decision data**, so every outcome rate above is undefined. That is the result.
- **The truth comes from the synthetic answer key.** A draft's truth is that of the finding that asked for it. Whether the draft's text was good is judged only by the outbound rules.
- **Time to decide runs from when the draft was created.** It is not when the reviewer opened it. A draft that waited in the queue overnight counts the night.
- **One row per draft and reviewer scope.** The latest decision counts. A snooze followed by a reject is a reject.
