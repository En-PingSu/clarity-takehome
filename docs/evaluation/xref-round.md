# Cross-reference round: results

The round ran on 2026-12-14 against its pre-registration, `xref-round-prereg.md`, which was committed in `16bc518` before any model call of the round. Records are in `eval/realism/xref-round/`.

The round measured the change as first wired into the agent, behind a switch that was off by default (commit `11bd1cf`). After an independent review, that agent wiring was withdrawn. This branch lands the study, its records, the offline grader and the helper the runner uses (`scripts/realism/xref-lib.ts`). The Deal Monitor agent stays byte-identical to main `ef72ad3`.

Sections 9 and 10 list every correction made after the two independent reviews. The pre-registration is unchanged.

## Summary

- **The change measured.** With cross-reference following on, the first retrieval and every call to the search tool keep their keyword hits exactly as they are. They then append up to 2 sections that those hits refer to, or whose defined terms they use, as supporting text. Nothing is reranked or removed. The automatic second look before a "none" answer appends no links. It skips sections already shown, linked ones included, so what it returns can differ between the arms. On this branch the change is not wired into the agent.
- **(a) Synthetic plan checks.** Following links loses no deciding section and changes no keyword hit, on either split. It adds 7 deciding sections, each with its whole text, all §7.1 on closing-documents checks:
  - dev: 107 → 109 of 109;
  - visible-test: 340 → 345 of 345.

  The §3.3/§3.2 pair needed no help: the plan step's keyword search already delivers both on every ROFR deadline and watch check.
- **(b) The 63 real-agreement questions, settled key.** The registered classification is **no clear win**.
  - **Terms complete:** 100 of 159 positive draws with links on, against 96 of 159 with them off. Per draw that is 34, 33 and 33 against 30, 32 and 34. The exact sign-flip p is 0.55: 8 questions differ, 5 one way and 3 the other.
  - **Citations:** settled strict found-and-cited is 158 of 159 in both arms.
  - **The guards hold:**
    - correct "none" 15 of 15 in both arms;
    - 0 unfaithful citations in both;
    - off-label citations 4 against 6.
  - **Cost:** 1.20 times as much per graded question, over the 58 graded questions. Over all 63 questions it is 1.18 times.
- **(c) Held-out change of control, frozen key.** Only the links-on arm fit the budget, so this part is descriptive. It is compared with the router round's recorded control:
  - terms complete 26 of 51, against 24, 25 and 24 in the control's three recorded draws;
  - strict 48 of 51 (control: 47, 48, 47);
  - correct "none" 20 of 20 (control: 20, 19, 20).
- **Spend:** US$7.94 of the US$10 cap.
- **Recommendation: do not turn it on.** This round detects no answer gain. The guards hold, and links cost about 20% more per graded question. A later round that wants to try again must wire it into the agent again; section 6 says what that wiring must avoid. The helper, the runner and the grader here are ready for such a round.

## 1. What was measured

The pre-registration has the full protocol. In short:

- **(a)** ran the agent up to its first model request on all 40 dev and visible-test deals, with no model call. It ran once with the switch off (`proto-b`) and once with it on (`proto-b-xref`, at `11bd1cf`), and counted the deciding sections each plan check delivers. That record is `synthetic.json`.

  The agent wiring is now withdrawn, so `xref-round-synthetic.ts` re-derives (a) offline:
  - it uses the plan step's own search and the search tool's rendering;
  - it requires each delivered section's whole text;
  - it checks that it reproduces `synthetic.json`, and it does (`synthetic-offline.json`).
- **(b)** runs the citation harness on the 63 committed real-agreement questions, 3 draws per arm, interleaved:
  - **C0** is the Deal Monitor agent's citation step today;
  - **XR** is C0 with cross-reference following on.
  - Grading uses the settled key for strict and clause-level citations, and the rubric-v1.3 prose terms.
  - The primary measure is terms complete on the 53 graded positives, with an exact two-sided sign-flip test.
- **(c)** runs XR on the 72 held-out change-of-control questions under the frozen key, at the tier the remaining budget allowed.

## 2. (a) Synthetic plan checks ($0)

The first-message and first-request columns come from the agent-level run at `11bd1cf`.

| Split | Deciding sections, links off | Links on | Gained | Lost | Checks with links | Agent's first message, mean characters (off → on) | Whole first request (off → on) |
|---|---|---|---|---|---|---|---|
| dev | 107 / 109 | **109 / 109** | 2 | 0 | 34 / 39 | 14,680 → 15,942 (+8.6%) | 33,463 → 34,741 (+3.8%) |
| visible-test | 340 / 345 | **345 / 345** | 5 | 0 | 108 / 125 | 15,543 → 16,792 (+8.0%) | 34,350 → 35,611 (+3.7%) |

- **Passes** (section 4.1). On every check of both splits:
  - the keyword hits are the same with links off and on;
  - no deciding section is lost;
  - every section counted as delivered has its whole text under its own id in the rendered result.

  The offline script fails if any of these does not hold. It also fails unless it reproduces the agent-level record, `synthetic.json`, on each split. It compares:
  - deals, checks and deciding sections;
  - deliveries with links off and on, gains and losses;
  - checks with links and linked sections;
  - missing text and the per-check counts;
  - top-3 sensitivity.

  A missing record, or one without a split, is a failure. Top-3 sensitivity counts sections among the top 3, not their text, and prompt sizes are not compared. The agent-level run at `11bd1cf` counted a section by its id in the plan lines and only flagged missing text. The offline check is stricter and gives the same counts.
- **Every gain is §7.1 on a `closing_docs_issuer` check:**
  - dev: D-006 and D-008;
  - visible-test: D-010, D-013, D-015, D-028 and D-037.

  Keyword search returns §6.3, which refers to §7.1 to §7.4, and following links appends §7.1.
- **The §3.3/§3.2 case.** The plan step asks for max(3, deciding sections) hits. For `rofr_deadline_record` that is 4. Keyword search returns §3.3 and §3.2 together on all 35 deadline checks and all 13 watch checks, where they decide. The reranker's failure was that it dropped §3.3 from the deadline check's list. Following links cannot drop anything, but on these checks it had nothing to add.

  On the post-ROFR window check, where only §4.1 decides, keyword search returns both on 7 of 21 checks. On D-002, for example, it returns §4.1, §3.2 and §7.3, and following links adds §3.3.
- **Sensitivity at the search tool's default top 3.** This is what the model's own searches get, and it is reported only:
  - dev 89 → 91 of 109;
  - visible-test 284 → 289 of 345.

  The gains are the same §7.1 sections. Top 3 misses §2.2 on the deadline check and §6.4 on the restrictions check, and neither is linked from the hits.
- **Prompt size.** In the agent-level run, links added about 1,250 characters to the agent's first message (max 1,774). That is about 4% of the whole first request, which includes the system prompt and tools. Offline, the plan step's search result grows on average from 1,079 to 1,611 characters on dev, and from 1,099 to 1,628 on visible-test.

## 3. (b) The 63 real-agreement questions (primary)

### 3.1 Measures

Two denominators are used:

- The rows down to "Malformed answers" count the 58 graded questions × 3 draws, which is 174 records per arm. The one exception is the row "Cost per question, all 63 with the disputed". The 5 scope-disputed questions are reported in section 3.4.
- That cost row and the input-token and first-message rows count all 189 records per arm, the disputed ones included.

| | C0 (links off) | XR (links on) |
|---|---|---|
| **Terms complete, of 159 positive draws** | 96 | **100** |
| Terms stated, of 531 | 445 | 449 |
| Settled strict found-and-cited, of 159 | 158 | 158 |
| Clause-level, of 159 | 159 | 158 |
| Correct "none", of 15 | 15 | 15 |
| Off-label citations (faithful, outside the key's accepted set) | 6 | 4 |
| Unfaithful citations in final answers | 0 | 0 |
| Terms undecided (no judge call) | 0 | 0 |
| Cost per graded question (58 questions) | $0.01323 | $0.01587 (**1.20×**) |
| Cost per question, all 63 with the disputed | $0.01541 | $0.01817 (1.18×) |
| p50 / p95 latency | 2.4 s / 5.2 s | 2.5 s / 5.4 s |
| Turns / searches / none checks / retries | 248 / 44 / 15 / 13 | 238 / 43 / 15 / 6 |
| Malformed answers / missing answers | 0 / 0 | 0 / 0 |
| Input tokens per question (all 189) | 7,314 | 8,655 (+18%) |
| First message, mean characters (all 189) | 6,124 | 8,681 (+42%) |

**Per draw** (the 58 graded questions):

| | C0, draws 1 / 2 / 3 | XR, draws 1 / 2 / 3 |
|---|---|---|
| Terms complete, of 53 | 30 / 32 / 34 | 34 / 33 / 33 |
| Terms stated, of 177 | 146 / 149 / 150 | 151 / 148 / 150 |
| Settled strict, of 53 | 52 / 53 / 53 | 53 / 52 / 53 |
| Clause-level, of 53 | 53 / 53 / 53 | 53 / 52 / 53 |
| Correct "none", of 5 | 5 / 5 / 5 | 5 / 5 / 5 |
| Off-label citations | 2 / 2 / 2 | 1 / 2 / 1 |
| Unfaithful citations | 0 / 0 / 0 | 0 / 0 / 0 |
| Cost per graded question | $0.01294 / $0.01369 / $0.01307 | $0.01651 / $0.01601 / $0.01509 |

**By kind** (positive draws):

| Kind | Terms complete, C0 | XR | Strict, C0 | XR |
|---|---|---|---|---|
| ROFR (22 positives) | 31 / 66 | 37 / 66 | 66 | 66 |
| Assignment (16) | 36 / 48 | 35 / 48 | 47 | 48 |
| Change of control (9) | 14 / 27 | 13 / 27 | 27 | 26 |
| Co-sale (6) | 15 / 18 | 15 / 18 | 18 | 18 |

For comparison only: the miss analysis recorded three C0 draws on the same questions and harness. They scored 33, 33 and 37 complete (103 of 159) and 158 strict. XR's per-draw counts, 34, 33 and 33, lie inside the 30 to 37 range of the six C0 draws (this round's three and those three).

### 3.2 Tests and the decision rule

| Condition (pre-registration section 5) | Result | Holds |
|---|---|---|
| 1. Primary: XR ahead on terms complete, sign-flip p < 0.05 | Σd = +4 over 8 questions that differ (5 XR, 3 C0); **p = 0.55**; sign test p = 0.73 | **no** |
| 2. No citation loss on settled strict | Σd = 0 (1 question each way), p = 1.00 | yes |
| 3. Correct "none" at least C0's − 1 | 15 vs 15 | yes |
| 4. Unfaithful citations at most C0's + 3 | 0 vs 0 | yes |
| 5. Off-label citations at most C0's + 5 | 4 vs 6 | yes |
| 6. Cost at most 1.5 × C0's | 1.20× per graded question | yes |

**Registered classification: no clear win.** The primary fails and conditions 2 to 6 hold, so this is not harm. The report now gives a classification only for this population: a full two-arm run on all 63 committed questions, each graded once, with 3 draws (or 2 under the re-pricing rule), that did not stop (sections 9 and 10).

### 3.3 What the linked sections did (post hoc, description)

- **How often links appear.** 171 of XR's 189 first messages carried linked sections, 318 in all. A further 91 were appended to the model's own searches.
- **Coverage of required sections, against the settled key.** This counts the graded positives: 159 draws on 53 questions.
  - The first message's keyword hits held a required section in 147 draws, on 49 questions. This is the same in both arms.
  - A first-message linked section was a required one in 9 draws, on 3 questions, all change of control: C05 (§8), C10 (§14.5) and C12 (Article XVIII). On each of these, the keyword hits already held a required section (§8/p4, §14.3 and XVIII/p3). So the links newly covered none.
  - On 13 more questions (39 draws), a linked section was in the key's accepted set but is not required.
- **Citing a linked section.** These counts cover only sections linked in the first message. This round's paid records do not list which sections were appended to searches. On graded positives, XR cited a first-message linked section in 4 answers, on two questions:
  - C12 change of control: Article XVIII, a required section, in all 3 draws. It passes strict in both arms, because C0 cited XVIII/p3 and XXVII/p8.
  - C15 change of control: §7.3, off-label, in 1 draw.

  XR also cited one in 3 scope-disputed answers: C02 ROFR, §2.3 in all 3 draws (section 3.4).
- **The 8 questions whose terms-complete count differs.** None of XR's answers on them cited a first-message linked section. Some cite sections that were neither shown nor linked in the first message, for example on C01 change of control and C06 ROFR. Those may have been appended to a search, which the records cannot show. So this does not rule out search-appended links as a cause.
  - XR ahead: C06 ROFR +1, C11 assignment +1, E10 ROFR +2, E11 ROFR +3, E12 ROFR +1.
  - C0 ahead: C01 change of control −1, C13 assignment −2, E06 ROFR −1.

  Three pairs were read: draw 1 of E10 ROFR, E11 ROFR and C13 assignment. In each, both arms cite the same sections, and the summaries differ in content or phrasing. On E11, XR's summary adds a term: the sale must close within 60 days after the notice. On E10 and C13 only the phrasing differs. This reading was done after the results and is not a test.

### 3.4 Scope-disputed questions (reported apart, in no test)

The settled key gives these questions no required section.

- C01 ROFR, C03 change of control and C05 assignment: "none" in all 6 draws of both arms.
- C08 ROFR: §3.5 in all 6 draws (XR adds §3.5/p2 once).
- C02 ROFR: C0 cited §6.2 with §7.1 or Article 6. XR cited §6.2 with §2.3 in all 3 draws. §2.3 was a linked section that the question's yes-reading lists.

## 4. (c) Held-out change-of-control questions

- **Tier.** After (b) the round had spent $6.47. Tier 1 (both arms, 1 draw) was priced at $3.36, over the $3.23 limit (pre-registration section 6). So tier 2 ran: XR only, 1 draw, on the 72 questions.
- **Comparison.** XR is set beside the router round's three recorded C0 draws on the same questions (`eval/realism/router-round/cite-main.json`). That control did not run at the same time. This runner's C0 builds its first message with the same template. Re-rendered that way, all 216 recorded control messages on these questions match their saved character counts and keyword hits. This was checked before the pre-registration and again after the second review. The router round saved no message bytes, so this shows a matching reconstruction, not the exact bytes sent.
- **Grading.** The frozen key and the held-out rubric. Regraded here, the recorded C0 gives the router round's own figures exactly: 73 complete and 142 strict over 3 × 51, and 59 of 60 "none".

| | C0 recorded, draws 1 / 2 / 3 | XR, 1 draw |
|---|---|---|
| Terms complete, of 51 positives | 24 / 25 / 24 | **26** |
| Settled strict, of 51 | 47 / 48 / 47 | 48 |
| Correct "none", of 20 | 20 / 19 / 20 | 20 |
| Off-label citations | 2 / 1 / 1 | 1 |
| Unfaithful citations | 0 / 0 / 0 | 0 |
| Cost per question | $0.0183 / $0.0187 / $0.0182 | $0.0206 (about 1.12×) |
| Input tokens per question | 9,109 (mean) | 10,064 (+10%) |
| First message, mean characters | 5,288 | 7,213 (+36%) |

- **Links.** 54 of 72 first messages carried linked sections, 88 in all, and 53 more were appended to searches.
- **Coverage of required sections, against the frozen key.** This counts the 51 positives, 1 draw each.
  - The keyword hits held a required section on 44.
  - A first-message linked section was a required one on 2: HO-C14 and HO-C35. Only on HO-C35 was it new coverage: §3.3, which keyword search had not returned. That answer also ran one search of its own, so the link may not be the only way it reached §3.3.
  - On 3 more (HO-C26, HO-C28 and HO-C38), a linked section was accepted but is not required.
- **Citing a linked section.** As in (b), this counts first-message links only. It happened on 3 positives: HO-C14 (§1.6), HO-C35 (§3.3) and HO-C41 (para-22).
- **Reading.** This is one draw against three recorded ones, with no test. It is consistent with (b) and adds no evidence of a gain. As pre-registered, (c) does not change the classification.

## 5. Cost, prompt size and spend

| Run | Calls | Spend |
|---|---|---|
| Smoke (4 questions × 2 arms × 1 draw; not measured) | 14 | $0.1252 |
| (b) 63 questions × 2 arms × 3 draws | 571 | $6.3457 |
| (c) 72 questions × XR × 1 draw | 130 | $1.4701 |
| **Round total** | **715** | **$7.9410 of $10** |

- **Ledgers.** The round ledger is `eval/realism/xref-round/ledger.jsonl`, with one line per call. The shared spend ledger, `eval/realism/xref-round/shared-ledger.json`, holds three reservations in the local D1 file of the top-level `DB` binding. They settled at $7.940961 in all, which matches the round ledger.
  - This sandbox refuses local port binding, so the reservations went through node:sqlite.
  - Before reserving, the runner checked that the file belongs to the `DB` binding and not to `SANDBOX_DB`.
- **The spend guard is an estimate.** Before each call, the guard prices the worst case from the request's size:
  - input at 2.4 characters per token, plus 10%;
  - cache writes at 1.25 times;
  - output at `max_tokens`.

  It refuses any call that would take the round past the cap. The provider does not enforce this bound. The spend above is computed from the usage that each response reported.
- **Not touched:** remote D1, KV, secrets, the deployed demo, and the live and sandbox modes.
- **Prompt size,** links on vs off:
  - the agent's first message, from the agent-level run at `11bd1cf`: +1,250 characters, about +8%, or +4% of the whole request;
  - the citation harness's first message: +42% on the committed agreements and +36% on held-out change of control;
  - input tokens per question: +18% and +10%.

## 6. The Deal Monitor agent is unchanged, and how that was shown

- **The agent wiring is withdrawn.** On this branch `git diff ef72ad3 -- src/` is empty. The agent, its tools, the plan step, the prompts, the Worker and the registry are all main's, and nothing under `src/` imports the helper. So no recorded run, score, scorecard or replay page can change.
- **Why it was withdrawn.** At `11bd1cf`, the plan step split search results on blank lines. It treated any block equal to the linked-sections header line as the start of the linked sections, and it did so with the switch off as well. Search results are policy text. With the switch off, a policy containing that exact line could have changed the plan step's parse. With it on, a blank line inside a linked section could have cut that section short.

  Gating this cleanly needs the search tool to hand the plan step its linked sections as data rather than text. Tool results here carry only text (`ToolResult` in `src/obs/permissions.ts`). That is a broader change than this round's, so the runtime change is kept out. A later wiring should pass linked sections as data, and should test a policy whose text contains the header line.
- **`test/xref.test.ts`** pins the agent's first request on all 40 dev and visible-test deals to sha256 `fcbf0974…79b8`, the hash on main `ef72ad3`. It also checks:
  - the links against the link table's `oneHop`, row for row, on every synthetic policy and plan query;
  - the rendering;
  - the cap of 2 (an integer from 0 to 2);
  - the strict delivered-text check;
  - that the committed offline synthetic result is what the script computes now, and a full reproduction;
  - the coverage recount;
  - the guard on the decision, including the repeated-id case on the recorded main run;
  - the citation count on mixed record formats, and that a run never takes in an earlier partial file.
- **The fingerprint, re-run on this head,** for `proto-b`, `proto-b-nohints` and `proto-b-mock`. It covers first requests, configuration hash, and every tool call's name, arguments and result size. All three are identical to `ef72ad3`'s:
  - `proto-b`: first requests `fcbf0974…`, configuration `25e2ae3c…`, 444 tool calls;
  - `proto-b-nohints`: `fb51cdec…`;
  - `proto-b-mock`: `3d7e1d82…`.
- **`scripts/replay-first-requests.ts`, re-run on this head,** exits 0 with no differences on the agent's four recorded b-v4 runs:
  - dev `run-20261129T020019-809bad`;
  - visible-test `…020312-d5400a`, `…021151-184a84` and `…022041-80a548`.

  The configuration hash, plan events and every tool call before the first model call match the recorded bundles.
- **The archived prompts are reconstructed.**
  - The helper's rendering equals the withdrawn in-agent rendering on all 1,086 searches compared. These cover the plan queries on every synthetic deal, and every real-agreement and held-out question.
  - Re-rendering the first message of every paid record gives the recorded character count, keyword hits and linked sections exactly. That is main 378, smoke 8 and held-out 72 records.

  The paid runs saved no prompt bytes or hashes, so this is the strongest check available. It shows a reconstruction that matches every saved field, not the exact bytes sent. From now on the runner saves a hash of each first request.
- **`npm run b:parity`** needs local port binding, which this sandbox refuses, so it was not run. Its Node side, the first requests, is covered by the fingerprint above.
- **`npm run check` passes:** typecheck, tests, seed check and canary check.
- **No recorded run, score, scorecard or replay page is regenerated.** This branch adds files under `eval/realism/xref-round/` and changes none elsewhere under `eval/`.

## 7. Departures and things to know

- **Added after the pre-registration commit, before or beside the runs.** None of these changes an arm, a measure or a grade:
  - the report's `--dir` option;
  - the tier-2 table that grades the router round's recorded C0 beside XR;
  - a test that the round's cap can only be lowered;
  - co-sale in the report's by-kind table. The router round's kinds had none, and the committed set has 6 co-sale positives.
- **(c) ran at tier 2,** as the pre-registered pricing rule required.
- **No judge calls.** No term was undecided in any graded record, so none counted as not stated by default.
- **One secondary measure is unavailable.** The pre-registration lists "how often a linked section is cited". The paid records list the sections linked in the first message, but not those appended to searches. So that count covers first-message links only. For later runs, the runner now records the search-appended sections (`searched_linked`). The report counts first-message citations the same way on every record format. It gives the count with search-appended links only when every record lists them; for this round's records it is `null`.
- **The pre-registration describes the withdrawn wiring:** `RetrievalConfig.xref`, `proto-b-xref` and `src/prototypes/proto-b/xref.ts`. It is kept as committed. The helper's code is now `scripts/realism/xref-lib.ts`.

## 8. Reproduce

- **(a)**, with no model call: `npx tsx scripts/realism/xref-round-synthetic.ts`. It re-derives (a) offline and writes `synthetic-offline.json`. It fails unless the result passes and reproduces `synthetic.json`, which must be present with both splits (section 2).
- **The paid runs:**
  ```
  CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/xref-round-cite.ts --only REAL-C01-assignment,REAL-C01-change_of_control,REAL-C03-rofr,REAL-C14-rofr --draws 1 --tag smoke
  CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/xref-round-cite.ts --draws 3 --tag main
  CLARITY_REALISM_CORPUS=heldout CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/xref-round-cite.ts --split AB --scope coc --arms XR --draws 1 --tag heldout-coc
  ```
  A run is one invocation. The runner refuses to start while an earlier partial file for its tag exists.
- **Grading, offline:** `npx tsx scripts/realism/xref-round-report.ts --tag main`, and likewise with `--tag heldout-coc` and `--tag smoke`. The report decides only a full two-arm run on all 63 committed questions, each graded once, with 3 draws (or 2), that did not stop. It refuses a question list that repeats an id.
- **The agent-level wiring** the round first measured is at commit `11bd1cf`. It is not on this branch.

## 9. Corrections after review (2026-12-14)

An independent review of the first version of these results found errors and overstatements. The pre-registration is unchanged, and the corrections are listed here.

1. **Required-section coverage was counted against the wrong labels.**
   - **What was wrong.** The runner saved `first_shown_hit` and `first_linked_hit`, and the report summed them. They were computed against each question's committed `expected` labels on the real agreements, and against the accepted set on held-out. They should have used the key used for grading.
   - **The fix.** The report now recomputes coverage from the saved section ids and the key's required sections, on graded positives only (sections 3.3 and 4).
   - **Corrected (b).** Linked sections held a required section on 3 questions (9 draws). The earlier text said 4 questions: C01 ROFR, C02 ROFR, C05 assignment and C12. The three disputed questions among those have no required section in the settled key.
   - **Corrected (c).** 2 positives, one of them new coverage. The earlier text said 5 records.
   - **Records.** The raw run files are unchanged, and the saved fields are kept. The runner's comment now says what they measure.
2. **The agent wiring was withdrawn** (section 6).
3. **The report's verdict is guarded.**
   - It gives the registered classification only for a full two-arm run on all 63 committed questions, with at least 2 draws, that did not stop. A held-out run, an `--only` subset, a 1-draw run or a stopped run is reported, not decided. A stopped run keeps only its complete questions, as the stopping rule says. Section 10 tightens this.
   - It says "recommend-on candidate" only when the offline synthetic measure has passed for the same number of linked sections.
4. **Measure (a) now requires each section's whole text** under its own id (section 2).
5. **Secondary reporting is complete except one measure.** The summaries now carry every measure per draw, and say which denominator each count uses (section 3.1). The count of cited search-appended links is unavailable (section 7).
6. **Claims are narrowed.**
   - The claim that the change is "safe by construction" is removed.
   - "No clear win" is the registered classification for this round, not a finding about the method in general.
   - The attribution on the changed questions is narrowed to first-message links (section 3.3).
   - The comparison with the miss analysis now sets per-draw counts against per-draw counts.
   - The cost ratio is per graded question: 1.20×, or 1.18× over all 63.
7. **Provenance.**
   - The paid run files record `16bc518…-dirty`: the commit when each file was written, with uncommitted changes in the tree that the file does not list.
   - The real-rules corpus is not hash-checked on load. The held-out corpus is, against `FROZEN.sha256`.
   - No prompt bytes or hashes were saved. Section 6 reproduces the prompts from the corpus instead.
   - The runner now records the commit at start, the sha256 of each corpus file, the sha256 of each record's first request and the guard's estimate.
8. **Policy text is untrusted input.**
   - Linked sections are policy text. They are placed in the prompt the same way as keyword hits, and marked as supporting text added by code.
   - Following links adds more of that text, not a new kind of input.
   - The harness still checks every citation's quote against the policy.

## 10. Corrections after the second review (2026-12-15)

A second independent review of the corrected branch found two gaps in the offline checks and a hazard in the runner. None of them changes a committed result. No model call was made, and no raw record, ledger or `synthetic.json` changed. In the summaries, only the wording changed: one label per arm, a new `null` field per arm, and the held-out note.

1. **A repeated question id could produce a false verdict.**
   - **What was wrong.** The report checked the count and membership of the run's question list, but not that its ids were distinct. A copy of the main run lacked 3 questions. Listing E11 ROFR two more times and E10 ROFR once more made it 63 entries again. The paired test then counted those questions more than once: 53 pairs, p = 0.0078, "recommend-on candidate". The same 60 questions listed once are correctly not decided.
   - **The fix.**
     - The report refuses a question list that repeats an id, before any statistic.
     - It compares the distinct graded questions with the committed ones in both directions.
     - It checks that each arm has its distinct positive and "none" questions times the draws.
     - It decides only 3 draws, or 2 under the re-pricing rule. A 2-draw decision carries a note that the report does not check the re-pricing.
   - **Tests.** The reviewer's case on the recorded main run, an unknown id in place of a committed one, and 2, 4 and 2.5 draws.
2. **The offline synthetic check could pass a comparison it skipped.**
   - **What was wrong.** With `synthetic.json` missing, or without a split, the script still wrote `passes: true`. The report took any truthy `passes`, such as the string `"false"`, and treated two missing link counts as equal.
   - **The fix.**
     - A missing archive, another schema or link count, or a missing split is now a failure.
     - The script also compares linked sections, missing text and the per-check counts (section 2).
     - A full run first replaces the result with a failing one, so a run that dies leaves no earlier pass behind.
     - The report requires the expected schema, `passes` exactly `true`, no problems, both splits and the registered 2 linked sections, in both the run and the synthetic result.
   - **Tests.** A missing archive and a missing split, run through the script's own comparison; malformed pass values. A test also recomputes both splits and checks they equal the committed `synthetic-offline.json`.
3. **A resumed run could mix answers from different code or inputs.**
   - **What was wrong.** `--resume` reloaded a partial file without checking what produced it, and gave the whole file the new start commit and input hashes. The input hashes were also computed by reading the files again after loading. Separately, the count of cited links switched to first-message-only for every record once one record lacked `searched_linked`.
   - **The fix.**
     - `--resume` is removed: a run is one invocation, and the runner refuses to start while an earlier partial file for its tag exists. A resume that checks the earlier run's code, model and inputs was not built. A later round that needs to resume should add one.
     - The corpus files are hashed before and after loading, and a change in between stops the run before any spend.
     - The report counts first-message citations from the faithful citations and `first_linked` on every record. It gives the count with search-appended links separately, only when every record lists them.
     - New records keep the guard's estimate for each call (`guard_worst_case_usd_by_turn`), as well as the sum.
   - **Tests.** A mixed-format copy of the main run, and old- and new-format partial files.
   - **The archive.** On all 458 paid records, the new first-message count equals the saved `cited_linked`.
4. **Claims are tightened** (sections 2, 3.1, 3.3, 4, 6 and 9):
   - the §3.2/§3.3 claim now covers the deadline and watch checks only;
   - "every search" now names the first retrieval and the search tool, and says what the second look does;
   - the E11 summary difference is a term, not only wording;
   - matching reconstructions are not called the bytes sent;
   - the "all 63" cost row is named as an exception to its denominator;
   - the completeness claim names the unavailable measure.
