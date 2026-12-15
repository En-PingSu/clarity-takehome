# Required terms: results

Run on 2026-12-14 (UTC) under `required-terms-prereg.md`, which was committed before any paid model call and amended once, also before any call (its section 10: the shared ledger path). The code was at `3e0ceaf` for every call.

**Outcome: no clear gain.**
- With the required-terms check on, 114 of 159 question-draws state every graded term in their fields, against 100 of 159 with it off: about 4.7 more questions a draw.
- The paired test gives p = 0.099, which does not pass the registered p < 0.05. The pre-registered power for a gain of 5 questions a draw was 0.73, so a gain of this size could be real but is not shown.
- Citations did not drop significantly: 156 against 159 strict, p = 0.5. The lowest on draw sits exactly at the floor of 51 of 53.
- Cost per question rose 1.36 times.

The check stays off by default.

## 1. Results

**Per draw** (53 graded positives on the settled key; terms from the answer's fields, graded on rubric-v1.3):

| Arm | Draw | Strict | Clause | Terms complete | Terms stated (of 177) | Prose complete | Cost | Per question | p50 / p95 s | Verifier retries | Check sent back |
|---|---|---|---|---|---|---|---|---|---|---|---|
| off | saved d1 (`ac13b64`) | 53 | 53 | 31 | 151 | 31 | $1.6066 | $0.0303 | 5.1 / 16.3 | 9 | - |
| off | saved d2 (`ac13b64`) | 53 | 53 | 36 | 154 | 35 | $1.4710 | $0.0278 | 6.3 / 13.2 | 4 | - |
| off | fresh d3 | 53 | 53 | 33 | 152 | 32 | $1.6369 | $0.0309 | 7.6 / 15.9 | 9 | - |
| on | d1 | 51 | 51 | 38 | 158 | 35 | $1.9239 | $0.0363 | 8.5 / 17.9 | 10 | 4 |
| on | d2 | 53 | 53 | 40 | 161 | 39 | $2.2574 | $0.0426 | 10.7 / 19.1 | 10 | 4 |
| on | d3 | 52 | 52 | 36 | 155 | 36 | $2.2140 | $0.0418 | 9.5 / 19.7 | 11 | 1 |

The fresh off draw falls inside the saved draws' range on every grade. It cost a little more ($1.64, against $1.61 and $1.47) and ran slower (p50 7.6 s).

**Paired by question over the three draws per arm** (d = on draws passing − off draws passing; exact two-sided sign-flip test):

| Measure | Off (of 159) | On (of 159) | Sum of d | Questions with d ≠ 0 | p |
|---|---|---|---|---|---|
| Terms complete, fields (primary) | 100 | 114 | +14 | 20 | 0.099 |
| Strict | 159 | 156 | −3 | 2 | 0.5 |
| Clause-level | 159 | 156 | −3 | 2 | 0.5 |
| Terms complete, prose (secondary) | 98 | 110 | +12 | 17 | 0.199 |

**Decision rule:**
- **Primary:** fails. The sum of d is +14, but p = 0.099 does not pass p < 0.05.
- **G1, citations:** holds. Neither drop is significant, and every on draw is at or above 51 strict (51, 53, 52).
- **G2, cost:** holds. The cost ratio is 1.36, and the p95 is 19.2 s.

The outcome is "no clear gain".

**Other measures:**
- **Terms stated:** 457 of 531 off, 474 of 531 on.
- **Partly right** (a strict pass with incomplete terms): 22, 17 and 20 off; 13, 13 and 16 on.
- **Watched cases:**
  - C06 ROFR's 60 days is stated in 2 of 3 off draws and 3 of 3 on draws.
  - E03 ROFR's Vested Shares limit is stated in 0 of 3 off draws and 2 of 3 on draws.
- **Faithfulness:** no unfaithful citation in either arm, and one unfaithful field in each.
- **None checks:** 76 in each arm.

## 2. What the check did

The check is a self-reported checklist with one corrective attempt. Code reads the model's own labels: the ids each terms entry says it covers, and the ids the answer says the text does not state. It checks only that every id is accounted for, never that a label is true. The terms rubric grades what the answers state, separately. All 159 on answers end with every id accounted for by their labels, yet 45 of them are incomplete on the rubric.

- **It rarely sent an answer back:** 9 of 159 answers (4, 4 and 1). After its one retry, no answer left an id unaccounted for. Of those 9, 6 state every graded term on the rubric and 3 do not.
  - Ids missing at first: holder and notice 6 each; scope and trigger 4 each; periods and consequence 3 each; period and share 2 each; consent and exceptions 1 each.
  - The checklist in the first message, the answer tool's two new fields and the retry changed together. No arm runs one without the others, and no rejected first answer was saved to grade, so which part moved the result is open.
- **The answers hold 81 raw exclusion entries** (`not_stated` items): periods 19, exceptions 19, consequence 18, notice 10, scope 5, trigger 5, and 5 others. 79 name a checklist id; two are labels the checklist does not have ("threshold" and "later holder"). Every entry has a note.
  - Each of the 19 answers that listed "periods" as not stated also gives one to three period entries. Their notes are about a later holder's period, or a period to complete the sale after the right lapses. That is the checklist's "for any later holder" wording drawing a note where most agreements have one holder. It is noise, not a skipped exercise period.
  - The other not-stated claims were not checked one by one.

## 3. Where it gained and lost (post hoc)

None of this section was registered. It is a reading of the results, not a test.

**By kind** (question-draws complete in their fields, of 3 draws × the questions of that kind):

| Kind | Questions | Off | On |
|---|---|---|---|
| ROFR | 22 | 32 of 66 | 48 of 66 |
| Assignment | 16 | 40 of 48 | 38 of 48 |
| Change of control | 9 | 11 of 27 | 10 of 27 |
| Co-sale | 6 | 17 of 18 | 18 of 18 |

The whole gain is in ROFR: 9 questions gained, 1 lost, +16. The sign-flip p on the ROFR questions alone is 0.0098, but that subgroup was chosen after seeing the results. It is a lead for a held-out test, not a finding.

**The losses show two patterns:**
- **The citation list leaves out the deciding section.** Three strict passes were lost: C03 ROFR on d1, and C08 change of control on d1 and d3. In all three, the answer's terms fields cite the deciding section (12.3, or 12.2), but the answer's top-level citation list, which the strict grade reads, does not.
  - In both C08 answers, the list cites only the agreement's Change of Control definition (Article I). That is where the checklist's "trigger" item points.
  - The C03 answer is one the check sent back: its first answer covered none of the four ids.
- **Terms move to definition sections, or drop out.**
  - C04 assignment lost 2 draws. On d2 and d3, the Permitted Transfers exception cites the definition in the preamble rather than §8.4, so the rubric does not credit it.
  - C13 assignment lost 2 draws. The franchisor's right to assign freely, which the checklist does not ask for, dropped out, and two of those answers listed "exceptions" as not stated.

So the check (checklist, fields and retry together) gained where the checklist's items match what an answer leaves out (ROFR periods, scope and notice). It can pull an answer toward a definitions section, and it can crowd out a term it does not name.

## 4. Cost

| | Off | On |
|---|---|---|
| Per question | $0.02965 | $0.04022 (1.36 times) |
| p50 / p95 seconds per question | 6.8 / 14.3 | 9.5 / 19.2 |

**Round spend: $8.1729 of the $10 cap (expected about $7.8):**
- smoke $0.1349;
- on d1 $1.9238;
- off d3 $1.6369;
- on d2 $2.2574;
- on d3 $2.2140;
- judge $0.0056 (47 Haiku calls).

No step reached its cap, and no call was recorded as unknown spend.

`eval/realism/rubric/required-terms-spend.json` reconciles the six steps:
- each step's run id, its first and last logged call (UTC), its reservation and settlement in the shared ledger, and its round-ledger total;
- the `DB` binding, its id and its file name;
- the code's sha256 at `3e0ceaf`, and the corpus hashes, which match the registered ones.

The reservations fall in the registered order, each before its step's first logged call and after the previous step's last. The two ledgers differ by $0.00018 over 517 calls, from rounding only: the round ledger rounds each call to the microdollar, and each settlement rounds its run's sum once.

## 5. The judge

Haiku was asked 47 times, only where code could not decide:
- 2 for the saved off draws' C08 assignment RevMed exception, the one undecided term each;
- 11 for off d3, 10 for on d1, 8 for on d2 and 16 for on d3.

The builder agent read all 47 verdicts against the fields shown, and agrees with every verdict as recorded.
- **One borderline case.** C10 change of control, on d3, the "advance written approval" term. The field "Unapproved Transfer is a breach" implies approval but does not state it, and it is recorded as not stated. Flipping it would change no primary count: terms stated on would go from 474 to 475, and complete answers would stay at 114, because the same answer also leaves out the 75% threshold.
- **Three replies were unreadable** (cut off) and count as not stated, as the frozen parser does. They are recorded verdicts, not missing ones; the report counts them apart (with two more from the earlier rubric round's cache that the saved off draws use). The builder agent reads all three fields as not stating the term. One of them, C06 change of control majority stock on d1, had begun to name a field. That field is about Pretzel Time's right to buy, not the majority-stock consent.

Both saved off draws now have no undecided term. They stay at 31 and 36 complete, as `realism.md` reports.

## 6. The check off, and the agent

- **The check off.** With the check off, the runner sends the same request bytes as main `ef72ad3`. This was checked against a scripted fake API on the default and structured paths (pre-registration, section 7), and checked again the same way after the review's changes (section 11).
  - The branch adds new records under `eval/realism/rubric/` and changes no existing record.
  - `rubric-rescore.ts` reads only `structured-*.json`, so `eval/realism/rubric-rescore.json` and every published number stay as they are.
- **The agent.** The three recorded b-v4 visible-test runs replay at `3e0ceaf` with 0 differences (`scripts/replay-first-requests.ts`): 30 deals and 335 pre-model tool calls each. That covers the configuration hash, every plan, and every plan-step search with its result bytes.
  - The deal loop does not read the check. A test runs one deal through the agent against a scripted fake API and finds no checklist, `covers` or `not_stated` in its first model request.
  - So the synthetic plan checks are the same with the check on or off.
  - No scorecard or replay page is touched.
- `npm run check` passes.

## 7. Departures from the pre-registration

1. **The shared ledger path** (amendment, section 10, committed before any call).
   - Each run reserved and settled in the local D1 spend ledger through node:sqlite (`CLARITY_SHARED_LEDGER=local-file`), not through wrangler's local proxy.
   - The file is the `DB` binding's (`9ba2b04b….sqlite`), created in this worktree with the repo's 11 migrations.
   - The ledger holds 6 reservations, each settled; they net $8.172764. The round ledger's lines sum to $8.172944, and per run the two differ by under $0.0001.
   - For the same reason, the builder agent made the runs from its own sandbox, which the pre-registration had placed outside it.
2. **Commit tags.** The fresh draws after the first carry `3e0ceaf-dirty`. The only uncommitted files were the earlier steps' result files; the code was at `3e0ceaf` throughout.
3. **Smoke.** The smoke passed its gate. C02 ROFR was found and cited. C03 change of control and C05 assignment (both scope-disputed) were answered as not found, and C14 ROFR correctly as none. The check sent none of them back.
4. **Tests changed after the run.** Review removed the two tests that read source text.
   - One searched the deal loop's files for the check's module name. A test of the agent's first model request (section 6) replaces it.
   - The other searched the installed wrangler and miniflare for how they name a local D1 file.
   - The agent's independence from the check rests on the replay (0 differences). The D1 file naming rests on the known file-name vectors in `test/router-round.test.ts`.
   - Review also merged the node:sqlite ledger path into `reserveSharedLocal` in `scripts/realism/router-round-lib.ts`. That function now also takes the `--monthly-cap-usd` override. The paid runs used the earlier copy in `scripts/lib/spend-ledger.ts`, which had the same checks and cap.
5. **Code changed after an independent review** (section 11). No record, verdict or count changed: the report, run again on the committed draws, writes the committed summary byte for byte. Records written from now on differ from this round's in three ways:
   - an on answer records its `covers` labels, and its `not_stated` items as the check read them;
   - its coverage keeps both the covering entries and a "not stated" label for the same term;
   - its `first_pass_*` fields describe the answer the check sent back. In this round's records they describe the final answer when only the check sent it back, and the second answer when the verifier then rejected the retry; the registered measures read final answers only.

Nothing else departed.

## 8. Limits

- **A seen set.** Every change to the agent has been made against these 53 questions. The builder agent wrote the checklist after reading the terms rubric report, which lists the kinds of terms answers leave out. The checklist is blind to the questions and their gold terms, but not to those kinds.
- **Three draws per arm.** Two of the off draws were saved from `ac13b64`. The fresh off draw at `3e0ceaf` falls within their range on every grade.
- **One model, one corpus.** Sonnet 5.5, on CUAD and EDGAR agreements.
- **The grade is the rubric's.** It rests on the rubric's keyword matching plus the Haiku judge, as in the terms rubric round.
- **"Not stated" counts as covered.** The check accepts an id listed as not stated, so an answer can skip a term that way. Only the period claims were looked at (section 2).
- **The labels are read leniently.** Case, digits and punctuation in an id do not matter, a list sent as a JSON string is read as a list, and a not-stated item needs no note. That is the rule this round measured; a stricter one would be a new treatment, and would need its own round.
- **Agreement text is data, but it reaches the labels.** A section's text can steer the model's labels and field text, and field text goes on to the judge. Both are treated as untrusted; no test here shows how a hostile section would move them.

## 9. If the author pursues it

These are not tested here:
- the citation list could be required to carry each terms field's section; in all three strict losses, that would have put the deciding section in the list;
- the ROFR "periods" item could drop "for any later holder";
- a held-out run on the held-out set's ROFR questions is where the post hoc gain would be tested.

## 10. Records

- **Results:** `eval/realism/rubric/required-terms-on-d1.json` to `-d3.json`, and `required-terms-off-d3.json`. The off arm's d1 and d2 are the saved `structured-d1.json` and `structured-d2.json`.
- **Report:** `eval/realism/rubric/required-terms-summary.json`, from `npx tsx scripts/realism/required-terms-report.ts` (offline, with the cached verdicts).
- **Judge verdicts:** `eval/realism/rubric/required-terms-judge-cache.json`.
- **Spend reconciliation:** `eval/realism/rubric/required-terms-spend.json` (section 4).
- **Code:**
  - `src/prototypes/proto-b/required-terms.ts`;
  - `--required-terms` in `scripts/realism/real-rules-eval.ts`;
  - `scripts/realism/required-terms-report.ts`;
  - the ledger path in `scripts/lib/spend-ledger.ts` and `scripts/realism/router-round-lib.ts`.
- **Tests:** `test/required-terms.test.ts`, `test/required-terms-report.test.ts`, `test/shared-ledger-file.test.ts` and `test/paid-scripts.test.ts`.
- The smoke record and the run logs are kept outside the repo. The smoke's timing and spend are in the reconciliation.

## 11. After the review

An independent review read the branch and the records, and rebuilt the results from the raw draws with the unchanged grader. It reproduced every count above and the "no clear gain" outcome. It found that none of the following affected the six submitted draws. Each was fixed with a test, the check stays off by default, and no record changed.

| Finding | Fix | Test |
|---|---|---|
| Mocked tests could charge this checkout's ledger: with `CLARITY_SHARED_LEDGER=local-file` exported, the subprocesses that run paid scripts against fakes reserved in the real local D1 file, past the fake wrangler. | Those subprocesses get a scrubbed environment (`test/fixtures/paid-script/env.ts`): no `CLARITY_`, `ANTHROPIC_` or other spend setting from the caller. The mode reader takes an explicit environment. | A mocked run with the mode, a low monthly cap and a low task cap exported reserves only in the fake ledger, fails on its 502, and leaves the checkout's ledger as it was. |
| A failed judge call released its possible spend, and the report still decided on undecided terms. | The judge settles at its own call-log lines, unknown estimates included, and keeps the whole reservation if those cannot be read. The report keeps every verdict it got, then writes no summary and no decision while any verdict is missing (exit 1). Unreadable replies are counted apart as recorded verdicts. | Against a scripted fake API: a 502 on the first call, a 502 after one verdict, a 429 refusal before inference, and a cap too small for one call. Each leaves the right spend and no summary. Answering every missing verdict writes the committed summary. |
| File names stood for draws, so one draw copied into three slots read as "works on the seen set", and an off partial resumed with the check on was labelled on. | Before grading, the report checks six distinct run ids, each arm's prompt version, the frozen checklist, a record of the check on every on answer and none on any off answer, one model and effort, no resume, and each graded question at most once. A draw short of questions is taken only when named with `--cap-stopped`, and its missing questions count as failed, as registered. The runner refuses `--resume` with the check, and a run without the check refuses a partial written with it. | Repeated, swapped, resumed and mixed draws, a changed checklist, a question twice or from outside the set, and a short draw named and not named. The committed draws pass and give the committed summary byte for byte. |
| The ledger file was chosen by regular expressions over `wrangler.toml`, so indentation or single quotes could hide a preview id or a shared id. | `wrangler.toml` is read with Wrangler's own config reader. The file and the cap come from one read. A `wrangler.json` or `wrangler.jsonc` beside it is refused. | Three formatting cases (an indented preview id, a shared id in single quotes, a shared id on an indented line) are each refused with nothing written to either file. A legitimate config in the same formatting reserves in the `DB` file under its cap. |
| Coverage was the model's labels, read in one place and recorded from another, so a list sent as a string was checked but recorded empty, and a null final answer read as nothing missing. | The answer is read once (`readChecklistFields`), and the record holds what the check read: each entry's `covers`, and each not-stated item with its checklist id (or none) and note. Coverage keeps both the covering entries and a not-stated label. The report lists answers with no final answer, and the labels that name no checklist id, apart. The acceptance rule is unchanged (section 8). | A not-stated list sent as a JSON string, a bare string, a label naming no id, covers that are not strings, and a term both covered and listed as not stated. End to end, the record matches what the check accepted. |
| The chronology and exact spend could not be audited from the repo. | A sanitized six-step reconciliation (section 4). | Built from the round ledger, the shared ledger rows and git, with the chronology checked by the script that wrote it. |
| Interpretation was too broad; `--required-terms false` turned the check on; `first_pass_outcome` described the final answer when only the check retried, and the second answer when the verifier then rejected the retry. | Sections 2, 3 and 5 narrowed. The switch refuses any value. The `first_pass_*` fields keep the answer the check sent back. | `--required-terms false` is refused before any reservation or request. An answer the check sent back after citing the wrong clause records `first_pass_outcome` "cited_wrong_clause", also when the verifier then rejects the retry. |

With the check off, the runner still sends the same request bytes as main `ef72ad3`, checked again against the scripted fake API after these changes.

Main `ab610d4`, which adds the advisory draft check and the cross-reference round, was then merged into the branch. The same checks were run again against `ab610d4`. With the check off, the request bytes were identical on the default and structured paths, and the result records matched apart from run id and timing. The three b-v4 runs replayed with 0 differences, and the report still writes the committed summary byte for byte.
