# Miss analysis: why B missed 6 of 58, and what 58/58 would take

Run on 2026-12-11 (UTC) on main `9613d22` plus the retrieval round's commits (`retrieval-round.md`). Model spend: **$6.498 of the $10 cap** (`claude-sonnet-5-5`, 640 ledger lines, guard cap $9.50). B, the committed labels and every scorecard are unchanged. An independent review of the round's records followed. Its corrections are written into this page, and section 6 lists them.

## 0. Answer

**The six misses of the retrieval round's control (C0) have mixed causes.** None of the six is plainly B misreading evidence it was shown, but neither keyword search nor the labels explain them alone:

| Miss | Half | Cause |
|---|---|---|
| C01 ROFR (Transphorm JV) | tune | **Scope mismatch.** The agreement has puts, calls and a consent rule, but no right of first refusal, offer or negotiation on a transfer. CUAD's category covers them; Clarity's question does not. B says "none" |
| C05 assignment (Neon amendment) | tune | **Scope mismatch**, with a document caveat. The single CUAD span voids a sale that breaks the ROFR; it is not a rule on assigning the agreement. The base agreement is not in the text, so whether it can be assigned is unknown. B says "none" |
| C07 change of control (Burger King franchise) | **test** | **The citation key omits directly relevant provisions.** B cites 15.4.1 and 15.5.1; the label holds 15.4.4 and 15.5. B's core answer is supported, though it compresses the ownership qualifier and the start of the 20-day window |
| C11 change of control (PF Hospitality franchise) | tune | **The citation key omits directly relevant provisions.** B cites index 13 (the agreement's 14.1 to 14.3, including transfers that change control); the label holds two control-arrangement sentences, which should stay. B's answer leaves out voting arrangements and 14.7's consequences |
| C03 change of control (Moelis alliance) | tune | **A disputed trigger and a retrieval miss.** The label is a termination right when SMBC's unit-holders dispose of their Moelis interests. It ranks 39th, outside BM25's top 20, so C0 never saw it. A1 had it in view and said "none" |
| C05 change of control (Neon amendment) | tune | **Citation counting and an incomplete answer.** B cites the label and two other sections, so the strict rule refuses it. B also omits the sole-ownership covenant that answers the stock prong |

- **Five of the six are stable.** All but C05 change of control were missed in all 8 recorded draws of the citation step (stages s0 to s3, and the retrieval round's C0, A1, A2 and P2), A1 with the whole agreement included. **The sixth is a rotating slot:** each draw also misses one to four of a band of seven questions that pass in 3 to 7 draws of 8.
- **The change-of-control question invites the disagreement.** It asks what happens on "a change of control, merger, or sale of all or substantially all of its assets or stock". That reaches consent, first-refusal and assignment clauses that CUAD files under other categories. "Sale of … its stock" can also mean a party selling stock it holds (the C03 reading).
- **Label proposals exist but are not blind** (section 2.5). They were written after reading B's answers. Under them, the round's C0 draw scores 55 of 56 positives, or 54 of 56 without two debatable edits. These are citation sensitivities. They do not show that B's answers were right, and no label has been changed.

**Part 2.** Two pre-registered changes were tested.
- **Contextual headings (X2)** changed no hit@1/3/5 on either half and no synthetic deciding section, at no model cost. Gate not passed.
- **A citation-discipline rule (D1)**, 3 draws × 63 questions × 2 arms ($5.94), scored 78 against C0's 77 on the test half and 152 against 153 on all 58. It cut off-label citations by 62%. It also lost E03 ROFR in all three draws, by citing a different form of the refusal right with a different share scope. The pre-registered verdict is **drop**, and D1 is dropped.

**Re-scored on 2026-12-11 under the settled answer key** (section 8), which sits beside the committed labels. C0 scores 158 and D1 156 of 159 over three draws, with the five scope-disputed questions apart. The verdict is unchanged.

## 1. What was run

1. **Part 1, no model calls.**
   - Joined all eight recorded draws by question: `eval/realism/stages/s{0,1,2,3}-*.json`, `eval/realism/retrieval-round/cite.json` (C0, A1, A2) and `cite-p2.json` (P2).
   - Read the labelled sections, the sections B cited, B's summaries, and the CUAD lawyer spans for each contract (CUAD kept outside the repo).
   - `scripts/realism/miss-probe.ts`: the labelled section's full BM25 rank under the fixed query, the none check's broader query and the question as written; which query terms the label contains; and the rank under follow-up queries (`eval/realism/miss-analysis/probe.json`, `followup-queries.json`, `followup-ranks.txt`).
   - Offline rescoring of every draw under a clause-level rule and under the proposed label edits (analysis scripts outside the repo; numbers in sections 2.4 and 2.5).
   - A check of every period stated in the ROFR and co-sale passes against the labelled text.
2. **Part 2.** Pre-registered in `miss-analysis-prereg.md` before any result, together with the round's scripts. Then X2 (retrieval only, $0), a D1 development pass on the tune half ($0.56), and the main C0-against-D1 run (3 draws × 63 questions × 2 arms).

Reproduce: `CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/miss-probe.ts [--queries eval/realism/miss-analysis/followup-queries.json]`; `npx tsx scripts/realism/miss-analysis-retrieval.ts`; `CLARITY_ENV_FILE=<anthropic env> ROUND_CAP_USD=9.5 npx tsx scripts/realism/miss-analysis-cite.ts --arms C0,D1 --draws 3 --tag main`; `npx tsx scripts/realism/miss-analysis-report.ts --tag main`. The corpus copy and ledger stay outside the repo. The citation script now also reserves in the shared spend ledger (`scripts/lib/spend-ledger.ts`); the archived run predates it.

## 2. Part 1: the six misses

### 2.1 Which six, and how stable

Strict found-and-cited across the eight recorded draws ("pass": a faithful citation of a labelled section, not outnumbered by the answer's other citations):

| Question | s0 | s1 | s2 | s3 | C0 | A1 | A2 | P2 | Passes |
|---|---|---|---|---|---|---|---|---|---|
| C01 ROFR | – | – | – | – | – | – | – | – | 0/8 |
| C03 change of control | – | – | – | – | – | – | – | – | 0/8 |
| C05 assignment | – | – | – | – | – | – | – | – | 0/8 |
| C07 change of control | – | – | – | – | – | – | – | – | 0/8 |
| C11 change of control | – | – | – | – | – | – | – | – | 0/8 |
| C05 change of control | ✓ | ✓ | ✓ | – | **–** | – | ✓ | ✓ | 5/8 |
| C06 change of control | – | ✓ | ✓ | ✓ | ✓ | – | – | – | 4/8 |
| C08 change of control | – | – | – | – | ✓ | – | ✓ | ✓ | 3/8 |
| E03 ROFR | – | ✓ | ✓ | ✓ | ✓ | ✓ | – | ✓ | 6/8 |
| C10 assignment | ✓ | – | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | 7/8 |
| C12 change of control | ✓ | ✓ | ✓ | – | ✓ | ✓ | ✓ | ✓ | 7/8 |
| C06 ROFR | ✓ | ✓ | ✓ | ✓ | ✓ | – | ✓ | ✓ | 7/8 |

Strict positives per draw: s0 50, s1 51, s2 52, s3 50, C0 52, A1 49, A2 51, P2 52. Every draw holds the stable five. The rest of its misses come from the seven below them: one in s2, C0 and P2, two in s1 and A2, three in s0 and s3, and four in A1.

The change-of-control question is the same for every agreement: *"What happens if a party has a change of control, merger, or sale of all or substantially all of its assets or stock?"* The fixed search query is *"change of control merger acquisition sale substantially all assets stock control"*.

### 2.2 The six, one by one

**C01 ROFR, Transphorm joint venture (tune).** The question asks for a right of first refusal, offer or negotiation over a sale or transfer, and how long it lasts. The label is 18 sections from CUAD's Rofr/Rofo/Rofn spans: the put option (9.1.x), the call option (9.2.x), their closing conditions (9.3), calls on breach (7.5.1, 7.5.2) and an equipment purchase option (5.3). §8.1 requires the other shareholders' consent to transfers before the Option Starting Date. Nothing gives priority on a contemplated sale. B saw labelled sections in its first message and again after the none check, and answered that the agreement has only put and call options and breach calls, not ROFR-type rights. Every arm and draw answered the same way. **Disposition:** a document-level "none" is defensible under the question as worded. CUAD's own question names ROFR/ROFO/ROFN; its broader subject list does not make every purchase option a match. Keep the category only if the question is broadened on purpose. This is the known disagreement in `realism.md`.

**C05 assignment, Neon distributor agreement amendment (tune).** The question asks whether a party can assign or transfer the agreement without consent. The label is index 8/p2, CUAD's single Anti-Assignment span: the end of the amendment's new §15.11, which voids a sale of the licensor's stock or assets that breaks the right of first refusal. Index 9 and 9/p2 mention successors and assigns without an operative test. B (C0) saw 8/p2 on the none check and limited its "none" to the amendment. A1 said the base agreement's assignment clause is not included. **Disposition:** keep a document-level "none", or mark the signing package incomplete if the question is meant to cover the full agreement. The missing base agreement leaves the real answer unknown.

**C03 change of control, Moelis strategic alliance (tune).** CUAD's two spans map to index 8.2/p4. That part sits under the wrong heading, "8.2 Expenses … (continued)", because the segmenter merged the agreement's 8.3 and Articles IX to XI into section 8.2's parts. It holds §11.2(d): **any party** may terminate, effective six months after written notice, when the SMBC Unit-Holders cease to hold any Partnership Interests through a sale or transfer under §12.4. §12.4 sets out specified transfers, including a pro-rata sale right when KM sells interests.
- **Retrieval missed it.** BM25 rank 39 for the fixed query, 36 for the broader query and 14 for the question as written, so it is outside the top-20 pool and C0 never saw it. The label shares one word with the query ("sale"). A follow-up query worded as the consequence finds it: "termination terminate agreement" ranks it 2nd, "terminate sale transfer interests cease to hold" 1st (`followup-ranks.txt`). These follow-up probes were written after the miss was known.
- **The trigger is disputed.** It is plausibly about a change in ownership of the relevant holding. Nothing in it requires a controlling interest, a merger, or a sale of substantially all of a contracting party's assets or equity. A1 had the section in view and said "none", but one long-prompt observation cannot separate a scope judgement from missing a paragraph.
- **Disposition:** keep the case as scope-disputed, and report retrieval against the committed label apart from correctness. Settle the trigger before testing a consequence-worded query or cleaner segmentation.

**C07 change of control, Burger King franchise (test).** CUAD's spans map to §15.4.4 (consent after the purchase option) and §15.5 (conditions on consent). B cited §15.4.1 twice and §15.5.1. §15.4.1 defines the covered offers, including any transfer, merger or consolidation that moves ownership of the franchise, and gives the franchisor a 20-business-day option, then a 90-day sale window. §15.5.1 is the operative list under §15.5. All 8 draws cite §15.4.1; none cites §15.4.4. **Disposition:** the citation key is too narrow for Clarity's wording; §15.4.1 and §15.5.1 belong beside the labelled spans, and §§15.1, 15.2 and 15.4.3 are candidates for the consent requirement and the consequences of non-compliance. B's core answer is supported, but its shorthand "merger" drops the ownership qualifier, and the 20 days start only after notice and any reasonably requested information. Mark the accepted triggers and consequence spans, then grade the required claims.

**C11 change of control, PF Hospitality franchise (tune).** The label is §6.15.2 (no one else may operate, manage or control the business without consent) and §8.2.2/p2 (no shareholder, management, voting-trust or other arrangement giving a third party control without consent). B cited index 13 three times. Index 13 is a flat run of the agreement's 13 and 14.1 to 14.3: a "Transfer" includes any direct or indirect ownership interest; no Transfer without prior written consent; closing at least 60 days after notice; and §14.3's conditions for "a Transfer of ownership interests that would result in a change of control". The words "change of control" occur in index 13 and in neither labelled sentence. The labels rank 24th (fixed query) and 3rd (broader query); the broader query runs only in the none check, which never fired. **Disposition:** the label is incomplete. Add the direct ownership-transfer provisions, and keep §8.2.2/p2, which can cover a shift in voting control without a sale. B's answer is materially responsive, but it leaves out voting arrangements and §14.7's voidness and termination consequences. Since all three of B's citations are index 13, counting each section once would not fix its zero on-label citations.

**C05 change of control, Neon amendment (tune).** CUAD's two spans both land in index 8/p4, §15.12: while the option exists, the licensor will not merge, consolidate or sell substantially all its assets without the licensee's consent, and Skunkware covenants to keep sole ownership of the licensor's stock. B cited 8/p4 for the consent, 8/p3 for the related purchase option, and 8/p2, which is the void-sale remedy in **§15.11**, a different clause. Two of its three citations are off-label, so the strict rule refuses the answer. B also omits the stock-ownership covenant that answers the stock prong. **Disposition:** a counting failure plus an incomplete answer. Adding 8 and 8/p2 to the key is defensible for the named sale scenarios if the rubric requires the ROFR process, but adding them unconditionally would let C0's answer pass without the ownership prong.

### 2.3 The rotating band

| Question | Passes | When it fails |
|---|---|---|
| C05 change of control | 5/8 | the label plus two other sections (above) |
| C06 change of control | 4/8 | the labelled 1/p5 (the definition: "A Transfer shall also be deemed to include a merger or consolidation") plus two citations of the unlabelled transfer clause 16 |
| C08 change of control | 3/8 | s0 to s3 cited only 15.2, headed "Assignment; Change of Control", which CUAD leaves out of the category; the label is 12.2(a)(ii), "For a Change of Control of RevMed" |
| E03 ROFR | 6/8 | the plan's exhibits print a Company's Refusal Right in three forms. The label covers 5.3/p29 and 431/p7, which apply to **Shares** and refer to notice under §9.2. It does not cover 8.3.3/p16, which applies to **Vested Shares** and refers to §10.2. All three give 30 days. BM25 ranks 8.3.3/p16 first; A2 cited only it |
| C10 assignment | 7/8 | s1 cited 14.3/p2 and 14.6 instead of 14.3 |
| C12 change of control | 7/8 | s3 (hybrid search) showed two more sections; B cited three, one on-label |
| C06 ROFR | 7/8 | A1 returned a malformed answer the harness accepted (`retrieval-round.md`, section 5) |

Change of control is four of the seven and three of the stable five. Its labels are where CUAD's scope and Clarity's question differ most.

### 2.4 Passes that deserve a second look, and the clause-level sensitivity

All 52 C0 passes were read against their labelled sections and B's summaries. The records keep no accepted quote text, so this reading uses section ids and summaries.
- **C06 ROFR (Pretzel Time) passes with an incomplete answer.** B cited the labelled 16/p7 and 16/p9 and said the retrieved text gives no initial exercise period. The initial period is 60 days from delivery of an exact copy of the offer, in the labelled 16/p8, which C0 never saw. The strict scorer checks the citation, not the "how long" half of the question.
- **Credit for rights B itself says are not over a transfer:** C02 (a right of first offer on joint-venture proposals), C08 (first negotiation over licensing), E04 and E09 (first offer on new issues). B said so in each answer. Broad CUAD and EDGAR scope credits B here and charges it on C01, so a scope rule should apply to passes as well as misses.
- **Passes that rest on the count.** Five C0 passes sit at exactly one on-label to one off-label citation (C01 assignment and change of control; C06, C08 and C12 change of control). One more neighbour would flip each.
- **Clause-level rule (a sensitivity, not a proposal).** Counting parts of one clause once, and a sub-section with its labelled parent, every recorded draw gains one or two: s0 50→52, s1 51→53, s2 52→53, s3 50→52, C0 52→54, A1 49→51, A2 51→52, P2 52→54. Mostly C07 (15.5.1 under 15.5) and C05 and C06 change of control. One loss: A1's C10 change of control.

### 2.5 Proposed label and question edits (not applied; not blind)

These were written after reading B's answers. Any of them needs an adjudicator who has not seen B's answers, previous scores or the proposed section ids before it is adopted (section 5).

| Question | Proposal | Review's view |
|---|---|---|
| C01 ROFR | Mark "no such clause" for Clarity's question, reword the question, or report it as scope-disputed | Agrees on the mismatch |
| C05 assignment | Mark "no such clause", or scope-disputed | Agrees, with the base-agreement caveat |
| C03 change of control | Scope-disputed; keep, but report apart | Agrees; settle the trigger first |
| C07 change of control | Add 15.4.1 and 15.5.1 | Agrees; also mark consequence spans and grade claims |
| C11 change of control | Add 13 | Agrees; keep the voting-control label |
| C08 change of control | Add 15.2 | 15.2 belongs, but the required 12.2(a)(ii) stays in the rubric: widening credits D1 answers that omit 12.2(a)(ii)'s notice and Sanofi's termination option |
| C05 change of control | Add 8 and 8/p2 | Debatable: 8/p2 is a different clause, and unconditional credit skips the ownership prong |
| E03 ROFR | Add 8.3.3/p16 | **Wrong as proposed**: it is not an identical copy (Vested Shares, §10.2). Specify the target form, or accept each form only with a summary that states its share scope and trigger |
| Change-of-control question | State its scope: "… including any consent, purchase right, termination right or deemed transfer it triggers" | Would need fresh labels |

**Effect, as a sensitivity only** (C01 and C05 assignment as negatives, the widenings above, Moelis kept in the denominator):

| Draw | Committed labels | All proposed edits | Without the Neon §15.11 (C05 change of control) and E03 widenings |
|---|---|---|---|
| Round C0 | 52/58, 5/5 none | 55/56, 7/7 none (only C03 missed) | 54/56, 7/7 none |
| D1 main, C0 arm (3 draws) | 153/174 | 163/168 | 162/168 |
| D1 main, D1 arm (3 draws) | 152/174 | 164/168 | 161/168 |

Omitting only the E03 edit gives D1 161/168 and C0 163/168. Setting C03 aside as scope-disputed would give the round's C0 55 of 55 under the other edits. None of these grade every consequence an answer states or omits.

## 3. Part 2: the two tested changes

### 3.1 X2, contextual headings (retrieval only, $0)

`scripts/realism/miss-analysis-retrieval.ts` → `eval/realism/miss-analysis/x2-retrieval.json`. X2 indexes each section under its heading plus the clause headings printed inside it, with section boundaries and ids unchanged.

| Group | n | BM25 fixed query hit@1/3/5 | X2 fixed | BM25 broader | X2 broader |
|---|---|---|---|---|---|
| All | 58 | 43 / 50 / 51 | 43 / 50 / 51 | 36 / 51 / 53 | 36 / 51 / 53 |
| Tune | 30 | 20 / 24 / 25 | 20 / 24 / 25 | 14 / 26 / 27 | 14 / 26 / 27 |
| Test | 28 | 23 / 26 / 26 | 23 / 26 / 26 | 22 / 25 / 26 | 22 / 25 / 26 |
| Change of control | 10 | 3 / 4 / 5 | 3 / 4 / 5 | 5 / 6 / 6 | 5 / 6 / 6 |

- 611 of 2,156 real headings changed; no synthetic heading did. Every one of the 58 rows kept its hit/miss outcome at 1, 3 and 5 for both queries. Three ranks moved outside those thresholds: C03 assignment (fixed 15→6, broader 16→11) and C11 change of control (fixed 24→25).
- Synthetic deciding sections: dev 107/109 and visible-test 340/345 under both, none lost or gained.
- **Gate not passed**, so no X2 citation run, as pre-registered.
- What the null covers: best-label hit@1/3/5 for two fixed query families, and synthetic deciding-section delivery, when heading words are added. It does not test real resegmentation, adaptive search, answer completeness, or unseen agreements.

### 3.2 D1, citation discipline (3 draws × 63 questions, against C0)

D1 replaces one rr-v2 citation rule with: cite as few sections as the answer needs, each once, and not other parts of the same clause just for context (`D1_RULE` in `scripts/realism/miss-analysis-cite.ts`). A development pass on the tune half (1 draw, D1 only, $0.56, `cite-dev.json`) found no broken answers, so the rule was kept as registered and the pass is excluded from every measure. Main run: `--arms C0,D1 --draws 3 --tag main`, 378 records (`cite-main.json`), $5.94; measures in `summary-main.json`.

| Measure (3 draws) | C0 | D1 |
|---|---|---|
| **Strict, test half (of 84)**, primary | **77** | **78** |
| Strict, all 58 (of 174) | 153 (51, 51, 51) | 152 (51, 50, 51) |
| Strict, tune (descriptive: D1 was built there) | 76 | 74 |
| Any faithful on-label citation (loose) | 156 | 152 |
| Clause-level (sensitivity) | 161 | 152 |
| Correct "none" (of 15) | 15 | 15 |
| False citations | 0 | 0 |
| Citations (off-label) | 309 (53) | 209 (20) |
| Off-label citations per positive | 0.305 | **0.115** |
| On-label share of faithful citations | 82.8% | **90.4%** |
| Period completeness, ROFR and co-sale (of 90), as registered (retired check) | 79 | 83 |
| Period completeness with the two checker gaps corrected (retired check, below) | 81 | 80 |
| Terms complete from the summary, terms rubric (of 159; added 2026-12-11, not registered; rubric-v1.2) | 104 | 89 |
| Graded terms stated in the summary, terms rubric (of 531; added 2026-12-11, not registered; rubric-v1.2) | 455 | 428 |
| Cost per question | $0.0161 | $0.0153 |
| p50 / p95 latency | 2.5 / 5.3 s | 2.0 / 5.7 s |
| Searches, verifier retries, none checks | 69, 10, 24 | 69, 11, 24 |

**Tests.** Sign test on per-question pass counts: test half, D1 better on 1 question (C10 assignment) and C0 on 0, p = 1; all 58, D1 better on 3 (C05 and C06 change of control, C10 assignment) and C0 on 2 (C01 change of control, E03 ROFR), p = 1. Exact McNemar per draw: p = 1 in every draw. Questions share agreements, so these question-level tests overstate independence.

**Pre-registered adopt rule:** (1) test ≥ C0: yes; (2) all 58 ≥ C0: **no**, 152 against 153; (3) false citations and "none": yes; (4) off-label per positive: yes; (5) period completeness ≥ C0 minus 1: yes, as registered and with the corrections; (6) cost and p95: yes. **Verdict: drop.**

**Per question** (passes of 3, C0 → D1).
- **Gains:** C05 change of control 2→3, C06 change of control 2→3, C10 assignment 2→3. B now cites the label alone, or with one part, instead of the label plus two neighbours.
- **Losses:**
  - **E03 ROFR 3→0.** In all three draws D1 cites only 8.3.3/p16, the Vested Shares form under §10.2, and describes the right without that limit. Two C0 draws cited the Shares form alone and one cited both. The forms differ in scope, so this is a real form-specific difference and possibly a grounding regression, not a scoring artifact.
  - C01 change of control 3→2: in one draw D1 cited 4.7, the joint venture's board-approval rule, instead of the labelled termination right 7.3.1.
- **Unchanged:** the stable five, 0 of 3 for both. C08 change of control 0 of 3 for both (D1 cites 15.2 alone; C0 cited 15.2 and a neighbour). C12 change of control and C06 ROFR 3 of 3 for both.

**Period completeness (retired check).** The check (`periodOk` in `scripts/realism/miss-analysis-report.ts`) asks whether each period an answer states appears somewhere in the labelled or cited text. It has two known gaps:
- it does not parse "one hundred and eighty- (180-) days", so C0's three C03 ROFR answers count as unsupported although 180 days is in the cited text (corrected: C0 82, D1 83);
- **it missed Pretzel Time's 60-day period** (C06 ROFR). All three D1 answers and one of three C0 answers omit the initial 60 days from delivery of the offer and say they did not find it; they state the separate 120-day sale and 30-day extension periods instead. The check passes them because those periods appear in the text. It also treats business, calendar and unqualified days alike, and accepts support from uncited label text. Counting the four omissions as failures gives C0 81 and D1 80 of 90.

Condition 5 still passes, and the verdict is unchanged. But the records do not show that D1 preserved the requested periods. The strict scorer passes all six Pretzel Time answers. The registered script is left as it ran; a corrected check would key the initial exercise period apart from later windows and check its trigger, unit and cited support, with fixtures for this case and the 180-day wording.

**Retired on 2026-12-11.** The terms rubric (`realism.md`, "The terms rubric") replaces this check in the headline numbers. It grades every fact both blind readers require, periods with their triggers among them, and it normalises durations ("one hundred and eighty- (180-) days" is 180 days). It is also stricter on day units: business days are not calendar days. The numbers above stay as registered and are labelled as the retired check. Graded from the same answers' summaries, the rubric counts the four Pretzel Time omissions as missing. It also finds that D1 states fewer terms than C0 in every draw (table above). That is descriptive: the verdict was decided on the registered rule and stays "drop".

**What D1 shows.** It cuts off-label citation events by 62% and costs about 5% less per question. Counting each section once, label agreement still rises from 82.2% to 90.1%. That supports shorter citation lists that agree more with the existing keys. It does not show that the cited evidence supports every claim in the answer. "Cite the one most direct section" makes B choose, and where the label lacks the section B picks, D1 loses credit that C0's extra citations had been picking up (E03, C08, and C07 at clause level).

### 3.3 What 58/58 would and would not show

- **On these records, the arithmetic is wider than the first write-up said.** Only three test questions ever fail in the actual C0 records, so the smallest two-sided sign-test p in D1's favour on the test half is 0.25. On all 58, nine questions ever fail C0: nine favourable discordances would give p = 0.0039, and six would give 0.03125 before adjustment. Repeated misses do not prove that a future arm cannot pass, and D1's observed p = 1 says little about effect size.
- **Two of the stable five (C01, C05 assignment) can be passed only by citing a clause that does not answer the question as worded.** A system tuned to cite them would be worse.
- **Even 58/58 would show little about unseen agreements.** Every design decision since the realism tests (address checks, none check, rules, D1) was made while reading these 58 questions from 31 agreements. A held-out set fixed before any run, with agreement-level paired analysis, is what would show more.

## 4. Known gaps in the round's harness

The main run had no stopped or unanswered records, so none of these changed its counts. Two are now fixed in the scripts; `summary-main.json` was regenerated from the same records and no number moved. Edge cases that remain in the report scripts are listed once, under "Known limitations of the report scripts" in `realism.md`.
- **Complete pairs (fixed).** As the registered stopping rule says, `miss-analysis-report.ts` now reports a run the cap stopped (`cite-<tag>.stopped.json`, with `stopped_before`) on only the questions that have every draw of both arms, and the summary names the stop and the questions dropped. If a tag has both a complete and a stopped file, the report refuses rather than pick one. A run that did not stop must have every question, arm and draw, and repeated or unexpected records are refused (`completeSets` in `retrieval-round-lib.ts`). Before, it read whatever records were there.
- **Explicit negatives (fixed).** Both citation harnesses counted an unanswered negative as a correct "none", and gave strict credit to `found: false` with a labelled citation. Both now use one rule (`scoreOutcome` in `retrieval-round-lib.ts`): strict credit needs `found: true`, a correct "none" needs `found: false` and no citation, and an answer with an unreadable citation entry is malformed. The report re-scores the archived records with it; no outcome in the main run changed. The loose count stays any faithful on-label citation, independent of the rule.
- **Provenance.** One extra tune smoke call (`REAL-C14-assignment`) is in the spend but not in the registered sequence. The development artifact records a dirty working tree, and its exact contents cannot be verified. The next run's manifest should freeze file hashes and the exact invocation.
- **The period checker's gaps** (section 3.2), kept as registered and stated in the script's header. The check is now retired: the terms rubric keys every period with its trigger, keeps day units apart, and on structured answers counts only cited support (`realism.md`, "The terms rubric").

## 5. Recommendations

1. **Change nothing in B.** Both changes tested here are dropped under their pre-registered rules.
2. **Have an independent adjudicator grade the whole frozen question set**, passes and negatives included, from the agreement text, with a rubric fixed before they see B's answers, previous scores or the proposed section ids. Add a "scope-disputed" outcome. Keep strict citation results beside separately adjudicated answer content. Until then, 55/56 and every other alternate score here are sensitivities.
3. **Report more than one number:** strict and clause-level scores over at least 3 draws, with the rotating band named. A single draw moves by one or two questions.
4. **Build a held-out set before tuning B against real agreements again:** unused CUAD contracts on the same three categories, ACORD's change-of-control queries for retrieval, and EDGAR shareholder agreements labelled blind. Fix its split and decision rules first, and analyse by agreement.
5. **Evaluation fixes before reuse:** the period checker (section 3.2; now replaced by the terms rubric) and a defined target form for E03. Complete-pair checking and explicit negatives are now in the scripts (section 4).
6. **Retrieval ideas for a held-out test only:** a second search worded as the consequence (terminate, consent, purchase) when B answers "none", and splitting sections at the agreement's own inline clause headings, with labels remapped. Each changes retrieval for every agreement, so each needs the synthetic check and the held-out set.
7. **Not pursued:** clause-type synonym expansion (stage s3 cost two questions), contextual headings (null on its endpoints), the API citation feature (B has 0 false citations in C0).

## 6. Corrections from the independent review

The first write-up said the following. Each is corrected above.
- "Keyword search is not the main reason", with five of six misses put down to labels. The causes are mixed (section 0).
- E03's three refusal-right forms are identical copies, and D1's score effect depends entirely on label adjudication. The forms differ in share scope and notice section; without the E03 edit, D1 trails C0 161 to 163 of 168 (sections 2.3, 2.5, 3.2).
- D1 kept every period B states traceable to a cited section. The checker missed Pretzel Time's 60-day period (section 3.2).
- 55 of 56 shows what B would score on adjudicated labels. It is an answer-aware sensitivity: 54 of 56 without two debatable edits, and it does not show that B's answers were right (section 2.5).
- "No result on this set can be significant", and 58/58 is out of reach. The arithmetic bounds are wider (section 3.3).
- Each draw loses "one or two" of the rotating band. A1 loses four, and s0 and s3 three each (section 2.1).
- C05 change of control's three citations are parts of one clause. 8/p2 is §15.11, a different clause (section 2.2).
- The corpus has 40 CUAD and 18 EDGAR positives, plus 5 CUAD negatives. The pre-registration's section 9 said 52 from CUAD.

The review reproduced the 52/58 control, the X2 null, the D1 measures and its drop verdict, the clause-level and label sensitivities, and the ledger total from the saved records.

## 7. Records, spend and limits

- **Records** (`eval/realism/miss-analysis/`): `probe.json`, `followup-queries.json`, `followup-ranks.txt` (the probe, no model calls); `x2-retrieval.json`; `cite-dev.json` (development pass, excluded from measures); `cite-main.json` (378 records); `summary-main.json` (measures, tests, verdict).
- **Scripts** (`scripts/realism/`): `miss-probe.ts`, `miss-analysis-lib.ts` (X2 headings), `miss-analysis-retrieval.ts`, `miss-analysis-cite.ts` (C0, D1 and X2 arms, with the harness fixes from the retrieval round's review), `miss-analysis-report.ts`.
- **Spend.** 640 model calls, $6.4985: $0.5618 for the development pass (one smoke call included) and $5.9367 for the main run (C0 $3.0464, D1 $2.8903). The guard checked every call against a $9.50 cap. Calls ran one at a time.
- **Limits.**
  - The label proposals and the classification of each miss were made after reading B's answers. A lawyer could read C03, C07 and C11 differently.
  - The test half was read during Part 1, to classify C07 and the rotating test questions, but not used to build D1 or X2. The D1 comparison on it is a fixed comparison on a seen set.
  - Questions share agreements, so per-question tests overstate independence.

## 8. Under the settled answer key (2026-12-11)

The label proposals of section 2.5 were answer-aware. The author has since settled the labels on two blind readings of all 63 questions. One reader was the question audit; the other was a second, independent labeller from a different model family. Neither saw any agent answer in its initial reading. The audit later made one answer-aware revision (C11 change of control, 8.2.2/p2 made acceptable), and it is in the settled key. The settled key is `eval/realism/real-rules-settled-key-v1.json`, beside the committed labels, which are unchanged. Its method, rule and limits are in `realism.md`, "The settled answer key".

In short:
- **Required:** the sections both readers require.
- **Accepted:** any section either reader requires or accepts.
- **Graded:** 53 positives and 5 "none" questions.
- **Reported apart:** C01 ROFR, C02 ROFR, C03 change of control, C05 assignment and C08 ROFR.

Every record of the main run was re-scored offline with the same `scoreOutcome` rule (`scripts/realism/settled-key-rescore.ts`, `eval/realism/settled-key-rescore.json`). No model calls were made. The development pass stays excluded. The committed-key rows reproduce section 3.2.

| Measure (3 draws) | C0 | D1 |
|---|---|---|
| Strict, test half: committed key (of 84) | 77 | 78 |
| Strict, test half: **settled key (of 81)** | **80** | **81** |
| Strict, tune: committed key (of 90) | 76 | 74 |
| Strict, tune: **settled key (of 78)** | **78** | **75** |
| Strict, all: committed key (of 174) | 153 (51, 51, 51) | 152 (51, 50, 51) |
| Strict, all: **settled key (of 159)** | **158** (52, 53, 53) | **156** (52, 51, 53) |
| Clause-level: committed key | 161 | 152 |
| Clause-level: settled key (of 159) | 159 | 156 |
| Correct "none" (of 15), both keys | 15 | 15 |

**Per question** (passes of 3, C0 → D1, settled key):
- **D1 gains C10 assignment** (2 → 3). C0's draw-1 answer cited 14.3/p2 alone. The second reader requires it, but the audit does not, so it is accepted, not required.
- **D1 loses:**
  - **C03 ROFR** (3 → 1). Two D1 answers cited only Article XII, printed 12.2, a first-refusal right over newly issued units. Both readers accept it, but only the audit requires it; both require 12.3.
  - **C01 change of control** (3 → 2). Section 3.2's 4.7 answer: only the second reader requires 4.7, and both require 7.3.1.
- **No longer a difference:**
  - E03 ROFR passes for both arms in all three draws, since both readers require the Shares form and the Vested Shares form.
  - C05 and C06 change of control pass for both.

**The six misses of section 2 under the settled key:**
- C07, C11 and C05 change of control pass in every one of the 14 recorded draws, because both readers require the sections B cites (15.4.1 with 15.1 and 15.2; index 13; 8 and 8/p4).
- C01 ROFR, C05 assignment and C03 change of control are reported apart. B answered "none" on all three in every draw. That is the answer both readers give on C01 and C05; on C03 the readers disagree.

**The pre-registered verdict is unchanged.** It was registered and decided on the committed key. Re-applied to the settled key, condition 1 (test ≥ C0) passes (81 against 80), and condition 2 (all ≥ C0) still fails (156 against 158), so the verdict would still be drop. The other conditions were not recomputed. Both arms are at or near the ceiling. On citations they differ by two of 159 (C0 158, D1 156), and by at most two in one draw. Their answers also differ in content (section 3.2's period completeness), which the settled key does not grade.
