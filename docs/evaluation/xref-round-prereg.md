# Cross-reference round: pre-registration

Written and committed before any model call of this round, and before the synthetic measure (a) has run on visible-test. Base: main `ef72ad3`. The change itself, behind a flag that is off by default, its tests and the round's scripts are in the commit before this one (`11bd1cf`). The only things run before it were these, none with a model call:

- the flag-off checks (section 7);
- the synthetic measure on the dev split only, the one split the author's rules allow tuning on (section 4.1);
- the size of the real agreements' first messages with and without the flag, for pricing (section 6). This counted linked sections and characters only. No answer and no key was read.

## 1. Why this round

This is improvement (4) of the author's ranked list for the Deal Monitor agent: follow clause cross-references instead of reranking.

The retrieval round's Haiku reranker failed by dropping the deciding §3.3 that keyword search delivers (`router-round.md`, synthetic gate). §3.3 uses "Company ROFR Period", a term defined in §3.2. The clause index already records these links: "uses a term defined in" and "refers to" edges, code-built and quote-checked (`src/graph/extract.ts`, `src/graph/link-table.ts`). The review queue shows them as "Related:".

The change uses those links additively. Keyword search's results stay exactly as they are, and code appends a small fixed number of linked sections after them as supporting text. Nothing is reranked or removed.

The graph experiment's rounds 1 and 2 found that one hop from the top 3 equals a same-size keyword list on hit@k (`graph-experiment.md`). That measured retrieval only. This round measures what the model then answers, and how much it costs.

## 2. The change, frozen

- **Flag.** `RetrievalConfig.xref` (`src/prototypes/proto-b/tools.ts`), the most linked sections to append per search. Absent or 0 means off, and that is the default: `proto-b` and the Worker's live agent (`liveB`) do not set it. The flag-on configuration is registered as `proto-b-xref` (system `B-xref`) with `xref = XREF_MAX = 2`.
- **What is followed** (`src/prototypes/proto-b/xref.ts`). The two link kinds the spec names, from the search's hits in the deal issuer's own policy:
  - a hit **refers to** a section ("Section 3.2", or a group reference such as "Section 3", one link per child);
  - a hit **uses a term defined in** a section.

  The rows and their order are exactly the link table's one-hop rows of those two kinds (`oneHop`): refers before definition, then by the hit's rank, then by section. A test checks this row for row on every synthetic policy. Rows are computed in code from the policy, so Node and the Worker need no link table. A section already among the hits is never appended, and each section is appended at most once. The first 2 are kept.
- **Where they appear.**
  - In the search tool's result, after the hits, under the line "Linked sections (supporting text added by code: a section above refers to each one, or uses a term it defines):". Each block's first line says why the section is there, for example "(linked: section 3.3 uses a term defined here)".
  - In the plan step, linked sections are kept apart from the hits. The plan's "retrieved by the plan step" line and the "Retrieved policy clauses" section are unchanged. A new plan line, "linked from those by a cross-reference or a defined term", lists them. Their text goes in a new "Linked policy clauses" section after the retrieved clauses, unless a search already retrieved them.
- **Unchanged with the flag on:** the system prompt, tools, plan, verifier, budget and model. The hits of every search keep their order and text.

## 3. Hypotheses

- **H1 (primary, real agreements).** With the flag on, the answer's summary states every graded term on more draws than with it off, paired by question. A definition can carry the length or trigger of a period that the operative clause names only by its defined term.
- **H2 (synthetic retrieval).** On the agent's own synthetic plan checks, the flag delivers every deciding section that keyword search delivers, with no loss, and adds some.
- **H3 (guards).** The flag loses no citations, does not turn correct "none" answers into invented ones, adds no false or off-label citations beyond small margins, and costs at most 1.5 times as much per question.
- **H0 (expected).**
  - Citations are near ceiling (52 or 53 of 53 on the settled key in every recorded draw), so they cannot rise.
  - On dev, keyword search already delivers §3.2 beside §3.3 on every ROFR plan check, because the plan step asks for max(3, deciding sections) hits. The synthetic gain should be small.
  - On terms, a gain under about 15 points per draw is not detectable at this size (section 4.2, power).

## 4. Measures and test sets

### 4.1 (a) Synthetic plan checks: deciding sections delivered, flag off vs on ($0)

- **Script:** `scripts/realism/xref-round-synthetic.ts`.
  - It runs the agent (`proto-b` and `proto-b-xref`) on every dev and visible-test deal up to its first model request, with a client that ends each turn at once, as `scripts/replay-first-requests.ts` does. It then reads the plan lines of that request.
  - A **deciding section** is one the plan names as usually deciding its check (`PlanCheck.policy_sections`), on every check with a policy query: the router round's synthetic gate.
  - The section is **delivered** if the check's plan lines list it as retrieved (off and on) or as linked (on), and its text is in the message.
- **Reported, per split:**
  - deciding sections delivered off and on;
  - gained and lost, each listed;
  - by check;
  - checks with links;
  - first-message and whole-request characters, flag off vs on.

  The script stops if any check's keyword hits differ between off and on, or if off shows a linked section.
- **Sensitivity (reported only):** the same count when each check's query gets the search tool's default top 3, which is what the model's own searches get.
- **Dev, already seen** (allowed for tuning; `XREF_MAX` was not changed after it):
  - plan step: 107 of 109 off, 109 on, gained §7.1 on two closing-documents checks, lost 0;
  - top-3 sensitivity: 89 off, 91 on;
  - 34 of 39 checks get links;
  - first message mean 14,680 → 15,942 characters.
- **Passes** if, on both splits, every check's hits are identical off and on, and no deciding section is lost.

### 4.2 (b) The 63 real-agreement questions under the settled key (primary)

- **Runner:** `scripts/realism/xref-round-cite.ts`, a trimmed copy of the router round's citation runner.
  - **C0** is that round's control: the Deal Monitor agent's citation step today. It has the keyword top 3 for the kind's fixed query in the first message, the search tool, the none check, the verifier with address hints and one retry. It uses `claude-sonnet-5-5` at effort medium, `max_tokens` 8,000, and the `rr-v2` rules, checked byte for byte at start-up. The turn budget is 4, plus 1 after a retry and 1 after a none check.
  - C0's first message is byte-identical to the router round's recorded C0 on all 72 held-out change-of-control questions. This was checked before this commit, against `eval/realism/router-round/cite-main.json`, with no model call.
  - **XR** is C0 with the flag on. The first message and every search result append up to 2 linked sections, rendered by the agent's own `renderHits`. Nothing else differs.
- **Population.** All 63 questions, from `$CLARITY_REALISM_DIR/real-rules/` (policies `ef9dc9a2…`, questions `b74eb79d…`, the files every earlier real-rules round used):
  - **the 53 settled positives** (primary);
  - **the 5 settled "none"** questions;
  - **the 5 scope-disputed** questions, run and reported apart, in no test.
- **Draws.** 3 per arm, interleaved within a question in a rotating order (C0, XR; XR, C0; C0, XR), grouped by agreement.
- **Grading** (`scripts/realism/xref-round-report.ts`, which reuses the router round's `gradeRecords`):
  - settled strict and clause-level citations (`real-rules-settled-key-v1.json`, `checkKey` must pass);
  - rubric-v1.3 prose terms (`real-rules-rubric-v1.json`, `gradeProse`).

  Terms code cannot decide use only verdicts already in `eval/realism/rubric/judge-cache.json`. No judge call is made in this round. A term still undecided counts as not stated in both arms and is listed apart. Every saved real-rules draw so far had 0 or 1 such term.
- **Primary: terms complete.**
  - For each graded positive, k_XR and k_C0 are the number of draws of 3 whose summary states every graded term, and d = k_XR − k_C0.
  - The test is the **exact two-sided sign-flip test** on d over the 53 positives, at α = 0.05 (`signFlipExact`).
  - Power, from the router round's simulation (`eval/realism/router-round/power.json`, 51 questions × 3 draws): about 0.39 for +10 points per draw, 0.68 for +15 and 0.85 for +20.
- **Secondary, reported:**
  - settled strict and clause-level found-and-cited (same test);
  - correct "none" (5 × 3);
  - off-label citations: faithful citations, on positives, of a section outside the key's accepted set;
  - unfaithful citations in final answers;
  - terms stated;
  - all of the above by kind and per draw;
  - how often the first message has links, and how often a linked section is one the key requires;
  - how often a linked section is cited;
  - cost per question, input tokens per question, first-message characters, p50 and p95 latency, turns, searches, none checks, retries, malformed answers and missing answers.

  The miss analysis's three recorded C0 draws (same harness) are reported beside the fresh C0 as a consistency check only.

### 4.3 (c) Held-out change-of-control questions under the frozen key (only if budget remains)

- **Population:** the 72 change-of-control questions of held-out splits A and B (`population(loadKey(), "coc")`): 51 positives, 20 "none" and 1 disputed. They are graded with the frozen key and the held-out rubric (`eval/realism/heldout/key.json`, `rubric.json`), using the router round's cached judge verdicts only.
- **Tiers, chosen after (b) from the remaining budget** (section 6):
  1. If it fits, **C0 and XR, 1 draw each**, run fresh. Same tests as (b), on the 51 positives, reported as secondary evidence.
  2. Otherwise, if it fits, **XR only, 1 draw**. It is compared descriptively with the router round's three recorded C0 draws on these questions, whose first messages this runner reproduces byte for byte. There is no test, and the control is not concurrent, which the report states.
  3. Otherwise (c) does not run, and the report says so.
- (c) never changes the verdict of (b).

## 5. Decision rule (on (b))

The flag is a **recommend-on candidate** only if all of these hold:

1. **Primary.** XR is ahead on terms complete over the 53 positives, exact sign-flip p < 0.05.
2. **No citation loss.** On settled strict over the 53 positives, C0 is not ahead with sign-flip p < 0.05.
3. **No invented answers.** Over the 5 "none" × 3 draws, XR's correct "none" count is at least C0's minus 1.
4. **No new false citations.** XR's unfaithful citations in final answers are at most C0's plus 3.
5. **No new off-label citations.** XR's off-label citations on positives are at most C0's plus 5. Linked sections are mostly definitions, and the rules say not to cite definitions.
6. **Cost.** XR's cost per question is at most 1.5 times C0's.

**Verdicts:**
- **Recommend-on candidate:** all six hold.
- **Harm:** any of 2 to 6 fails, whatever the primary.
- **No clear win:** 1 fails and 2 to 6 hold.

In every case the flag stays off in this change. Turning it on in the Deal Monitor agent, or in the demo, is the author's decision. A recommend-on candidate also needs (a) to pass.

## 6. Spend and guard

- **Cap: US$10 for all model calls of this round**: the smoke run, (b) and (c). Measure (a) makes none. `XREF_CAP_USD` can only lower the cap.
- **The round's guard** is the router round's (`router-round-lib.ts`), called with this round's cap:
  - before each call, the round's spend so far plus the call's worst case must stay within $10, or the run stops before sending;
  - calls run one at a time, and one invocation at a time holds the round;
  - a ledger line that does not parse stops the round.

  The round ledger is `$CLARITY_REALISM_DIR/ledger.jsonl` in a data folder of its own outside the repo. It is copied into `eval/realism/xref-round/` at the end.
- **The shared spend ledger.** Each paid invocation reserves the round's remaining headroom in this checkout's local D1 `spend_ledger`, through node:sqlite, and settles at what it spent. This sandbox refuses local port binding, so wrangler's local proxy cannot run. The file is the top-level `DB` binding's, found by that binding's `database_id` (`localD1File`). The runner also checks that it is not `SANDBOX_DB`'s file before it reserves. The reservation and settlement rows are copied into `eval/realism/xref-round/` at the end. December's rows there total about $5.83, and the local monthly cap is $25, so no cap is raised. Nothing touches the remote D1, KV, secrets or the deployed demo.
- **Expected cost.** From the miss analysis's C0 cost per question ($0.016) and the first-message growth measured on the corpus: 57 of 63 first messages get links, about +2,560 characters. Estimates:
  - XR: about $0.019 per question;
  - smoke run: about $0.15;
  - (b): about $6.6;
  - (c) tier 1: about $2.9; tier 2: about $1.6.
- **Re-pricing.**
  - **Smoke run:** REAL-C01-assignment, REAL-C01-change_of_control, REAL-C03-rofr and REAL-C14-rofr (a "none"), × C0 and XR × 1 draw. It checks the harness and grading end to end and is never measured.
  - **(b)** is priced from the smoke records' mean cost per question per arm × 63 × 3 × 1.15. If that exceeds $10 less the spend so far less $0.50, (b) runs 2 draws instead of 3, under the same rule.
  - **(c)** tier 1 or 2 runs only if its price exceeds neither limit:
    - the price is (b)'s measured mean cost per change-of-control question per arm, times 72 questions, times 1.15;
    - the limit is $10 less the spend so far less $0.30.
- **Stopping rule.** If the guard stops a run, the analysis keeps only questions with every draw of both arms (`completeSets`), and says so.

## 7. Flag off: unchanged, and how that is shown

With the flag off, the agent must behave exactly as on main `ef72ad3`. This is checked by:

- **`test/xref.test.ts`.** The agent's first request on all 40 dev and visible-test deals hashes to main's: sha256 `fcbf0974…`, computed on `ef72ad3` before any edit. With the flag on, removing the added plan lines and the "Linked policy clauses" section gives back the flag-off message exactly, and the system prompt and tools are byte-identical.
- **The existing tests,** which pin the system prompt, plan and prompt hashes (`test/proto-b.test.ts`).
- **The same first-request fingerprint** for `proto-b`, `proto-b-nohints` and `proto-b-mock`, before and after: first requests, config hash, and every tool call's name, arguments and result size.
- **`scripts/replay-first-requests.ts`** on the agent's four recorded b-v4 runs (dev `run-20261129T020019-809bad`, visible-test `…020312-d5400a`, `…021151-184a84`, `…022041-80a548`). Each must exit 0: same configuration hash, plan events and tool calls before the first model call. `npm run b:parity` needs local port binding, which this sandbox refuses. Its Node side, the first requests, is the fingerprint above.
- **`npm run check`**, including the seed and canary checks.

Recorded runs, scores, scorecards and replay pages are not regenerated.

## 8. Procedure, in this order

1. Commit the change, its tests, the round's scripts and this file.
2. Run (a) on both splits.
3. Run the smoke round, then re-price.
4. Run (b) and grade it.
5. Run (c), at the tier the budget allows.
6. Write `docs/evaluation/xref-round.md` with the flag-on vs flag-off numbers, counts, cost and prompt size, and copy the round ledger into `eval/realism/xref-round/`.

A harness fault found in the smoke run is fixed and the smoke run repeated. Any fix that changes an arm is recorded here as an amendment and committed before (b).

## 9. What this round cannot show

- **The whole agent on synthetic deals with a real model.** Measure (a) is retrieval only. The paid runs use the citation harness on real agreements, not the deal agent's full loop.
- **Small effects.** The power figures above mean a null result rules out only large gains.
- **Other link kinds** (parent, child, adjacent parts, amendments), **another number of linked sections**, or **following links more than one hop**. These are not tested.
