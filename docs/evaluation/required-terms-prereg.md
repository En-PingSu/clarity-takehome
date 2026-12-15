# Required terms: pre-registration

Written and committed on 2026-12-14 (UTC), before any paid model call of this round. Base: main `ef72ad3`. The terms rubric, its grader, the settled key and the held-out set are unchanged. The Deal Monitor agent's deal loop, its prompt and its recorded runs are unchanged. The check is off by default. Results go in `required-terms.md`.

## 1. Why this round

The terms rubric round (`realism.md`, "The terms rubric") found that the agent cites the right clause far more often than it states every term of that clause. In the structured run, both draws cite 53 of 53 on the settled key. But only 31 and 36 of 53 answers state every graded term in their fields. The rest leave out a limit, a later period or a consequence while citing the clause that states it.

This round tests the first improvement on the author's list: state every required term, not just the right clause. The model is shown a short checklist of the terms an answer to that kind of question must state. Code checks that the final answer covers each one before accepting it. An answer that leaves one out gets one more attempt, told which terms are missing.

## 2. The check (frozen here)

**Code.** `src/prototypes/proto-b/required-terms.ts` (sha256 `18aae6be570ab435b5c56f88dc096530bef1b28d7bb3cee48140e212556511b6`). The clause test's runner turns it on with `--required-terms` (`scripts/realism/real-rules-eval.ts`, sha256 `1d16835ccd51750f8d06ee94698474882c014685364c3fb9ae6a8bf80737cb77`). It needs `--structured`, because the check reads the structured answer's fields. Prompt version `rr-v2-structured-rt`.

**The checklist, one per question kind:**

| Kind | Id | What the answer must state |
|---|---|---|
| ROFR (first refusal, first offer, first negotiation) | holder | who holds the right (each holder, in order, if there is more than one) |
| | scope | what it covers: which transfers, sales or shares, and any limit or exclusion |
| | notice | the notice that starts it: who must give it, and what it must contain |
| | periods | each period in the process (to exercise, for any later holder, to complete the sale after the right lapses): its length and what starts it |
| Assignment | consent | whether an assignment needs consent, whose, and any standard for giving it (for example, not to be unreasonably withheld) |
| | exceptions | assignments allowed without that consent (for example to an affiliate or a successor), and their conditions |
| | consequence | what follows an assignment that breaks the clause |
| Change of control | trigger | what counts as a change of control: the events, and any ownership threshold |
| | consequence | what follows it: consent needed, a right to terminate, a deemed assignment, a payment or another effect |
| | notice | any notice that must be given, and any deadline or period that runs |
| Co-sale | holder | who holds the co-sale right |
| | trigger | which sales, by whom, set it off |
| | share | how much each holder may sell alongside (the pro rata share or formula) |
| | period | the period to elect to join: its length and what starts it |

**What changes with the check on:**
1. **The first message.** After the question, it shows the checklist for the question's kind, and says: "Name the ids each terms entry states in its covers. If the agreement's text does not state one, list it in not_stated with a short note; do not cite an unrelated section to fill it."
2. **The answer tool.** Each `terms` entry may also carry `covers`, the checklist ids it states. The answer may also carry `not_stated`: the ids the text does not state, each with a note. The system prompt is unchanged.
3. **The code check.** It runs after the verifier, on a found answer only. A checklist id is covered when either:
   - an entry names it in `covers` (case, spaces and punctuation ignored); for `periods` and `period`, that entry must also give both `period` and `starts`; or
   - the id is listed in `not_stated`.

   An answer with an uncovered id is rejected once, with the message "answer incomplete: the terms list leaves out ..." naming each missing id and what it asks for. The check has its own single retry, apart from the verifier's, and adds one turn to the question's budget when it fires. The answer after that retry is recorded whatever it covers.
4. **The record.** Each question records `required_terms`: whether the check retried, the ids missing at first, the final coverage, the ids still missing, and `not_stated`.

**Where it applies.** Only the clause-answer step, as the clause test runs it. The agent's deal loop (`core.ts`, `plan.ts`, `tools.ts`, `prompt.ts`) does not read the check. A test asserts this.

**How the checklist was written.** A builder agent wrote it once per kind, from what that kind of clause generally contains and from the author's examples (ROFR: holder, exercise period and its start, notice requirement; assignment: consent default and exceptions; change of control: trigger, consequence, notice or deadline). It was not written per question, and it was not derived from the answer key, the terms rubric or any question's labels. No code of the check reads them. A test asserts that the checklist names no number, section, issuer or question.

**Disclosed.** The builder agent had read the published terms-rubric report (`realism.md`) before writing it. That report lists the kinds of terms the structured draws leave out (mostly limits, later periods and consequences). So the checklist is not blind to the kinds of term this test grades, only to the questions and their gold terms. The 53 questions are also a seen set: every change to the agent has been made against them.

## 3. Arms, questions and draws

- **Off:** the clause test's structured answer as the terms rubric round ran it (`--structured`, prompt `rr-v2-structured`). It uses the agent's model and effort (`claude-sonnet-5-5`, medium, `max_tokens` 8,000), BM25 top 3 in the first message, the search tool, the none check, and the verifier with address hints and one retry.
- **On:** the same, with `--required-terms`.
- **Questions:** the settled key's 53 graded positives (`--settled-positives`).
- **Draws: 3 per arm.**
  - **Off** is the terms rubric round's two saved draws (`eval/realism/rubric/structured-d1.json` and `-d2.json`) plus one fresh draw, `required-terms-off-d3.json`.
  - **On** is three fresh draws, `required-terms-on-d1.json` to `-d3.json`.
- **Why the off arm reuses two saved draws: the US$10 cap.** Six fresh draws would cost about US$11 (section 8). The saved draws ran on `ac13b64`. Since then, the runner's structured path has changed only in flag validation and comments (`git diff ac13b64 ef72ad3`). With the check off, this branch sends the same request bytes as main does. That was checked at $0 by running both trees against the same scripted fake API (section 7). The fresh off draw is a drift check: it is reported beside the two saved draws.
- **Order:** on d1, off d3, on d2, on d3. Each starts after the one before has finished.
- **Data:** the realism corpus, kept outside the repo, as in every earlier round: `policies.json` sha256 `ef9dc9a23f4595ad16b8961dde1053514062f81f51bf2fdb1c5bb9d955fa3b5d`, `questions.json` `b74eb79d87b76347f8396e466417f83aaffc9e58b501a554d869f06d4a39eaf1`.

**Smoke first, plumbing only.** One on run over four questions outside the 53: C02 ROFR, C03 change of control and C05 assignment (scope-disputed), and C14 ROFR (a "none" question, where the check must not fire). It checks:
- every question is recorded;
- the checklist reaches the model;
- the record carries `required_terms`.

The smoke record is kept outside the repo and is not part of any result. It is not a price check: the rubric round's smoke on scope-disputed questions cost 4.5 times the control per question, while its draws cost 2.7 times.

**Commands.** These run outside the sandbox, from the worktree, one at a time, stopping at the first error. `<data>` is a fresh folder holding the corpus above in `real-rules/`. The task cap is `CLARITY_REALISM_CAP_USD=10`.

```
npm run db:migrate
npx tsx scripts/realism/real-rules-eval.ts --cite --structured --required-terms --only REAL-C02-rofr,REAL-C03-change_of_control,REAL-C05-assignment,REAL-C14-rofr --results-name rubric/required-terms-smoke.json --max-usd 0.3
npx tsx scripts/realism/real-rules-eval.ts --cite --structured --required-terms --settled-positives --results-name rubric/required-terms-on-d1.json --max-usd 2.5
npx tsx scripts/realism/real-rules-eval.ts --cite --structured --settled-positives --results-name rubric/required-terms-off-d3.json --max-usd 2.0
npx tsx scripts/realism/real-rules-eval.ts --cite --structured --required-terms --settled-positives --results-name rubric/required-terms-on-d2.json --max-usd 2.5
npx tsx scripts/realism/real-rules-eval.ts --cite --structured --required-terms --settled-positives --results-name rubric/required-terms-on-d3.json --max-usd 2.5
npx tsx scripts/realism/required-terms-report.ts --judge --judge-max-usd 0.2
```

Each command is run with `CLARITY_REALISM_DIR=<data>`, `CLARITY_ENV_FILE=<anthropic env>` and `CLARITY_REALISM_CAP_USD=10`.

## 4. Grading (frozen; nothing here changes)

- **Grader.** `scripts/realism/required-terms-report.ts` grades every draw with the terms rubric round's `gradeDraw` (`rubric-rescore.ts`), unchanged.
  - Rubric: `eval/realism/real-rules-rubric-v1.json`, version `rubric-v1.3`, sha256 `53c4db1d…76aa`.
  - Grader: `rubric-lib.ts`, sha256 `f4bf91b2…04b2`.
  - Settled key: sha256 `35f5d78b…fc43`.
- **The judge.** Haiku, the round's frozen prompt, asked only where code cannot decide.
  - It reads the rubric round's cached verdicts but never writes that cache. This round's verdicts go in `eval/realism/rubric/required-terms-judge-cache.json`.
  - The two saved off draws' one undecided term each (C08 assignment's RevMed exception) is asked too, so both arms are graded the same way.
  - A builder agent reads every verdict of this round and reports agreement.
- **Reproduced before any call.** Graded offline, the saved draws give what `realism.md` reports: fields complete 31 and 36, terms stated 151 and 154, one undecided each.

## 5. Measures

**Primary: terms complete from the fields.** A question is complete in a draw when its answer fields state every graded term. Paired by question: d = (on draws complete) − (off draws complete), from −3 to 3, over the 53 questions. The test is the exact two-sided sign-flip test on d (`signFlipExact`, as in the router round).

**Secondary, per draw and per arm:**
- strict and clause-level on the settled key (of 53), paired the same way;
- terms stated, of 177;
- partly right: a strict pass whose terms are incomplete;
- terms complete from the prose summary;
- the two watched cases: C06 ROFR's 60 days and E03 ROFR's Vested Shares limit;
- unfaithful citations and unfaithful fields recorded;
- cost per question, the on-to-off cost ratio, and p50 / p95 seconds per question;
- verifier retries and none checks;
- the check's own counts:
  - answers it sent back;
  - ids missing at first;
  - answers still missing an id after its retry;
  - ids listed as not stated;
- the fresh off draw beside the two saved ones.

## 6. Decision rule

- **Primary.** Passes when the sum of d > 0 and p < 0.05.
- **G1, citations must not drop.**
  - Neither strict nor clause-level falls: no sum of d < 0 with p < 0.05.
  - Every on draw keeps strict at or above 51 of 53. That is the lowest of the 14 saved draws, and the rubric round's floor.
- **G2, cost.** The on arm's mean cost per question is at most twice the off arm's, and its p95 is under 30 s.

**Outcomes:**
- **Works on the seen set:** primary and G1 pass. A held-out run would come before turning the check on anywhere; it is not part of this round.
- **No clear gain:** G1 passes, and the primary does not.
- **Worse:** terms complete falls with p < 0.05, or G1 fails.
- **G2** is reported beside the outcome. If it fails, the outcome carries "at more than twice the cost".

**Whatever the outcome, the check stays off by default in this change.** A null or negative result is reported as such, with the code and the records.

**Power.** This was simulated from the two saved off draws, taking each question's complete rate as the truth, 1,000 runs:

| Mean gain (questions a draw) | Chance the primary passes |
|---|---|
| 3 | 0.38 |
| 5 | 0.73 |
| 7 | 0.94 |

A gain of 3 questions a draw would likely be read as no clear gain.

## 7. Checks at no cost (run before this page was committed)

- **The check off: request bytes unchanged.** Main (`ef72ad3`) and this branch each ran the runner against the same scripted fake API, on the default path and on the structured path. They sent identical request bytes. The structured results file was identical apart from the run id, the commit and the times.
- **The agent's synthetic plan checks.** The three recorded b-v4 visible-test runs replay on this branch with 0 differences (`scripts/replay-first-requests.ts`): 30 deals and 335 pre-model tool calls each. This covers the configuration hash, every plan, and every plan-step search with its result bytes. The deal loop does not read the check, so turning it on cannot change them.
- `npm run check` passes.
- New tests in `test/required-terms.test.ts`:
  - the checklist, the coverage rule and the retry message;
  - the runner end to end against a scripted fake API, with the check on (one retry naming the missing term, coverage recorded) and off (no checklist, no new answer fields).

## 8. Spend

- **Cap: US$10 for every model call of this round,** the smoke and the judge included. The task cap (`CLARITY_REALISM_CAP_USD=10`, over a fresh realism ledger) refuses any step whose cap would pass it.
- **Per-step caps:** smoke $0.3, each on draw $2.5, the off draw $2.0, the judge $0.2. That sums to $10.0, so the cap holds even if every step spends its whole cap. Each run also reserves its cap in the shared local spend ledger and settles at its real cost.
- **Expected about US$7.8:**
  - the off draw about $1.55 (the saved draws cost $1.61 and $1.47);
  - each on draw about $2.0: the off cost plus the checklist, plus one more call where the check sends an answer back;
  - the smoke about $0.15;
  - the judge under $0.05.

  Six fresh draws would have cost about $11.
- **A stopped draw.** If a draw stops at its cap, it is reported on the questions it answered. The rest count as no record: failed, with no terms. It is not resumed with new money.

## 9. Records

- Results: `eval/realism/rubric/required-terms-on-d1.json` to `-d3.json` and `required-terms-off-d3.json`.
- Report: `eval/realism/rubric/required-terms-summary.json`.
- Judge cache: `eval/realism/rubric/required-terms-judge-cache.json`.
- Write-up: `docs/evaluation/required-terms.md`.
- `rubric-rescore.ts` reads only `structured-*.json`, so `eval/realism/rubric-rescore.json` and every published number stay as they are.
- Any departure from this page is listed in the report, with its reason.

## 10. Amendment, 2026-12-14: the shared ledger path

Committed before any model call. It changes only how each run reaches the shared spend ledger. The arms, questions, draws, order, grading, measures, decision rule, per-step caps and the US$10 cap are unchanged.

- **The runs go through node:sqlite, not wrangler's local proxy.** The sandbox the builder agent runs in refuses the local port the proxy listens on. So `reserveShared` (`scripts/lib/spend-ledger.ts`) gains an opt-in path, `CLARITY_SHARED_LEDGER=local-file`. It opens the same local D1 file with node:sqlite and calls the same `reserveSpend` and `settleSpend`, under the same cap: the local Worker's `MONTHLY_SPEND_CAP_USD` ($25), which `--monthly-cap-usd` can only lower. This is the ownership ablation's path. Without the variable, nothing changes.
- **The file is chosen by the DB binding.** `localD1File` computes the file's name from the top-level `DB` binding's `database_id`, the way the installed wrangler and miniflare name it. It does not count files.
  - It refuses if that file does not exist.
  - It refuses if another top-level D1 binding (`SANDBOX_DB`) has the same id, since the two would then share one file.
  - It refuses if the binding has a `preview_database_id`.
  - `test/shared-ledger-file.test.ts` covers three cases: only the DB file present, only the SANDBOX_DB file present (refused, nothing written to it), and both present (written to the DB file only). It also pins the naming to the installed wrangler and miniflare.
  - This answers a review finding on the ownership ablation: its count-based locator could pick SANDBOX_DB's file.
- **This worktree had no local D1 file.** The builder agent created the DB binding's file (`.wrangler/state/v3/d1/miniflare-D1DatabaseObject/9ba2b04b….sqlite`) with node:sqlite. It applied the repo's 11 migrations in order and recorded each in `d1_migrations`, with wrangler's table definition and file names, as `wrangler d1 migrations apply --local` does. Its spend ledger started empty.
  - So the monthly cap here counts only this round's spend. Spend recorded in other checkouts' local files is not visible to it.
  - The round's own $10 cap is the binding limit either way.
- **Commands.** `npm run db:migrate` is replaced by the file creation above. Each paid command also runs with `CLARITY_SHARED_LEDGER=local-file`. The runs are made by the builder agent from the worktree, one at a time, in the registered order.
