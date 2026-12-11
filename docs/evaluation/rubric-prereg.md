# Terms rubric: pre-registration of the structured-answer run

Written and committed on 2026-12-11 (UTC), before any structured answer existed. Starting commit: `9c36743` (main, with the settled key). This page fixes the rubric, the grader, the run's configuration, its draws and spend, and what each outcome would mean. The shipped agent, its prompt and its recorded runs do not change: the structured answer is an option of the realism citation test only (`scripts/realism/real-rules-eval.ts --structured`).

## Amendment after the smoke (2026-12-11, before any record of the main run)

The smoke ran as registered on C02 and C08 ROFR. Both answers were recorded, every field's citation was faithful, the durations were read as stated, and one answer needed the verifier's retry. It cost US$0.156, or US$0.078 per question. That is 4.5 times what the control (miss analysis C0) cost on the same two questions, US$0.017 on average over its three draws. Both smoke questions also triggered the none check, which adds a turn. Scaled from the control's cost on the 53 graded questions (US$0.57 per draw), a structured draw costs about US$2.6. At the smoke's flat rate it costs US$4.1. Three draws could pass the US$10 cap, so the run changes:

- **Draws: 2, not 3.** Draw 2 runs only after draw 1 has finished.
- **Caps:**
  - `--max-usd 4.4` per draw;
  - `--judge-max-usd 0.5` for the judge;
  - `CLARITY_REALISM_CAP_USD=10` over everything, the smoke included.

  The worst case is US$0.16 + US$8.8 + US$0.5 = US$9.46.
- **Expected total:** about US$5.5. At the smoke's per-question rate it would be about US$8.5.
- **A stopped draw.** If a draw stops at its cap, it is reported on the questions it answered, with the stop named. It is not resumed with new money.
- **Measures.** "Over the 3 draws" below now reads "over the 2 draws". The watched cases are counted of 2.
- **Unchanged:** H1 and H2. H1 holds per draw, and H2's floor of 51 applies to each draw.

Nothing else changes: the rubric, the grader, the prompt rule, the judge and the decision rules are as registered above.

**Crash fix (disclosed, 2026-12-11).** Draw 1's first attempt crashed on its second question. The model called a tool without `issuer_id`, and the runner read that field unchecked. This code is shared with the default path; the miss analysis's harness already guarded it. Now any malformed or unknown tool call gets an error result the model can act on (`searchInput` in `scripts/realism/cite-checks.ts`, tested in `test/cite-checks.test.ts`). Nothing the model is shown or asked changes for a well-formed call. The attempt's one recorded question was discarded, and its three calls (US$0.031) stay in the spend. Both draws run from the start on the fixed commit. Worst case: US$0.19 spent + 2 × US$4.4 + US$0.5 = US$9.49.

## Amendment after the run: rubric-v1 -> v1.1 (2026-12-11, after the structured run)

Code review after the structured run found two faults in the frozen grader (`scripts/realism/rubric-lib.ts`). Both are fixed, and the rubric's version is now `rubric-v1.1`. Its terms and keyword groups are unchanged, and the file keeps its name, `real-rules-rubric-v1.json`.

- **Broadened limits (a matching-rule change).** A limit term matched on its keywords alone, so "covers all Shares, vested or unvested", "non-vested Shares" and "not limited to Vested Shares" all counted as stating E03's Vested Shares limit. Telling Vested Shares from all Shares is what this round was registered to catch. From v1.1, code grades a limit neither way when, within five words of its keyword in the same sentence, the field or summary says "unvested", "non-vested", "vested or" or "whether or not vested" (either side of the keyword), or "not limited to" or "regardless of" (before it). "covers Vested Shares only, regardless of the transferee" still counts in code. Code does not tell a broadening ("vested or unvested") from a contrast that states the limit ("Vested Shares only, not unvested Shares", "except for unvested Shares"): both go to the judge as a "term" question, on a structured field and in prose (the summary shown as one field). Without a judge verdict the term is "undecided", counted per draw apart from missing (`terms_undecided` in `rubric-rescore.json`, and in the printed summary), and not counted as stated. This replaces an interim rule from the same review that exempted a few contrast words. The rule applies to every limit term.
- **Durations after "a" (a normaliser bug).** "a thirty day period", "a sixty-day window" and "a hundred and eighty days" yielded no duration, because the article "a" was read as part of the number. A leading "a" before further number words is now dropped ("a thirty" is 30). "a day" is still 1 day.

Re-graded offline (`npx tsx scripts/realism/rubric-rescore.ts`, no judge calls). The new limit rule changes no grade and adds no judge question: no saved summary or structured field uses those words. The normaliser fix changes two saved draws, both on C13 ROFR's 30-day period ("The text also mentions a thirty day period"): retrieval round A1 and miss analysis D1 draw 2 each gain one complete question and one stated term. The structured run's numbers, the hypotheses and the watched cases do not change. `realism.md`, "The terms rubric", lists what moved.

## Amendment after an outside review: rubric-v1.1 -> v1.2 (2026-12-11)

A review of the pull request, after the run and after v1.1, found four faults in the grader and two in the report. All are fixed. The rubric's version is now `rubric-v1.2`, and the file keeps its name.

- **A term's value comes from its own clause (a matching-rule change).** On fields, a term may now be stated, by code or by the judge, only by a field citing the term's own clause: the same clause or a sub-clause of it. Before, C03 ROFR draw 1 got the 12.3 transfer right's 180-day sale window from a field citing Article XII's separate issuance right.
- **C08 assignment's RevMed exception needs its qualifier (a keyword change, the only one).** "with consent not unreasonably withheld" is named by both readers ("qualified Sanofi consent" for the second). The term now also needs "unreasonabl", "reasonabl" or "qualified". Before, "RevMed needs Sanofi's consent" passed.
- **The broadening window spans brackets and colons.** "covers Vested Shares (and unvested Shares)" was credited by code because v1.1 ended its window at a bracket. Now only a sentence end ends it.
- **Durations.** "1,015 days" is 1,015 days (was 15); "60–day" with any dash is 60 days (was none); a section number such as 8.3.3 gives none.
- **Report.** A missing question record or field array now counts against the full denominators, and is reported (`no_record`, `no_terms`), instead of being dropped. The runner refuses a `--cite` run over a subset (`--half tune|test`, `--only` or `--settled-positives`) that would overwrite the committed 63-question results.

Re-graded offline, with no judge calls:
- Every prose grade loses C08's exception, since no summary states the qualifier: one complete question and one term per draw.
- On the fields, C03 draw 1 loses its 180-day window. C08's exception is undecided in both draws: the judge was not called, and the author read the fields as not stating it.
- Fields complete is 31 and 36 (was 33 and 37). Prose complete is 32 and 35 (was 33 and 36).
- Spot checks, taken under v1.1: one sampled prose grade (C08's exception, draw s3) is now missing in code, as the author read it, so prose agreement is 39 of 40 (was 38). The fields spot check's population is 332 code-decided grades (was 334); none of its 30 sampled grades moved.
- The hypotheses' outcomes do not change: H1 fails, H2 holds, and H3's cases are as reported. `realism.md` has every number.

## Amendment after a second outside review: rubric-v1.2 -> v1.3 (2026-12-11)

The last fix round. It changes one keyword group and adds one rule; further keyword findings are listed as known limits in `realism.md`, not fixed in further rounds.

- **E06 ROFR's later windows (a keyword change).** The trigger of "15 days each after the prior deadline" accepted "secondary" or "tertiary" alone. Those words name the rights, not when their windows start. It now needs "deadline", "prior", "expir" or "lapse".
- **A flipped qualifier (a matching-rule change).** For a term whose keywords include "unreasonabl" (C08's RevMed exception), a sentence that flips the qualifier ("may be unreasonably withheld", or a "not" before "not unreasonably") is graded neither way by code. It goes to the judge, as v1.1 does for a broadened limit.
- **Results names.** `--results-name` must be `<name>.json` or `rubric/<name>.json`, so `rubric/../real-rules-results.json` can no longer reach the committed results.
- **Durations.** A thousands separator inside brackets is read: "one thousand fifteen (1,015) days" is 1,015 days.
- **Wording.** The question and H1 above speak of "the 40-word summary". The prompt asks for under 40 words, but the limit is not enforced: half the saved summaries run over 40 words (up to 58), and 36 of the 106 structured summaries do (up to 52). The registered text stays as written; `realism.md` reports the lengths.

Re-graded offline, with no judge calls:
- E06's later windows are now missing in eight prose grades whose summaries name the secondary and tertiary rights but not when their windows start.
- The saved prose range is 28 to 38 complete. The structured run's draw 1 prose is 31 complete (was 32).
- The fields (31 and 36), strict, clause, the hypotheses' outcomes and the spot checks do not change.

## Question

The settled key grades which sections an answer cites, not what it says. The reviews found answers that cite the right clause and leave out what it says: Pretzel Time's 60-day first-refusal period (C06 ROFR), and the Vested Shares limit on Turo's early-exercise form (E03 ROFR). The miss analysis's period check (`periodOk`) passes an answer when each period it states appears somewhere in the labelled or cited text, so it passed the first case.

This round replaces that check with a rubric grader and asks:

1. **Terms complete.** When the agent reports each fact as a separate field with its own citation, how many of the 53 graded questions have every graded term stated, beside strict and clause-level on the settled key?
2. **Prose against fields.** How far does grading the 40-word prose summary of the saved runs understate what the agent states?
3. **Cost to citations.** Does asking for the fields change the citation score?

## The rubric (frozen here)

- File: `eval/realism/real-rules-rubric-v1.json`, version `rubric-v1`, sha256 `bf34e42d94ab61894581880568e7e5eef9951b889780cac8297a0f3f4b7a1c12`. Terms: `scripts/realism/rubric-terms.ts` (sha256 `8ea70c1465554ea97476eaa3c8c7e5b820d8e7e9af475c8a2522560512f03d20`). Built and checked by `scripts/realism/build-rubric.ts` (`--check`).
- Written from the two blind readings behind the settled key (the question audit's facts and period, the second reader's key terms). Each term quotes the words of each reader that names it, and each row keeps both readings.
- **Graded:** both readers name the term, and one of its sections is in a required clause of the settled key (the same clause or a sub-section of it). **Optional:** one reader names it, or both name it outside the required clauses. Optional terms are listed, not graded.
- 53 questions, 205 terms: 177 graded, 28 optional. Graded by kind: 53 periods, 29 holders, 24 consent, 24 limits, 19 consequences, 14 exceptions, 14 triggers.
- The scope-disputed (5) and "none" (5) questions have no terms. Their grades stay in `settled-key-rescore.json`.
- **Disclosed:** three keyword groups were loosened after reading saved summaries, before this page: C06 and C05 ROFR's trigger also accepts "sale", "sell" or "transfer"; C09's over-allotment stopped accepting "unaccepted". The rubric is frozen from here.

## The grader (frozen here)

`scripts/realism/rubric-lib.ts` (sha256 `21f23a6767680bfc87a4c949673bc3570d3fbaa9f693d4bdcc8cd4326c7c589d`), in code:
- **Durations are normalised.** "one hundred and eighty (180) days" and "one hundred and eighty- (180-) days" become 180 days, "sixty (60) days" and "60-day" become 60 days, and "three weeks" equals 21 days. Business days are not calendar days; calendar and unqualified days are the same.
- **A period term** matches a field whose stated length is the term's. Where both readers name what starts the period, the field's wording must also name that trigger (keyword groups).
- **Any other term** matches a field whose wording carries every keyword group of the term.
- **Citations count.** A matched field must have a faithful citation: its quote verbatim in the section it names. A field with an unfaithful citation is "unsupported" and does not count.
- **Judge, only where code cannot decide.** A model judge (`scripts/realism/rubric-judge.ts`, Haiku 5.5, prompt frozen in that file) is asked in two cases:
  - a field has the right length but words the trigger differently;
  - no field's keywords match, but a field cites the term's clause.

  Its verdicts are cached in `eval/realism/rubric/judge-cache.json`. Everywhere else, code decides and the judge is not asked.
- **Terms complete:** every graded term of the question is stated. Also reported:
  - terms stated out of 177;
  - "partly right": a strict pass with terms incomplete.
- **Prose grade:** the same terms against the summary, in code with no judge, for every saved draw and for this run.

## The run

- **Arm S (structured).** B's model and effort (`claude-sonnet-5-5`, effort medium, `max_tokens` 8,000), BM25 top 3 in the first message, the search tool, the none check, and the verifier with address hints and one retry. It differs from the citation step of stage s2 (B as shipped) in five ways:
  - the answer tool also takes `terms` (kind, text, period, starts, section, quote);
  - the `rr-v2` prompt gains one rule, `TERMS_RULE` in `real-rules-eval.ts` (prompt `rr-v2-structured`);
  - the verifier also checks the answer's shape and every field's citation;
  - a second answer call in one response is refused;
  - a malformed answer after the retry is not recorded.

  The last two are the miss analysis's harness fixes.
- **Questions:** the settled key's 53 graded positives (`--settled-positives`), tune and test together.
- **Draws:** 3, run as three invocations, one after the other.
- **Smoke first:** two scope-disputed questions (C02 and C08 ROFR), for plumbing only. The smoke records are kept outside the repo and are not part of any result.
- **Commands** (corpus `CLARITY_REALISM_DIR` with `policies.json` sha256 `ef9dc9a2…3b5d` and `questions.json` sha256 `b74eb79d…eaf1`, as in every earlier round; task cap `CLARITY_REALISM_CAP_USD=10`):

  ```
  real-rules-eval.ts --cite --structured --only REAL-C02-rofr,REAL-C08-rofr --results-name rubric/smoke.json --max-usd 0.3
  real-rules-eval.ts --cite --structured --settled-positives --results-name rubric/structured-d1.json --max-usd 2.0
  real-rules-eval.ts --cite --structured --settled-positives --results-name rubric/structured-d2.json --max-usd 2.0
  real-rules-eval.ts --cite --structured --settled-positives --results-name rubric/structured-d3.json --max-usd 2.0
  rubric-rescore.ts --judge --judge-max-usd 0.5
  ```

- **No tuning.** Nothing in the rubric, the grader, the prompt rule or the judge changes after the first structured record. A crash fix is allowed and disclosed. A grader bug found afterwards is fixed only with both numbers reported, before and after.

## Judge spot-check

The author reads every judge call if there are at most 40, else a random 40 (seed 20261211), and records agree or disagree with the reason in `eval/realism/rubric/judge-spot-check.json`. Agreement is reported. If it is under 90%, terms complete is also reported two other ways: with judge-decided terms counted as not stated, and with the author's verdicts in place of the judge's.

## Measures

Per draw and over the 3 draws:
- strict and clause-level found and cited on the settled key (of 53), and tune and test;
- **terms complete** from the fields, of 53;
- terms stated, of 177, by kind;
- partly right: a strict pass with terms incomplete;
- terms complete from prose (the summary), of 53, for comparison with the saved runs;
- the two watched cases: C06 ROFR's 60-day period, and E03 ROFR's Vested Shares limit, stated in how many of the 3 draws;
- judge calls, the judge's share of stated terms, and spot-check agreement;
- cost per question and in all.

Saved draws (stages s0 to s3, the retrieval round, the miss analysis) are graded on prose only, because their records keep no fields. That is not a measure of the fields. It is not a bound either: a 40-word summary can leave out a term the agent knew, and code can credit a term the summary states only loosely.

## What each outcome would mean

- **H1 (fields against prose).** Terms complete from the fields is above terms complete from the same answers' prose, by at least 5 questions per draw. If it is, the 40-word summary hides content, and content should be graded on fields. If it is not, the content gaps the reviews found are in what the agent says, not only in how much room it has.
- **H2 (citations unchanged).** Strict on the settled key is at least 51 of 53 in every draw, the lowest of the 14 saved draws. If any draw falls below 51, the fields cost citation accuracy. Then terms complete is still reported, but the structured answer is not a drop-in for the citation test.
- **H3 (the watched cases).** On C06 ROFR the answer states 60 days whenever 16/p8 was among the sections shown, and misses it only when it was not shown. On E03 ROFR the Vested Shares limit is stated in fewer than all 3 draws. Either way, the per-draw records show which.
- **Not a decision about B.** This is a measurement of a grader and of an answer format on a seen set. It adopts nothing into B.

## Reporting

- "Terms complete" becomes a score beside strict, clause-level and scope-disputed in `realism.md`.
- The period check (`periodOk`) is retired from the headline numbers. Its registered results stay in `miss-analysis.md`, labelled as the retired check.

## Spend

- **Cap for this task: US$10**, every model call included. Calls go through the realism runner's spend tracking:
  - the realism ledger, `ledger.jsonl` in `CLARITY_REALISM_DIR`, against `CLARITY_REALISM_CAP_USD`;
  - each call's soft estimate against `--max-usd`;
  - the shared spend ledger (local D1), reserved before the first call and settled at the real cost.
- **Expected:** stage C0 cost US$0.0137 per positive question, with about 400 output tokens. The fields add about 600 output tokens (US$0.006), and some answers need a retry. That gives about US$0.022 per question: about US$1.2 per draw and US$3.5 for three. The judge (Haiku, about 100 short calls) costs under US$0.10, and the smoke under US$0.10. **Total about US$3.7**, with a ceiling of US$6.8 from the caps.

## Records

- Results: `eval/realism/rubric/structured-d1.json` to `-d3.json`, holding per-question records with fields, quotes up to 400 characters as sent, and verifier results.
- Grades: `eval/realism/rubric-rescore.json`.
- Agreement text stays outside the repo.
- Any departure from this page is listed in the report, with its reason.
