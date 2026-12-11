# Miss analysis round: pre-registration

Written and committed before any result of the experiments below exists. Base: main `9613d22` plus the retrieval round's seven commits (`docs/evaluation/retrieval-round-prereg.md`) and the miss probe commit (`scripts/realism/miss-probe.ts`, no model calls).

## 1. Why this round

In the retrieval round, B's control (C0: BM25 top 3, none check, verifier retry, rules `rr-v2`) found and cited 52 of the 58 positive real-agreement questions. The miss analysis (no model calls) read every recorded draw of the citation step: stages s0 to s3 and the round's C0, A1, A2 and P2, eight draws in all. It found two groups.

- **Five stable misses**, missed by every arm in all eight draws: `REAL-C01-rofr`, `REAL-C03-change_of_control`, `REAL-C05-assignment`, `REAL-C07-change_of_control`, `REAL-C11-change_of_control`. Four are label or question-scope disagreements where B's answer is defensible: the agreement has no clause of the asked kind, or B cites the agreement's own explicit clause and the label names other sentences. One (C03) is a retrieval and segmentation failure on a disputed label. Whole-policy reading (A1) missed all five too.
- **A flaky band of seven**, each passing in some draws only: `REAL-C05-change_of_control`, `REAL-C06-change_of_control`, `REAL-C06-rofr`, `REAL-C08-change_of_control`, `REAL-C10-assignment`, `REAL-C12-change_of_control`, `REAL-E03-rofr`. The sixth miss of each draw comes from this band. The usual mechanism is the strict rule: B cites the label and also two other sections, often other parts of the same clause, so its on-label citation is outnumbered.

So no system change should be expected to fix the stable five without fitting the labels. The system-side lever is the flaky band. This round tests the smallest change aimed at it (D1), and, at no model cost, the smallest change aimed at the segmentation fault behind C03 (X2).

## 2. Hypotheses

- **H-D1.** A one-rule change to the citation step, "cite as few sections as the answer needs, each once, and not other parts of the same clause just for context", raises the strict found-and-cited rate on the flaky band, without lowering citation precision, the "none" answers or the completeness of exercise periods. It changes nothing on the stable five.
- **H-X2.** Indexing each section under its heading plus the agreement's own clause headings printed inside it ("contextual headings") does not change hit@3 for the fixed query on the test half, and leaves the synthetic deciding sections unchanged. The prediction is a null: the change-of-control labels B misses do not use change-of-control words, so a better heading does not reach them from the fixed query.
- **H0.** Neither change moves the stable five.

## 3. Arms, data and split

- **Corpus and questions:** the realism corpus, outside the repo. `policies.json` sha256 `ef9dc9a23f4595ad16b8961dde1053514062f81f51bf2fdb1c5bb9d955fa3b5d`, `questions.json` `b74eb79d87b76347f8396e466417f83aaffc9e58b501a554d869f06d4a39eaf1`. 63 questions, 58 positive.
- **Split:** the committed `eval/realism/real-rules-split.json`. Tune: 32 questions (30 positive). Test: 31 (28 positive). The test half judges. The frozen holdouts are never run.
- **C0, the control:** the retrieval round's C0 harness and rules `rr-v2`, byte for byte (checked at start-up against `scripts/realism/real-rules-eval.ts`).
- **D1:** C0 with one rule line replaced. rr-v2's line "Cite only a section that itself says what you claim. Do not cite definitions, headings or unrelated sections to fill space." becomes `D1_RULE` in `scripts/realism/miss-analysis-cite.ts`:
  > Cite only a section that itself says what you claim, and cite as few sections as the answer needs: the one that most directly answers the question, plus another only for a separate point of your answer that the first does not state. Cite each section once. Do not cite another part of the same clause (an id ending /p2, /p3), a definition, a heading or an unrelated section just for context.

  Same size as C0: the same first message (BM25 top 3), the same tools, a system prompt 268 characters longer.
- **X2, retrieval only:** the same sections, ids and text, indexed under contextual headings (`scripts/realism/miss-analysis-lib.ts`). The model would still read each section's real heading. Label-blind: it reads only the policy text. It changes no synthetic heading (checked: 0 of 252), so the synthetic deciding sections are unchanged by construction; the script measures them anyway.

**How the arms were built.** D1's rule was drafted from the tune half's citation patterns (C05 and C06 change of control: other parts of clause 8 and of clause 16 cited beside the label; C11: one section cited three times). X2 was drafted from C03 (tune). The miss analysis had read every recorded draw, test half included, to classify the misses; no D1 or X2 result on the test half exists before this file is committed.

## 4. Measures

### 4.1 Primary (D1 against C0)
- Strict found-and-cited (the round's rule: a faithful citation of a labelled section, not outnumbered by the answer's other citations) on the **test half's 28 positives**, summed over **3 draws** per arm.
- Test: the exact two-sided sign test on per-question pass counts (questions where D1 passed in more draws than C0, against the reverse). With one draw this is exact McNemar. Also reported: exact McNemar per draw.

### 4.2 Secondary
- The same on all 58 and on tune (tune is descriptive only: D1 was built there).
- Pass rates on the stable five and the flaky seven, per arm.
- Correct "none" (of 5 × 3), false citations, off-label citations per positive, citation precision (on-label / faithful).
- **Period completeness**, on ROFR and co-sale positives whose labelled text states a period: the answer states at least one period, and every period it states is in the labelled or cited sections (`periodOk` in `scripts/realism/miss-analysis-report.ts`). This guards against citing fewer sections at the cost of a missing deadline, the fact a T4 finding turns on.
- Cost per question, p50 and p95 latency, searches, retries, none checks.

### 4.3 Sensitivities (descriptive)
- The clause-level strict rule: parts of one clause (8, 8/p2, 8/p3) count once, and a sub-section counts with its labelled parent (15.5.1 under 15.5).
- The loose rule (any faithful on-label citation).

### 4.4 X2 (retrieval only, $0)
- hit@1/3/5 for the fixed query and for the none check's broader query, by half; exact McNemar on fixed-query hit@3 against BM25.
- Synthetic dev and visible-test deciding sections delivered by the plan-step search, with every individual loss and gain.

## 5. Decision rules

**D1** is called "promising" (carry to a larger held-out set and a synthetic B run before any change to B) only if all hold; otherwise "drop":
1. test strict total ≥ C0's;
2. all-58 strict total ≥ C0's;
3. false citations ≤ C0's and correct "none" ≥ C0's;
4. off-label citations per positive ≤ C0's;
5. period completeness ≥ C0's minus 1;
6. cost per question ≤ 1.2 × C0's and p95 < 30 s.

Significance is not required, because it cannot be reached (section 6). No result here changes B: B's deal prompt is a different prompt, and a change to it needs a synthetic B run.

**X2** passes its gate only if fixed-query hit@3 on tune is above BM25's, on test is at least BM25's, and no synthetic deciding section is lost. A citation run for X2 is not part of this round; a passed gate would make it a candidate for the next one.

## 6. Power, stated plainly

- On the test half, C0-style draws have missed 1 to 3 questions each (C07 change of control in every draw; C08 and C12 change of control and C10 assignment in some). Over 3 draws, at most about 4 test questions can come out in D1's favour, so the sign test's smallest possible p is 0.125. **No result on this set can be significant.**
- On all 58, the five stable misses cap any arm at 53 per draw on the committed labels. A 6-question gap (52 to 58) cannot be closed by a system change on these labels, and could not show significance even if it were: 6 wins and 0 losses gives exact p = 0.03 before any correction, and the stable five make that unreachable.
- Several questions share an agreement, so question-level tests assume more independence than the data has.

## 7. Procedure (in this order)

1. **X2 retrieval only** (`scripts/realism/miss-analysis-retrieval.ts` → `eval/realism/miss-analysis/x2-retrieval.json`), no model calls.
2. **D1 development pass:** D1 only, the tune half only, one draw (`--half tune --tag dev`). It checks the plumbing and that the rule does not break answers (for example "none" on positives, or malformed answers). At most one revision of `D1_RULE` is allowed, after which the rule is frozen in a commit before step 3. The development records are excluded from every measure.
3. **Main run:** C0 and D1 × 3 draws × all 63 questions (`--arms C0,D1 --draws 3 --tag main`). Questions grouped by agreement; within a question, draws and arms interleaved in a rotating order.
4. **Measures** (`scripts/realism/miss-analysis-report.ts --tag main`), no model calls.

**Harness fixes**, applied to both arms (from the retrieval round's independent review): one answer per model response (a second answer call in the same response is refused and the model must answer again in a new turn), the answer's shape is validated and a malformed answer is rejected like a verifier failure, and accepted citations keep their quotes in the record.

## 8. Spend and guard

- Cap: **$10** for the round's model calls, enforced per call by the retrieval round's guard (`guard` in `scripts/realism/retrieval-round-lib.ts`: ledger spend so far plus the call's worst case, input at 2.4 characters per token plus 10%, cache writes at 1.25 times, output at `max_tokens`) with `ROUND_CAP_USD=9.5`, against a fresh ledger outside the repo.
- Calls run one at a time, so no two calls check the same balance (review finding 6).
- Expected: about $0.5 for the development pass and about $6 for the main run (C0 cost $0.0158 a question in the retrieval round).
- **Stopping rule:** if the guard stops the main run, the analysis uses only questions with all 3 draws of both arms, and says so.

## 9. What 58/58 would and would not show

- It would show that a system matches these 58 labels, 52 of them from CUAD lawyers whose scope is broader than Clarity's question and 18 from one builder.
- On the committed labels it is out of reach without fitting the labels: five questions have been missed in eight of eight draws by every arm, including the whole agreement in context.
- After label adjudication it would still be one set of 58 questions that every design decision since the realism task has been tuned against. It would not show how B does on agreements it has not seen. That needs a larger held-out set fixed before any run: unused CUAD contracts (lawyer labels), ACORD's change-of-control queries (retrieval only), and EDGAR exhibits labelled blind by a second labeller.

## Corrections after the run

Added after the round and its independent review. The registered text above is unchanged.
- **Section 9's corpus count is wrong.** The frozen corpus has 40 CUAD and 18 EDGAR positives, plus 5 CUAD negatives, not "52 of them from CUAD lawyers".
- **Section 6 is stricter than the arithmetic.** On the test half, the actual C0 records fail only three questions, so the smallest two-sided sign-test p in D1's favour was 0.25. On all 58, nine questions ever fail C0, so nine favourable discordances would give p = 0.0039, and six would give 0.03125 before adjustment. "No result on this set can be significant" holds for the test half only. The results are in `miss-analysis.md`.
