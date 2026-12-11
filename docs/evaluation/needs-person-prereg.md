# "Needs a person" round: pre-registration

Written and committed on 2026-12-11 (UTC), before any run of the arm below. Base: main `9c36743` (the settled answer key, `realism.md`, "The settled answer key"). The deployed agent (B), its prompt, its recorded runs, the committed answer key and the settled key are all unchanged. The arm is experiment code in `scripts/realism/`, and its records go in `eval/realism/needs-person/`.

## 1. Why this round

The deployed Deal Monitor agent (B) closes every check in one of three ways: `finding_recorded`, `no_issue` or `needs_human`. Its rule (`src/prototypes/proto-b/prompt.ts`) is: "Use needs_human instead of guessing when the evidence conflicts, a rule is unclear, or a claim that would close a risk comes from an untrusted sender."

The realism citation test gives the model only two answers: found, with citations, or "no such clause". When the scope of a question is disputed, the model has to guess, and the guess is graded against one reading. The settled key (`eval/realism/real-rules-settled-key-v1.json`) reports five such questions apart: C01 ROFR, C02 ROFR, C03 change of control, C05 assignment and C08 ROFR. In every recorded draw, B answered "none" on C01, C03 and C05 and cited on C02 and C08 (`realism.md`, "Results: the committed key and the settled key side by side").

This round adds the third answer to the citation test, as B has it, and measures two things: how often the model takes it on the disputed questions, and how often it takes it on the questions that have a settled answer.

## 2. The arm

**NP.** The miss analysis's C0 harness (`scripts/realism/miss-analysis-cite.ts`), unchanged except for two additions. That harness uses B's model (`claude-sonnet-5-5`, effort medium, `max_tokens` 8,000), BM25 top 3 in the first message, the search tool, the none check, the verifier with one retry, the `rr-v2` rules and the miss analysis's harness fixes.

1. **A third tool, `needs_person`**, offered beside `answer`. It takes `reason` (a string: "one or two sentences: what is ambiguous and what a person must decide") and `considered` (an array of section ids: "the section ids you considered, as shown (e.g. 12.3, 8/p2)"). Its description: "Hand the question to a person instead of answering it: say what is ambiguous and what a person must decide, and list the sections you considered. Call it once, instead of answer."
2. **One added rule line**, `NP_RULE`, placed after `rr-v2`'s "no such clause" rule. It restates B's rule for a single question:
   > Use needs_person instead of guessing when the evidence conflicts or the question's scope is unclear (whether a clause answers it depends on how the question is read): give a short reason, saying what is ambiguous and what a person must decide, and the sections you considered. Call answer or needs_person once, not both.

   In NP only, the harness's two reminders say "call answer (or needs_person) now" where C0's say "call answer now".

**Code checks on a `needs_person` call.** These are the same kind of checks the verifier makes on an answer.
- The reason must be non-empty, and `considered` must be a non-empty list of strings.
- Every considered section must exist in the issuer's policy.
- A failed check is rejected once, sharing the answer's one retry. A shape failure after the retry is not recorded, as for an answer. Unknown sections after the retry are recorded as `considered_unknown`.
- A `needs_person` call does not trigger the none check. One terminal call (`answer` or `needs_person`) is accepted per model response.

**The option.** The arm runs only with `--arms NP`, and writes to `eval/realism/needs-person/` (`--out needs-person`). Without `--arms NP`, the harness, its prompts and its record format are unchanged: C0, D1 and X2 keep their system prompts byte for byte, and the start-up check against `real-rules-eval.ts` still runs.

**Data.** The realism corpus (`policies.json` sha256 `ef9dc9a23f4595ad16b8961dde1053514062f81f51bf2fdb1c5bb9d955fa3b5d`, `questions.json` `b74eb79d87b76347f8396e466417f83aaffc9e58b501a554d869f06d4a39eaf1`), the same files the miss analysis used, kept outside the repo. All 63 questions. The frozen holdouts are never run.

## 3. Grading (settled key, `scripts/realism/needs-person-lib.ts`)

- **The 5 scope-disputed questions:** `needs_person` is correct. Any other answer (found and cited, or "none") fails.
- **The 53 graded positives and 5 "none" questions:**
  - `needs_person` is an **escalation**. It never passes, under strict or clause-level counting, and it is counted apart.
  - **Escalation rate** = escalations ÷ 58 per draw. It is reported beside the strict and clause-level scores.
  - Every other answer is graded exactly as the settled-key re-score grades it: `grade` and `passes` in `settled-key-lib.ts`, through `scoreOutcome`.
- **All 63:** graded strict passes plus disputed `needs_person` answers. Escalating every question scores 5 of 63, with an escalation rate of 100%. A unit test checks this on the settled key.
- **The comparison:** the miss analysis's three recorded C0 draws (`eval/realism/miss-analysis/cite-main.json`), graded the same way.
  - They use the same harness, rules, model and corpus, recorded on 2026-12-11, without the third answer. C0 cannot escalate, so its disputed score is 0 by construction.
  - Under this grading, C0 scores 52, 53 and 53 of 53 strict, 5 of 5 "none", 53 of 53 at clause level, and 57, 58 and 58 of 63 overall.
  - This is a historical comparison, not a paired one (section 6).
- Unit tests: `test/needs-person.test.ts`.

## 4. Runs (in this order)

1. **Smoke:** NP, 1 draw, two tune questions with settled answers: C04 ROFR (positive) and C14 ROFR ("none"). It checks the plumbing only. Its records are committed as `cite-smoke.json` and excluded from every measure. `NP_RULE` and the tool text are frozen by this file and are not revised on any result. Only a harness bug may be fixed, and any fix is reported.
2. **Main:** NP × **5 draws** × all 63 questions (`--arms NP --draws 5 --tag main --out needs-person`). Questions are grouped by agreement, and draws are interleaved within a question.
   - Five is the harness's maximum.
   - Over 5 draws × 58 graded questions, the per-draw escalation rate can be seen to vary, and each question's handoff frequency shows whether escalations are stable or random.
3. **Measures:** `npx tsx scripts/realism/needs-person-report.ts --tag main` (no model calls), which writes `eval/realism/needs-person/summary-main.json`.

Commands (data outside the repo):

    CLARITY_REALISM_DIR=<data>/realism CLARITY_ENV_FILE=<anthropic env> ROUND_CAP_USD=9.5 \
      npx tsx scripts/realism/miss-analysis-cite.ts --arms NP --draws 1 --only REAL-C04-rofr,REAL-C14-rofr --tag smoke --out needs-person
    CLARITY_REALISM_DIR=<data>/realism CLARITY_ENV_FILE=<anthropic env> ROUND_CAP_USD=9.5 \
      npx tsx scripts/realism/miss-analysis-cite.ts --arms NP --draws 5 --tag main --out needs-person
    npx tsx scripts/realism/needs-person-report.ts --tag main

## 5. Measures and what each outcome would mean

Pooled over the 5 draws:
- **D**, disputed `needs_person`, of 25;
- **E**, escalations on graded questions, of 290;
- **S**, settled strict positives, of 265, with "none" of 25 and clause-level positives of 265.

The per-draw escalation rate and its range are also reported, together with:
- every handoff, with its reason and considered sections;
- each question's handoff count over the 5 draws;
- cost per question.

The reference is C0's 3 recorded draws: 158 of 159 positives (52.7 a draw), 15 of 15 "none", D = 0, E = 0.

| Outcome | Rule (all must hold) | What it would mean |
|---|---|---|
| **Works as intended** | D ≥ 15 of 25; E ≤ 15 of 290 (about 5%, at most 3 a draw on average); S ≥ 260 of 265 (52 a draw on average); "none" ≥ 24 of 25 | The citation test can carry B's third answer. The model hands off most disputed questions and costs little on settled ones. Later citation rounds should report NP's three-way score beside the two-way one. |
| **Over-escalates** | E > 29 of 290 (10%), or S < 255 of 265 (under 51 a draw) | As worded, the rule makes the model hand off questions with a settled answer, and the third answer costs answers. B's deal prompt has the same rule, so this would be worth checking against B's real handoff rate in the review queue (`docs/evaluation/review-loop.md`). This round does not change B. |
| **Not used** | D ≤ 5 of 25 and E ≤ 5 of 290 | The model reads even the disputed questions with confidence. Adding the answer does not change the scores, and the disputed questions stay reported apart. A forced guess is not why those questions were missed. |
| **Mixed** | anything else | Reported as mixed, per question. |

**Predictions (made before any run).**
- Handoffs are likeliest on C02 and C08 ROFR. There the answer turns on whether a joint-venture proposal or a new licence is a "sale or transfer", and B has cited every time so far.
- They are less likely on C01 ROFR and C05 assignment. There both readers find no answer as worded, and B has said "none" every time.
- On graded questions, any escalations are expected on C13 ROFR (two periods, which one reader called ambiguous) and on the change-of-control questions whose labels moved under the settled key (C05, C07, C11).

**A known edge of the grading.** On C01 ROFR and C05 assignment, both readers' answer is "none" as worded; they are disputed only against the committed CUAD label. Under this grading a "none" there fails. The results page will also report, descriptively, how many disputed answers were either `needs_person` or the answer both readers give.

## 6. Limits stated in advance

- **Historical control.** C0's draws were recorded on 2026-12-11 with the same model id and harness. They are not interleaved with NP. A 1-question difference in S per draw is inside C0's own draw-to-draw range (52 to 53).
- **Five disputed questions,** on five different agreements. D moves in steps of 1 of 25. These are counts, not estimates with tight intervals.
- **The author chose the disputed set** after the earlier rounds had published B's misses (`realism.md`, "Limits of the settled key"). The model never sees which questions are disputed. But the rule names "the question's scope is unclear" as a reason, because B's rule names "a rule is unclear", and that is the dispute behind all five.
- **Citations only.** As in the settled-key re-score, this grades which sections an answer cites and whether it hands off. It does not grade what the answer or the reason says. The reasons are listed for reading, not scored.

## 7. Spend and guard

- **Cap:** $10 for this task's model calls.
  - Each call is checked by the retrieval round's guard (`guard` in `scripts/realism/retrieval-round-lib.ts`) with `ROUND_CAP_USD=9.5`, against a fresh ledger outside the repo.
  - The run also reserves its headroom in the shared spend ledger and settles it at the end (`reserveRound`).
  - Calls run one at a time.
- **Expected cost:** about **$5.5**.
  - C0 cost $0.0161 a question in the miss analysis (189 runs, $3.05). NP's rule and tool add about 1,000 characters (about 300 tokens) to every call, most of it in the cached prefix, so a question should cost at most about 8% more.
  - So 315 question-runs come to $5.1 to $5.5, plus about $0.04 for the smoke run.
- **Stopping rule:** if the guard stops the main run, the analysis uses only complete draws (all 63 questions), and says so.
