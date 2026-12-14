# Cross-reference round: results

Run on 2026-12-14 against its pre-registration, `xref-round-prereg.md`, committed in `16bc518` before any model call of the round. The change itself is in `11bd1cf`, behind a flag that is off by default. Records are in `eval/realism/xref-round/`.

## Summary

- **The change.** With the flag on, every issuer-rule search keeps its keyword hits exactly as they are and appends up to 2 sections those hits refer to, or whose defined terms they use, as supporting text. Nothing is reranked or removed. The flag is off by default and stays off.
- **(a) Synthetic plan checks.** The flag loses no deciding section and changes no keyword hit, on either split. It adds 7 deciding sections, all §7.1 on closing-documents checks:
  - dev: 107 → 109 of 109;
  - visible-test: 340 → 345 of 345.

  The §3.3/§3.2 pair needed no help: the plan step's keyword search already delivers both on every ROFR check.
- **(b) The 63 real-agreement questions, settled key: no clear win** under the pre-registered rule.
  - **Terms complete:** 100 of 159 positive draws with the flag on, 96 of 159 with it off. The exact sign-flip p is 0.55: 8 questions differ, 5 one way and 3 the other.
  - **Citations:** settled strict 158 of 159 in both arms.
  - **Every guard holds:** correct "none" 15 of 15 in both arms, 0 unfaithful citations in both, off-label 4 against 6.
  - **Cost:** 1.20 times as much per question.
- **(c) Held-out change of control, frozen key.** Only the flag-on arm fit the budget, so this is descriptive, against the router round's recorded control:
  - terms complete 26 of 51, against 24, 25 and 24 in the control's three recorded draws;
  - strict 48 of 51 (control: 47, 48, 47);
  - correct "none" 20 of 20 (control: 20, 19, 20).
- **Spend:** US$7.94 of the US$10 cap.
- **Recommendation:** leave the flag off. It is safe by construction and the guards hold, but it shows no answer gain this round can detect, and it costs about 20% more per question. The code and records stay in, so a later round can turn it on without new plumbing.

## 1. What was measured

The pre-registration has the full protocol. In short:

- **(a)** runs the agent with the flag off (`proto-b`) and on (`proto-b-xref`) up to its first model request, on all 40 dev and visible-test deals, with no model call. It counts the deciding sections each plan check delivers.
- **(b)** runs the citation harness on the 63 committed real-agreement questions, 3 draws per arm, interleaved:
  - **C0** is the Deal Monitor agent's citation step today;
  - **XR** is C0 with the flag on.
  - Grading uses the settled key (strict and clause-level citations) and the rubric-v1.3 prose terms. The primary measure is terms complete on the 53 graded positives, with an exact two-sided sign-flip test.
- **(c)** runs XR on the 72 held-out change-of-control questions under the frozen key, at the tier the remaining budget allowed.

## 2. (a) Synthetic plan checks ($0)

| Split | Deciding sections, flag off | Flag on | Gained | Lost | Checks with links | First message, mean characters (off → on) | Whole first request (off → on) |
|---|---|---|---|---|---|---|---|
| dev | 107 / 109 | **109 / 109** | 2 | 0 | 34 / 39 | 14,680 → 15,942 (+8.6%) | 33,463 → 34,741 (+3.8%) |
| visible-test | 340 / 345 | **345 / 345** | 5 | 0 | 108 / 125 | 15,543 → 16,792 (+8.0%) | 34,350 → 35,611 (+3.7%) |

- **Passes** (section 4.1): on every check of both splits, the keyword hits are identical with the flag off and on, and no deciding section is lost. The script stops otherwise.
- **Every gain is §7.1 on a `closing_docs_issuer` check:** D-006 and D-008 (dev), D-010, D-013, D-015, D-028 and D-037 (visible-test). Keyword search returns §6.3, which refers to §7.1 to §7.4, and the flag appends §7.1. Every linked section's text is in the message.
- **The §3.3/§3.2 case.** On the ROFR checks, the plan step asks for max(3, deciding sections) hits. That is 4 for `rofr_deadline_record`, and keyword search returns §3.3 and §3.2 together on every deal. The reranker's failure was dropping §3.3 from that list. Following links cannot drop anything, but here it had nothing to add.
- **Sensitivity at the search tool's default top 3** (what the model's own searches get), reported only: dev 89 → 91 of 109, visible-test 284 → 289 of 345. The gains are the same §7.1 sections. What top 3 misses is §2.2 on the deadline check and §6.4 on the restrictions check, and neither is linked from the hits.
- **Prompt size.** The flag adds about 1,250 characters to the agent's first message (max 1,774), about 4% of the whole first request with its system prompt and tools.

## 3. (b) The 63 real-agreement questions (primary)

### 3.1 Measures

The 58 graded questions × 3 draws; the 5 scope-disputed questions are reported in section 3.4.

| | C0 (flag off) | XR (flag on) |
|---|---|---|
| **Terms complete, of 159 positive draws** | 96 | **100** |
| per draw | 30, 32, 34 | 34, 33, 33 |
| Terms stated, of 531 | 445 | 449 |
| Settled strict found-and-cited, of 159 | 158 | 158 |
| Clause-level, of 159 | 159 | 158 |
| Correct "none", of 15 | 15 | 15 |
| Off-label citations (faithful, outside the key's accepted set) | 6 | 4 |
| Unfaithful citations in final answers | 0 | 0 |
| Terms undecided (no judge call) | 0 | 0 |
| Cost per question | $0.01323 | $0.01587 (**1.20×**) |
| Cost per question, all 63 with the disputed | $0.01541 | $0.01817 (1.18×) |
| Input tokens per question (all 189 draws) | 7,314 | 8,655 (+18%) |
| First message, mean characters | 6,124 | 8,681 (+42%) |
| p50 / p95 latency | 2.4 s / 5.2 s | 2.5 s / 5.4 s |
| Turns / searches / none checks / retries | 248 / 44 / 15 / 13 | 238 / 43 / 15 / 6 |
| Malformed answers / missing answers | 0 / 0 | 0 / 0 |

**By kind** (positive draws):

| Kind | Terms complete, C0 | XR | Strict, C0 | XR |
|---|---|---|---|---|
| ROFR (22 positives) | 31 / 66 | 37 / 66 | 66 | 66 |
| Assignment (16) | 36 / 48 | 35 / 48 | 47 | 48 |
| Change of control (9) | 14 / 27 | 13 / 27 | 27 | 26 |
| Co-sale (6) | 15 / 18 | 15 / 18 | 18 | 18 |

For comparison only, the miss analysis's three recorded C0 draws on the same questions and harness scored 33, 33 and 37 complete (103 of 159) and 158 strict. XR's 100 lies inside the control's own spread across six draws, 30 to 37.

### 3.2 Tests and the decision rule

| Condition (pre-registration section 5) | Result | Holds |
|---|---|---|
| 1. Primary: XR ahead on terms complete, sign-flip p < 0.05 | Σd = +4 over 8 questions that differ (5 XR, 3 C0); **p = 0.55**; sign test p = 0.73 | **no** |
| 2. No citation loss on settled strict | Σd = 0 (1 question each way), p = 1.00 | yes |
| 3. Correct "none" at least C0's − 1 | 15 vs 15 | yes |
| 4. Unfaithful citations at most C0's + 3 | 0 vs 0 | yes |
| 5. Off-label citations at most C0's + 5 | 4 vs 6 | yes |
| 6. Cost at most 1.5 × C0's | 1.20× | yes |

**Verdict: no clear win.** The primary fails, and conditions 2 to 6 hold, so this is not harm.

### 3.3 What the linked sections did (post hoc, description)

- **How often links appear.** 171 of XR's 189 first messages carried linked sections, 318 in all. A further 91 were appended to the model's own searches.
- **First-message linked sections rarely hold a required section.** A first-message linked section was one the key requires on only 4 questions: C01 ROFR, C02 ROFR and C05 assignment, all scope-disputed, and C12 change of control. On C12 the first message's hits already held a required section.
- **First-message linked sections were rarely cited.** These counts cover only sections linked in the first message, because this round's records do not list which sections were appended to searches. On graded positives, XR cited a first-message linked section on two questions:
  - C12 change of control: Article XVIII, accepted, in all 3 draws. It passes strict in both arms, because C0 cited XVIII/p3 and XXVII/p8.
  - C15 change of control: §7.3, off-label, in 1 draw.
- **The shifts are not first-message linked text.** None of XR's answers on the 8 questions whose terms-complete count differs cites a section linked in the first message. Some of them cite sections that were neither shown nor linked in the first message (for example on C01 change of control and C06 ROFR), and these may have been appended to a search, so this does not rule out search-appended links:
  - XR ahead: C06 ROFR +1, C11 assignment +1, E10 ROFR +2, E11 ROFR +3, E12 ROFR +1;
  - C0 ahead: C01 change of control −1, C13 assignment −2, E06 ROFR −1.

  In the pairs read (draw 1 of E10 ROFR, E11 ROFR and C13 assignment), both arms cite the same sections. The summaries differ only in wording, such as whether a closing deadline is mentioned. This reading was done after the results and is not a test.

### 3.4 Scope-disputed questions (reported apart, in no test)

- C01 ROFR, C03 change of control and C05 assignment: "none" in all 6 draws of both arms.
- C08 ROFR: §3.5 in all 6 draws (XR adds §3.5/p2 once).
- C02 ROFR: C0 cited §6.2 with §7.1 or Article 6. XR cited §6.2 with §2.3 in all 3 draws, and §2.3 was a linked section that its yes-reading lists.

## 4. (c) Held-out change-of-control questions

- **Tier.** After (b) the round had spent $6.47. Tier 1 (both arms, 1 draw) was priced at $3.36, over the $3.23 limit (section 6). So tier 2 ran: XR only, 1 draw, on the 72 questions.
- **Comparison.** It is set beside the router round's three recorded C0 draws on the same questions (`eval/realism/router-round/cite-main.json`). That control is not concurrent. Its first messages are byte-identical to this runner's C0, checked before the pre-registration.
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

- **Links.** 54 of 72 first messages carried linked sections (88 in all), and 53 more were appended to searches. A first-message linked section was a required one in 5 records, and one was cited in 3. That count covers first-message links only, because the records do not list which sections were appended to searches.
- **Reading.** One draw against three recorded ones, with no test, so this is consistent with (b) and adds no evidence of a gain. As pre-registered, (c) does not change the verdict.

## 5. Cost, prompt size and spend

| Run | Calls | Spend |
|---|---|---|
| Smoke (4 questions × 2 arms × 1 draw; not measured) | 14 | $0.1252 |
| (b) 63 questions × 2 arms × 3 draws | 571 | $6.3457 |
| (c) 72 questions × XR × 1 draw | 130 | $1.4701 |
| **Round total** | **715** | **$7.9410 of $10** |

- **Ledgers.** The round ledger is `eval/realism/xref-round/ledger.jsonl`, with one line per call. The shared spend ledger (`eval/realism/xref-round/shared-ledger.json`) holds three reservations in the local D1 file of the top-level `DB` binding, settled at $7.940961 in all, which matches the round ledger.
  - This sandbox refuses local port binding, so the reservations went through node:sqlite.
  - The runner checked that the file is the `DB` binding's and not `SANDBOX_DB`'s before reserving.
- **Not touched:** remote D1, KV, secrets, the deployed demo, and the live and sandbox modes.
- **Prompt size,** flag on vs off:
  - the agent's first message: +1,250 characters, about +8%, or +4% of the whole request;
  - the citation harness's first message: +42% on the committed agreements and +36% on held-out change of control;
  - input tokens per question: +18% and +10%.

## 6. Flag off: unchanged, and how that was shown

- **`test/xref.test.ts`.** It pins the agent's first request on all 40 dev and visible-test deals to sha256 `fcbf0974…79b8`, the hash on main `ef72ad3` before any edit. With the flag on, the test checks three things:
  - removing the added plan lines and the "Linked policy clauses" section gives back the flag-off message byte for byte;
  - the system prompt and tools are identical;
  - every linked section is at most 2 per check, never one of the check's own hits, and quoted verbatim.

  It also checks the links against the link table's `oneHop`, row for row, on every synthetic policy and every plan query.
- **The fingerprint before and after,** for `proto-b`, `proto-b-nohints` and `proto-b-mock`. It covers first requests, configuration hash, and every tool call's name, arguments and result size, and all three are identical to `ef72ad3`'s:
  - `proto-b`: first requests `fcbf0974…`, configuration `25e2ae3c…`, 444 tool calls;
  - `proto-b-nohints`: `fb51cdec…`;
  - `proto-b-mock`: `3d7e1d82…`.

  The existing tests that pin the system prompt, plan and prompt hashes (`test/proto-b.test.ts`) pass unchanged.
- **`scripts/replay-first-requests.ts`** exits 0 on the agent's four recorded b-v4 runs: dev `run-20261129T020019-809bad`, and visible-test `…020312-d5400a`, `…021151-184a84` and `…022041-80a548`. Configuration hash, plan events and every tool call before the first model call match the recorded bundles.
- **`npm run b:parity`** needs local port binding, which this sandbox refuses, so it was not run. Its Node side, the first requests, is the fingerprint above.
- **`npm run check` passes:** typecheck, tests, seed check and canary check.
- **No recorded run, score, scorecard or replay page is regenerated.** This change adds files under `eval/realism/xref-round/` and changes none elsewhere under `eval/`.

## 7. Departures and things to know

- **Added after the pre-registration commit, before or beside the runs.** None of these changes an arm, a measure or a grade:
  - the report's `--dir` option;
  - the tier-2 table that grades the router round's recorded C0 beside XR;
  - a test that the round's cap can only be lowered;
  - co-sale in the report's by-kind table: the router round's kinds had none, and the committed set has 6 co-sale positives.
- **(c) ran at tier 2,** as the pre-registered pricing rule required.
- **No judge calls.** No term was undecided in any graded record, so none counted as not stated by default.

## 8. Reproduce

- `npx tsx scripts/realism/xref-round-synthetic.ts` gives (a), with no model call.
- The paid runs:
  ```
  CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/xref-round-cite.ts --only REAL-C01-assignment,REAL-C01-change_of_control,REAL-C03-rofr,REAL-C14-rofr --draws 1 --tag smoke
  CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/xref-round-cite.ts --draws 3 --tag main
  CLARITY_REALISM_CORPUS=heldout CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/xref-round-cite.ts --split AB --scope coc --arms XR --draws 1 --tag heldout-coc
  ```
- `npx tsx scripts/realism/xref-round-report.ts --tag main` (and `--tag heldout-coc`, `--tag smoke`) grades offline.
- To run the agent itself with the flag on: `npm run agent -- --prototype proto-b-xref --split dev`. That makes paid calls and was not run in this round.
