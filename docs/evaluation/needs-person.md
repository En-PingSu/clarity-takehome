# "Needs a person" round: results

Pre-registration: `needs-person-prereg.md` (committed before any run). Records:
- `eval/realism/needs-person/cite-main.json`: 5 draws × 63 questions, the NP arm;
- `cite-smoke.json`: 2 questions, excluded from every measure;
- `summary-main.json`: the measures, from `npx tsx scripts/realism/needs-person-report.ts --tag main`.

Both run records give `git_sha` 17d91bf: the pre-registration commit as made before the branch was rebased onto main, with the same content as the branch's pre-registration commit. The `-dirty` suffix on `cite-main.json` comes from the smoke run's records, which were uncommitted in the worktree during the main run (`gitSha` counts untracked files).

The deployed agent (B), its prompt and its recorded runs are unchanged, and so are the committed answer key and the settled key.

## 1. What was run

The citation test now offers the deployed agent's third answer, behind `--arms NP` in `scripts/realism/miss-analysis-cite.ts`. The model can call `needs_person`, giving a short reason and the sections it considered, instead of answering. One rule line restates B's needs_human rule for a single question:
> Use needs_person instead of guessing when the evidence conflicts or the question's scope is unclear ...

Everything else is the miss analysis's C0 harness: B's model and effort, BM25 top 3, the none check, the verifier with one retry. The run follows the pre-registration with no deviation: the smoke run, then 5 draws of all 63 questions, with no cap stop and no unanswered question.

Grading is on the settled key (`scripts/realism/needs-person-lib.ts`, tests in `test/needs-person.test.ts`):
- On the 5 scope-disputed questions, `needs_person` is correct and every other answer fails.
- On the 53 graded positives and 5 "none" questions, `needs_person` is an escalation. It never passes, and it is counted as the escalation rate.

The comparison is the miss analysis's three recorded C0 draws, graded the same way. They use the same harness and model, without the third answer.

## 2. Results

**Scores by draw.**
- Strict and clause-level are of the 53 positives. "None" is of 5.
- The escalation rate is of the 58 graded questions.
- Disputed is `needs_person` answers on the 5 scope-disputed questions.
- All 63 = graded strict passes + disputed `needs_person`.

| Draw | Strict | Clause | "None" | Escalated (rate) | Disputed | All 63 |
|---|---|---|---|---|---|---|
| NP d1 | 52 | 52 | 5 | 1 (1.7%): E04 ROFR | 2 | 59 |
| NP d2 | 51 | 51 | 5 | 1 (1.7%): E04 ROFR | 1 | 57 |
| NP d3 | 53 | 53 | 5 | 0 (0%) | 1 | 59 |
| NP d4 | 52 | 52 | 5 | 1 (1.7%): E04 ROFR | 1 | 58 |
| NP d5 | 52 | 52 | 5 | 1 (1.7%): C13 ROFR | 1 | 58 |
| **NP, 5 draws** | **260 / 265** | 260 | 25 / 25 | **4 / 290 (1.4%)**, range 0 to 1.7% a draw | **6 / 25** | 291 / 315 |
| C0, 3 recorded draws | 158 / 159 | 159 | 15 / 15 | 0 (cannot escalate) | 0 / 15 | 173 / 189 |

Per draw, NP averages 52.0 strict, against C0's 52.7, with an escalation rate of 1.4% and 58.2 of 63, against C0's 57.7.

**Where the handoffs went** (10 in 315 question-runs, all on four questions):

| Question | Settled grade | Handoffs | The model's reason (paraphrased; each one names its sections) |
|---|---|---|---|
| C08 ROFR | scope-disputed | **5 of 5** | 3.5(b) is a first-negotiation right on a product licence, not a sale or transfer; its periods are redacted; a person must decide whether it counts |
| C02 ROFR | scope-disputed | 1 of 5 | Article 6 is a first-offer right on a joint-venture proposal, not clearly over a sale or transfer. In the other 4 draws the model cited Article 6 and 6.2, saying in its answer that the right is "not on share transfers" |
| E04 ROFR | positive | 3 of 5 (escalations) | the only first-offer right (4.1) is on the Company's issuance of new securities, not a holder's transfer; a person must decide whether an issuance counts as a "sale or transfer". In the other 2 draws it cited 4.1, and passed |
| C13 ROFR | positive | 1 of 5 (escalation) | 12.03 says 15 days, then refers to "the thirty day period"; a person must decide which governs |

**The other disputed questions.** On C01 ROFR, C03 change of control and C05 assignment, the model answered "none" in all 5 draws, as C0 did in all its draws. It never handed them off.

**The one strict miss that is not an escalation** is C10 assignment, in draw 2. The model cited 14.7/p2 and 14.5/p2, both accepted, but not the required 14.3. C0 missed it in one of its three draws too, by citing 14.3/p2.

**Cost and time.** NP cost $0.0184 a question, against C0's $0.0161, or 14% more. The pre-registration expected at most about 8%. The median time per question was 2.7 s, with a 95th percentile of 6.1 s (C0: 2.5 s and 5.2 s). The round spent $5.83: $0.04 on the smoke run and $5.80 on the main run, against an expected $5.5 and a $10 cap.

## 3. The pre-registered reading: mixed

| Outcome | Rule | Result |
|---|---|---|
| Works as intended | D ≥ 15/25, E ≤ 15/290, S ≥ 260/265, "none" ≥ 24/25 | not met: D = 6 (E = 4, S = 260 and "none" = 25 meet their bars) |
| Over-escalates | E > 29/290 or S < 255/265 | not met |
| Not used | D ≤ 5/25 and E ≤ 5/290 | not met: D = 6, one above the bar |
| **Mixed** | anything else | **this round** |

## 4. What it means

- **The third answer costs little on settled questions.**
  - Escalations were 4 of 290 graded question-runs (1.4%), at most 1 a draw.
  - "None" stayed at 25 of 25.
  - Strict fell by 0.7 a draw against the recorded C0 draws, which is within C0's own spread of 52 to 53. Three of the four escalations fall on one question.
  - "Flag everything" did not happen, and it could not have won: it would score 5 of 63 (unit-tested on the settled key).
- **The model hands off on two kinds of question: a "sale or transfer" scope question (9 of the 10 handoffs) and a conflict in the text (C13, 1).**
  - Every handoff reason names the scope question the readers disputed, or the exact inconsistency a reader flagged:
    - C08's licence versus transfer;
    - C02's joint-venture proposal;
    - E04's issuance versus transfer;
    - C13's 15 versus 30 days, which is why the second reader called C13 ambiguous.
  - Every handoff is on a question whose scope or text a reader, or the key itself, treats as open (for E04, see the next point).
  - The model never handed off C01 ROFR, C03 change of control or C05 assignment. On C01 and C05 its "none" is the answer both readers give as worded: they are disputed only against the committed CUAD label.
  - Counting either `needs_person` or the answer both readers give as correct on the disputed questions (descriptive, not pre-registered), NP scores 16 of 25 (C08 5, C02 1, C01 5, C05 5) and C0 6 of 15 (C01 3, C05 3).
  - On C03, where the readers disagree, the model's "none" matches the audit's reading and not the second reader's (a merger's effect on registration, 12.6/p11), nor the committed label. It is not wrong under every reading: it is one side of the dispute, which is why C03 is reported apart. Counting it too would give NP 21 of 25 and C0 9 of 15.
- **E04 is a finding about the settled key, not about the model.**
  - Both readers settled E04 ROFR as a positive on 4.1, a first-offer right on new issuances.
  - The key reports C02 apart for the same reason the model gives on E04: whether an issuance or a proposal is a "sale or transfer". `realism.md` says C02 and C08 "turn in the same way on whether an issuance, a joint-venture proposal or a licence is a 'sale or transfer'".
  - The key is internally uneven on this point. The model's handoffs on E04 (3 of 5) and C02 (1 of 5) are consistent with each other, and the key's grades of those two questions are not.
  - The settled key is unchanged here. Whether E04 belongs with the disputed questions, or C02 with the graded ones, is the author's call.
- **Handoffs on a disputed question are not stable.**
  - C08 is handed off every time.
  - C02 only once in 5, and in its other 4 draws the model's own summary says the right is "not on share transfers" while it cites it as found.
  - So the two-way test was forcing a guess on C02: the model saw the problem and answered anyway.
  - With five disputed questions on five agreements, D moves in steps of one. The 6 of 25 is a count, not a rate with a tight interval.
- **For B.** B's deal prompt already has this rule, so the round does not change B. Its result bears on B's review queue, though. On a single-question test, the rule sent about 1 in 70 settled questions to a person. Each handoff came with a reason that names its sections and the point a person must decide. The review-loop records (`review-loop.md`) are the place to check whether B's own handoff rate on deals matches.
- **Limits.**
  - The control is historical: the same harness and model, recorded on the same day, not interleaved.
  - The disputed set was chosen by the author after B's misses were published.
  - The grading covers citations and handoffs only, not what an answer or a reason says. The reasons above were read by the author, not scored.
  - The 63 questions are the set every change since the realism tests was tuned on.

## 5. Reproduce

    CLARITY_REALISM_DIR=<data>/realism CLARITY_ENV_FILE=<anthropic env> ROUND_CAP_USD=9.5 \
      npx tsx scripts/realism/miss-analysis-cite.ts --arms NP --draws 5 --tag main --out needs-person
    npx tsx scripts/realism/needs-person-report.ts --tag main

The run reserves its headroom in the shared spend ledger, which needs `npm run db:migrate` first. The report makes no model calls and re-grades the saved records.
