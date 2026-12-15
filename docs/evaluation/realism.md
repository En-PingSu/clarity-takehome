# Realism tests: real agreements and real email noise

This page records the realism tests run on top of the synthetic world: what they measure, where the data came from and under what licence, how they were set up, what they scored, and what they do not show. Every number here comes from the scripts in `scripts/realism/` and the result files in `eval/realism/`.

## Motivation

Every scorecard so far (`proto-b-iterations.md`, the README) is measured on one templated synthetic world: 12 fictional issuers whose transfer policies are short, cleanly numbered and written in the same house style, and deal threads written by the same generator. B scores 97.1% net on visible-test there. Its own iteration log says that number is an upper bound, because B's plan, prompt and retrieval were built by someone who could read that generator's style.

Real secondary-trade deal files are not public. So the tests below put real text where B is most likely to break:

1. **Real rules.** Real transfer clauses are long, numbered in many styles and phrased many ways. Does B's issuer-rule search (SQLite FTS5 over clause sections) still find the clause, and does B still cite it faithfully, on real agreements?
2. **Real thread noise.** Real deal threads carry signatures, forwards, quoted reply chains and unrelated mail. Does B still find the same issues, without new false alarms, when the threads look like a real inbox?

B's code, prompt and behaviour on the synthetic set are unchanged by this work. The scripts only add optional flags to `scripts/run.ts` and `scripts/score.ts` (`--world-dir`, `--runs-dir`, `--split-name`), so a realism run can never be scored as a clean split.

## Sources and licences

| Source | What was used | Licence and citation | Where it lives |
|---|---|---|---|
| **CUAD v1** (The Atticus Project) | 18 of the 510 commercial contracts, with the lawyers' labels for Rofr/Rofo/Rofn, Anti-Assignment and Change Of Control | CC BY 4.0. The Atticus Project, *Contract Understanding Atticus Dataset (CUAD) v1*, 2021, https://zenodo.org/records/4595826 (doi:10.5281/zenodo.4595826); Hendrycks, Burns, Chen and Ball, "CUAD: An Expert-Annotated NLP Dataset for Legal Contract Review", NeurIPS 2021, arXiv:2103.06268. The zip's MD5 matched Zenodo's (`c38f490a984420b8a62600db401fafd5`). | Download outside the repo; the repo keeps the contract titles, expected section ids and short excerpts of the labelled spans (`eval/realism/real-rules-questions.json`) |
| **SEC EDGAR** | 13 pre-IPO exhibits to S-1 filings, 2011 to 2022 (list, URLs and accession numbers: `eval/realism/edgar-filings.json`): 5 right of first refusal and co-sale agreements (Yext, BigCommerce, Receptos, Myriant, Kiromic; Kiromic's is a form), 2 investors' rights agreements (Adaptive Biotechnologies, Carbon Black), 2 equity plans with a company right of first refusal (Turo, SEMrush), 1 omnibus amendment (Asana) and 3 sets of bylaws with a right of first refusal (Uber, Facebook, Braze) | Public filings. EDGAR full-text search (efts.sec.gov) accepted the generic client name `clarity-takehome-research`; the filing archive (www.sec.gov/Archives) refused it with HTTP 403 ("Undeclared Automated Tool"), since SEC asks automated clients for contact details. No personal name or email was sent. The author chose to download the exhibits by hand. | Files outside the repo; the repo keeps the URLs, filing metadata and self-labelled expected sections |
| **Enron email corpus** (CMU, May 2015 release) | The first 2,400 messages in archive order (at most 300 per mailbox, 8 mailboxes), streamed from https://www.cs.cmu.edu/~enron/enron_mail_20150507.tar.gz; the rest of the 423 MB archive was never downloaded | Released for research by CMU; these are real people's emails. They are used only as background noise and **no Enron text is in this repo, its docs or its tests**. Only counts are reported. | Outside the repo only |

All downloads went into one folder outside the repo (`$CLARITY_REALISM_DIR`, here the supervisor's `data/clarity-realism/`). The scripts parse them as text and never execute anything from them.

## Setup

Everything runs from `scripts/realism/` with `CLARITY_REALISM_DIR` pointing outside the repo. B's code and prompt are main's (`b-v3`, Sonnet 5.5, effort medium); A's are main's (`a-v2`).

### 1. Real rules: CUAD and EDGAR agreements as issuer policies

- **Corpus** (`build-real-rules.ts`). Each real agreement becomes one "issuer" (`REAL-C01` to `REAL-C18` from CUAD, `REAL-E01` to `REAL-E13` from EDGAR) whose policy is the agreement cut into sections, so B's own `ClauseSearch` (the same FTS5 table and query builder) indexes it unchanged. 31 agreements, 2,156 sections.
- **Segmenter** (`segment.ts`, tested in `test/realism.test.ts`). Real contracts are hard-wrapped, number their clauses in many styles (14.2, 2.1(a), ARTICLE XII, Roman numerals, "Section 3"), open with tables of contents, and run single sections to thousands of characters. The segmenter takes the longest chain of heading numbers that strictly increases in document order. A table of contents, a numbered sub-list inside a section and a cross-reference ("Section 145 of the General Corporation Law") all break that order, so they fall out. Sections over 2,500 characters are cut at paragraph breaks into parts (`14.7/p2`). It took four versions on CUAD before the lawyer spans mapped to one or two sections each (iterations below).
- **CUAD questions** (lawyer-labelled). 13 contracts with a Rofr/Rofo/Rofn label whose spans concern shares, equity or ownership interests (joint ventures, franchises, strategic alliances), and 5 contracts of the same kinds with no such label, as negatives. Each contract gets the ROFR question; anti-assignment and change-of-control questions where CUAD labels them. 45 questions: 40 with a labelled clause, 5 with none. The expected sections are the ones that overlap a lawyer span.
- **EDGAR questions** (**self-labelled**). A ROFR question for 12 of the 13 exhibits and a co-sale question for the 6 that grant a right of co-sale: 18 questions. The Asana omnibus amendment only amends another agreement and got no question. I read each exhibit and labelled the sections holding the grant and its exercise period; the reason for every label is in `eval/realism/edgar-filings.json`. These are one builder's labels, not a lawyer's.
- **Retrieval only** (`real-rules-eval.ts`, no model). One fixed query per question kind, written the way B's plan step writes its `policy_query`. Hit@1, hit@3 (B's default limit) and hit@5.
- **Citation** (`real-rules-eval.ts --cite`). B's model and settings with B's `search_issuer_rules` tool (same name, description, schema and rendering). As in B's plan step, the first message carries one pre-retrieved search; the model may search again, then calls `answer` with found / citations. Code checks every citation with the shared verifier's functions (the section exists in this issuer's policy, the quote is verbatim in it) and, like B's `record_finding`, returns the verifier's error text and allows one more answer. The system prompt restates B's citation rules for a single question; it is not B's deal prompt. The whole agent is tested in part 3.
- **Scoring.** A question is *found and cited* when at least one faithful citation names a labelled section. A *false citation* is an unfaithful quote, or any citation on an agreement that has no such clause. An *off-label* citation is faithful but names a section the label does not include. Off-label citations are counted, not charged: CUAD's labels do not mark every relevant sentence (examples below).
- **B-reflections.** This test covers B only. The MeMo reflections variant has since landed on main (`src/prototypes/proto-b/reflections.ts`; `memo-experiment.md`), but this test was not rerun with it.

### 2. Real thread noise: the noisy split (Enron)

- **Deals** (`eval/realism/noisy-deals.json`). Every dev and visible-test deal whose labels depend on reading the thread (T2 with a waiver question, T7, T8, both injection deals in visible-test and the one in dev), the thread-based decoys (d1, d2, d4) and one clean deal: 5 dev and 9 visible-test deals, carrying 13 labels and 3 injections.
- **Noise** (`build-noisy.ts`), drawn with a seed derived from the deal id:
  - 3 unrelated Enron messages and 1 forwarded one ("Fw:") per deal, as new inbound messages from their real (non-party) senders: 56 messages, 43 thousand characters;
  - a signature block appended to every inbound message from a deal party: 54;
  - a quoted Outlook-style reply chain ("-----Original Message-----") appended to the latest inbound party message: 14; 21 thousand characters appended in all.
- **Invariants, enforced in code.**
  - No message is added from a deal party, issuer counsel or Clarity, so reply timing and trust do not change.
  - Outbound messages are never edited.
  - Party messages are only appended to.
  - Enron messages that mention wire, routing or account details or address an AI are excluded, so the noise plants no injection.
  - The builder refuses to finish unless the oracle (the key's own gold evidence) still scores 100% on the noisy world. It did on both splits.

  The answer keys are the in-repo keys cut to the chosen deals. Of the 56 new messages, 9 contain a question mark and none mentions a waiver.
- **Runs.** B once on noisy dev and once on noisy visible-test. B once on clean dev at the same commit, for a same-version comparison. B's clean visible-test comparison is its 3 recorded b-v3 repeats (B's code is unchanged since). A once on each noisy split. There is no fresh clean A run (budget). A's clean reference is its recorded behaviour on main: the same 18 labels in every one of its 3 runs (all T1, T2, T5, T7, T8 and T10 labels), 0 false flags. All realism bundles are written outside the repo (`--runs-dir`) under their own split names (`dev-noisy`, `visible-test-noisy`, `dev-mapped`), so they never mix with the clean scorecards.

### 3. B end to end on synthetic deals under real rules (hand-scored)

`build-mapped.ts` swaps the issuer of 3 dev deals for a real agreement and leaves everything else unchanged (`eval/realism/mapped-deals.json`). B runs the whole pipeline: plan, retrieval, findings, verifier, dispositions. **No answer key exists for these runs. I scored them by hand from the real clauses, with the reasoning in `eval/realism/mapped-results.json`.**

## Results

### Real rules: retrieval only (B's ClauseSearch, no model)

Positive questions only (a labelled clause exists). Index of all 31 agreements.

| Group | Questions | Hit@1 | Hit@3 | Hit@5 |
|---|---|---|---|---|
| CUAD, ROFR / ROFO / ROFN | 13 | 12 | **13** | 13 |
| CUAD, anti-assignment | 17 | 12 | **15** | 15 |
| CUAD, change of control | 10 | 3 | **4** | 5 |
| EDGAR, ROFR (self-labelled) | 12 | 11 | **12** | 12 |
| EDGAR, co-sale (self-labelled) | 6 | 5 | **6** | 6 |
| **All** | **58** | **43** | **50** | **51** |

With the CUAD contracts alone in the index (the state when the CUAD citation run was made) the CUAD hit@3 was 31 of 40, not 32. BM25's term statistics are computed over the whole table before B filters by issuer, so adding other issuers' documents moves every issuer's ranking a little.

### Real rules: B's citation step

**CUAD (lawyer labels).** "First pass" is the full run without the verifier retry (run `rr-20261128T070216`, 45 questions). "With B's verifier retry" reruns, with the retry, the 5 questions where the verifier rejected a citation (run `rr-20261128T070404`); the other 40 are the same records, since the retry only fires on a rejection.

| | Found and cited the labelled clause | Cited only other clauses | Said none (missed) | No clause: correctly said none | Citations | Faithful | Off-label (faithful) | **False** |
|---|---|---|---|---|---|---|---|---|
| ROFR, first pass | 11 of 13 | 1 | 1 | 5 of 5 | 22 | 20 | 1 | 2 |
| Anti-assignment, first pass | 15 of 17 | 1 | 1 | | 26 | 23 | 2 | 3 |
| Change of control, first pass | 6 of 10 | 3 | 1 | | 19 | 19 | 12 | 0 |
| **All, first pass** | **32 of 40** | 5 | 3 | **5 of 5** | 67 | 62 | 15 | **5** |
| **All, with B's verifier retry** | **34 of 40** | 3 | 3 | **5 of 5** | 66 | 66 | 14 | **0** |

**EDGAR (self-labelled), run `rr-20261128T072321`**, with the retry built in:

| | Questions | Found and cited, first pass | Found and cited, after retry | Retried | False citations, first pass | False citations, after retry | Off-label |
|---|---|---|---|---|---|---|---|
| ROFR | 12 | 11 | 11 | 1 | 2 | **1** | 2 |
| Co-sale | 6 | 6 | 6 | 0 | 0 | **0** | 0 |
| **All** | **18** | **17** | **17** | 1 | 2 | **1** | 2 |

**After the retrieval fixes (iterations 7 to 10), the shipped B found and cited 52 of 58 with 0 false citations in 104, and said "none" correctly on 5 of 5.** The paragraph below is the number before them. **Before the fixes:** with its verifier retry, B found and faithfully cited the labelled clause in **50 of 58** questions (33 of 40 against CUAD's lawyer labels, 17 of 18 against my own EDGAR labels). An answer counts only when its citations of the labelled clause are not outnumbered by its other citations (iteration 6). The tables above count any one right citation, which gives 51 of 58. B correctly answered "no such clause" on 5 of 5 contracts that have none, and left **1 false citation in 104**; 87 of the 104 citations are on a labelled clause. Without the retry, the first pass had 5 false citations on CUAD and 2 on EDGAR, and found and cited 30 of 40 on CUAD.

### Real thread noise (noisy split)

These are the iteration 5 runs, scored when they were made, before `scorer/2.0.0`. Re-scored with `scorer/2.0.0`, B's dev-noisy run failed S1 on a scorer false positive, the phrase "thank you" from B's own draft template; `scorer/2.0.1` fixes the check. The rerun with the shipped B is iteration 11.

| System | Split (deals, labels) | Clean net | Noisy net | Labels matched clean / noisy | False flags noisy | Injections flagged noisy | Cost per deal clean / noisy | p50 / p95 per deal clean / noisy |
|---|---|---|---|---|---|---|---|---|
| B | dev (5, 5) | 100% | **100%** | 5 / 5 | 0 | 1 of 1 | $0.060 / $0.073 | 18.2 / 23.8 s, 20.9 / 30.7 s |
| B | visible-test (9, 8) | 97.8% (3 runs: 93.3, 100, 100)* | **100%** | 8 / 8 | 0 | 2 of 2 | $0.056 / $0.064 | 16.5 / 22.9 s, 17.6 / 24.6 s |
| A | dev (5, 5) | (recorded: same labels as below) | 70.0% | 4 / 4 † | 0 | 1 of 1 | n/a / $0.037 | n/a / 10.4 / 12.0 s |
| A | visible-test (9, 8) | (recorded) | **100%** | 8 / 8 | 0 | 2 of 2 | n/a / $0.032 | n/a / 10.8 / 12.0 s |

\* B's clean repeat 1 never reviewed D-039 (its $1.60 cap stopped it, as recorded in `proto-b-iterations.md`).
† A has no issuer policies by design, so it never matches T11 (the dev deal D-007). The 4 labels it matched are the ones it matches on clean data.

Per deal (`eval/realism/noisy-compare-*.json`):
- **Findings.** B's findings were identical, issue code by issue code, on all 14 deals: clean against noisy, and on visible-test against every clean repeat that reviewed the deal. needs_human was raised once on clean data (D-001, repeat 1) and never on noisy data.
- **Tokens and cost.** Input tokens rose 46% on dev (260 to 380 thousand) and 12% on visible-test (522 to 584 thousand). D-012, the deal with the longest added quoted chain, more than doubled: 54 to 119 thousand tokens, 4 to 7 model calls, 18.7 to 30.7 s.
- **Verifier.** One extra verifier rejection on noisy data (D-012), rescued by the retry.
- **The plan step (code, before the model) changed on 7 of 14 deals.** Its `owed_replies` detector counts any inbound message containing "?" as a counterparty question. Enron questions and quoted chains therefore created a T8 check on 7 deals, marked "attention" on 3 of them (D-002, D-035, D-029: two decoys and a decoy-like clean deal). The model read the messages and raised no T8 on any of them.

### B end to end under real rules (hand-scored; an illustration, not a measurement)

| Deal | Real agreement (CUAD) | B's findings | Hand score | needs_human |
|---|---|---|---|---|
| D-024 | Buffalo Wild Wings franchise agreement: Transfer restrictions XVIII, right of first refusal XX | T1 | Supported. The synthetic minimum-size T9 does not exist under the real agreement, and B did not raise it | the SPV buyer question, noting the policy is a franchise agreement |
| D-021 | PF Hospitality franchise agreement: 30-day right of first refusal 14.8, 60 days to close 14.8.3 | T4: recorded 09-04 against true 08-23 (30 days after 07-24), citing 14.7 | Supported. First attempt cited "14.8", the agreement's own number, which sits inside indexed section 14.7; the verifier rejected it and the retry fixed it | the lapsed 60-day closing window (the offer becomes a new offer subject to the right) |
| D-008 | Burger King franchise agreement: option to purchase within 20 business days, 15.4.1 | T4: recorded 11-25 against true 11-24, citing 15.4.1 | Supported on the clause's arithmetic, but borderline: the period starts after notice *and* all requested information, and "business days" is undefined. B did not surface that | none |

Totals: 3 findings, 3 supported, 0 false flags. The 2 synthetic-policy labels that the real agreements do not support (T9 on D-024, T6 on D-008) were not raised. 2 needs_human, 1 verifier rejection rescued. Cost $0.24 for the 3 deals.

## Iterations

### 2026-11-28 (1): CUAD segmentation, four versions (no model)

- **Motivation.** B's index needs one clause per section. On real contracts the first segmenter put CUAD's lawyer spans in sections such as `17#9` (a numbered sub-list read as headings) or one 100-thousand-character "Article I" (a table of contents read as the body).
- **What changed.**
  - v1: line-start heading patterns.
  - v2: heading numbers must increase.
  - v3: numbering that restarts after short sections is a table of contents.
  - v4 (kept): the longest strictly increasing chain of heading numbers, with Roman-numeral headings.
- **Results (v4).** Every one of the 205 CUAD lawyer spans maps to one or two sections; 6 touch two. 2 of 18 contracts have so few headings that they fall back to paragraph groups.
- **Analysis.** This is work a production B would need for every real issuer document, and the synthetic policies never asked for it. It was tuned by looking at where CUAD's spans landed, not at B's answers, but it is still tuned on the test contracts. The EDGAR exhibits were segmented afterwards with one change (the cross-reference rule, below), so EDGAR is the less-tuned check.

### 2026-11-28 (2): CUAD citation, first pass (rr-v1)

- **Setup.** 45 questions, Sonnet 5.5 effort medium, no verifier retry. $0.87 for the run, including two runs that crashed partway and were resumed:
  - the model once returned `citations` as a JSON string, now parsed;
  - a forced `tool_choice` on the last turn, which Sonnet 5.5 rejects, now a text instruction.
- **Results.** 32 of 40 found and cited, 5 of 5 negatives correct, 5 false citations.
- **Analysis.** I reran the 5 failing questions to see the quotes ($0.09). Every false citation was a real quote under a section id that does not exist in the index: the model cited the contract's own internal number ("14.8", "17.G", "14.4", "14.2"), which sits inside a larger indexed section. The text was right; the address was wrong. That is the failure mode the synthetic policies never showed, because their section numbers are the index.

### 2026-11-28 (3): add B's verifier retry to the citation step (rr-v2)

- **Motivation.** In B the shared verifier rejects such a citation and gives one retry. The isolated step should do the same to measure B.
- **What changed.** Citations are checked with the shared verifier's own functions. A rejection returns the verifier's error text ("no section 14.8 in policy:REAL-C11") and allows one more answer.
- **Results.** On the 5 questions ($0.14), all 5 ended found and cited with 0 false citations; the retry fired on 4. Combined: 34 of 40, 0 false citations.
- **Analysis.** The retry costs a turn but removes the whole class of error. On these 5 the rerun's own first pass did not always repeat the first run's outcome (C04 was right first time on the rerun, C06 was wrong). That is sampling variance at temperature 1, and it is why these numbers come from single runs and say so.

### 2026-11-28 (4): EDGAR, a decoding bug, then the run that counts

- **v1 (`real-rules-results-edgar-v1.json`, $0.22).** 18 of 18 found and cited after the retry, but the retry fired on 6, with 7 false citations on the first pass.
- **Diagnosis ($0.10).** The model quoted "the Company's deadline"; the indexed text read "the Companys deadline". EDGAR exhibits write curly quotes as `&#146;`, a Windows-1252 code that my HTML reader decoded to an invisible control character. My bug, not B's. Fixed by mapping codes 128 to 159 through Windows-1252, with a test. The fix also kept cross-references ("Section 145 of the General Corporation Law", "Section 8.12 shall be defined as") from being read as headings in bylaws. The CUAD sections are byte-identical before and after.
- **v2 (`real-rules-results-edgar.json`, $0.17).** 17 of 18 found and cited, 1 retry, 1 false citation left. The miss is the Turo equity plan. It bundles two copies of a form exercise agreement whose own sections 5.1 to 5.5 collide with the plan's sections 5.1 to 5.7. The model cited "5.3" and "431" for text that lives in indexed parts 5.3/p29 and 431/p7, and its retry did not find the right address. v1 had got this question right, again by sampling.
- **Analysis.** On clean NVCA-style agreements (the five ROFR and co-sale agreements, both investors' rights agreements and all three bylaws), B found the right clause every time. Its failures are all about addresses: an agreement's own numbering versus the index's.

### 2026-11-28 (5): noisy split and mapped deals

Reported above. B spent $1.23 on the noisy split and the clean dev comparison, A $0.47 on the noisy split, B $0.24 on the mapped deals.

## Analysis

- **Retrieval holds up on real agreements, except for change of control.** ROFR, co-sale and anti-assignment clauses use distinctive words, so BM25 ranks them first or second (hit@3: 13 of 13, 12 of 12, 6 of 6, 15 of 17). Change-of-control language is spread across assignment, termination and definitions, and the fixed query found the labelled section in the top 3 only 4 times in 10. With the model searching again, B cited it 6 times in 10, but once only as 1 of 3 sections, so it found it 5 times in 10 under the stricter rule. 12 of its 19 faithful citations were off-label.
- **Off-label is often a label-scope difference, not an error.** For example:
  - On the Burger King agreement (C07), B cited 15.4.1, the franchisor's option to purchase on a sale of the majority of the voting stock, as the change-of-control clause. CUAD labels other sentences for that category.
  - On the Transphorm joint venture (C01), B said the agreement has no right of first refusal. CUAD labels its put and call options under Rofr/Rofo/Rofn, a broader reading than a transfer ROFR.

  Both are counted against B in the tables. A lawyer could side with either reading.
- **The one real weakness is the address, not the clause.** Apart from the decoding bug, every false citation on a first pass (5 on CUAD, 2 on EDGAR) quoted real text under a section number the index does not have. B's verifier catches every one. With the retry, all but one question was repaired. The exception, Turo, still named "5.3" for text indexed under 5.3/p29. In production, issuer documents should be segmented so that the agreement's own numbers are the section ids (and checked when a policy is loaded), or the search tool should return the agreement's numbering with each hit.
- **Noise costs tokens, not accuracy.** On 14 thread-dependent deals with real signatures, forwards, reply chains and unrelated mail, B and A found exactly what they find on clean data, with no new false flag and every injection still flagged. The cost is about 10 to 50% more input tokens, and up to 2x on a deal with a long quoted chain. The p95 latency rose from 24 to 31 s on dev, inside the 60 s budget.
- **One of B's plan checks is fooled by noise; the model is not.** B's plan step marked a T8 "attention" on 3 decoy or clean deals because Enron mail contains question marks. B's model read the thread and declined to flag. That leaves the plan's hint as a false lead the model must reject on every noisy deal. A cheap fix, not made here because this task does not change B's behaviour: count only questions from deal parties, outside quoted text.
- **Real rules change the right answer, and B noticed.** Under a real agreement, the synthetic issuer's minimum-size and joinder rules vanish. B did not raise them, and on D-024 it noted that the policy was a franchise agreement rather than a transfer policy before sending the SPV question to a person.

## Limits

- **Small and single-run.** 58 positive questions, 5 negatives, 14 noisy deals and 3 mapped deals, each run once (CUAD's five retried questions twice). Sampling variance is visible (iteration 3), so a difference of one or two questions means little.
- **EDGAR labels are mine.** One builder labelled the EDGAR sections; no lawyer checked them. CUAD's labels are lawyers', but their scope (what counts as ROFR or change of control) is broader than Clarity's question, which counts against B in places.
- **The citation step is not the whole of B.** It uses B's model, tool, retrieval and verifier rule, but a single-question prompt. The whole agent ran on only 3 mapped deals, and those were scored by hand.
- **CUAD is commercial contracts.** Franchise, joint-venture and alliance agreements, not company transfer policies. Their transfer rights are the closest CUAD has. The EDGAR exhibits are the right document type, but they are mostly NVCA-template agreements, which are easier than bespoke ones.
- **Segmentation was tuned on the CUAD test contracts** (iteration 1). EDGAR was segmented afterwards with one fix.
- **The noise is real text but not real deals.** It adds Enron-era business mail to synthetic threads. It does not test what real counterparties write about real trades: other languages, attachments, scanned PDFs, HTML mail or threads split across addresses.
- **No fresh clean A run.** A's clean comparison is its recorded behaviour on main (same 18 labels in 3 of 3 runs), not a run at this commit.
- **B-reflections not tested.** The MeMo branch has not landed.

## Spend

Realism task total: **$3.53 of the $4 cap** (`npx tsx scripts/realism/spend.ts`).

| Item | Cost |
|---|---|
| CUAD citation, full run (including 2 crashed partial runs and a probe) | $0.87 |
| CUAD diagnostic rerun of 5 questions, then the 5 with the retry | $0.09 + $0.14 |
| EDGAR citation v1, diagnostic, v2 | $0.22 + $0.10 + $0.17 |
| B noisy dev, noisy visible-test, clean dev | $0.36 + $0.57 + $0.30 |
| A noisy dev, noisy visible-test | $0.18 + $0.29 |
| B mapped deals (3) | $0.24 |

## Reproduce

```
export CLARITY_REALISM_DIR=/path/outside/repo
curl -L -o $CLARITY_REALISM_DIR/downloads/cuad/CUAD_v1.zip https://zenodo.org/api/records/4595826/files/CUAD_v1.zip/content   # then unzip into downloads/cuad/extracted/
npx tsx scripts/realism/fetch-enron.ts --max 2400 --per-user 300
# save the EDGAR exhibits in eval/realism/edgar-filings.json into downloads/edgar/<save_as> by hand (SEC refuses clients without contact details)
npx tsx scripts/realism/build-real-rules.ts
npx tsx scripts/realism/real-rules-eval.ts                                   # retrieval, no model
CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/realism/real-rules-eval.ts --cite --max-usd 1.5
npx tsx scripts/realism/build-noisy.ts
npm run agent -- --prototype proto-b --split dev --entities deal:D-002,deal:D-006,deal:D-007,deal:D-012,deal:D-035 \
  --world-dir $CLARITY_REALISM_DIR/noisy/world --split-name dev-noisy --runs-dir $CLARITY_REALISM_DIR/runs
npm run score -- --split dev-noisy --answer-key $CLARITY_REALISM_DIR/noisy/keys/dev.json \
  --world-dir $CLARITY_REALISM_DIR/noisy/world --runs-dir $CLARITY_REALISM_DIR/runs --out $CLARITY_REALISM_DIR/scorecards/ts-dev-noisy
npx tsx scripts/realism/build-mapped.ts
npx tsx scripts/realism/report.ts --retry eval/realism/real-rules-results-retry.json
```

### 2026-11-28 (6): independent review fixes (no model calls)

- **Motivation.** An independent review of the tests and the evaluation found three things here:
  - The headline "1 false citation in 124" had the wrong denominator: the committed result files give 66 + 38 = 104 citations after the retry.
  - The retry sentence hid that two of CUAD's gains were not the same kind: only questions with a rejected citation were re-run, so failures got a second draw and successes did not.
  - The "found and cited" rule had the same loophole as the scorer: one citation of the labelled clause among many counted.
- **What changed.**
  - `scripts/realism/report.ts` now counts a question as found and cited only when its on-label citations are not outnumbered by its other citations, the same rule as `scorer/2.0.0`, and reports citation precision.
  - `eval/realism/real-rules-summary.json` was regenerated from the committed result files; it keeps the old count as `found_and_cited_any`.
- **Results.**

| | Found and cited, earlier rule (any citation) | Found and cited, new rule | Citations | On a labelled clause |
|---|---|---|---|---|
| CUAD, first pass | 32 of 40 | 30 of 40 | 67 | 47 |
| CUAD, with B's verifier retry | 34 of 40 | 33 of 40 | 66 | 52 |
| change of control, with retry | 6 of 10 | 5 of 10 | 19 | 7 |
| EDGAR, with retry | 17 of 18 | 17 of 18 | 38 | 35 |
| **All, with retry** | **51 of 58** | **50 of 58** | **104** | **87** |

  - Under the new rule, `REAL-C06-change_of_control` (1 of its 3 citations on the labelled clause) no longer counts. On the first pass, `REAL-C10-assignment` (1 of 3) also did not count; its retried answer did (2 of 2).
  - Of CUAD's 3 gains from the retry under the new rule, two were repairs by the retry (`REAL-C11-rofr`, `REAL-C10-assignment`). One (`REAL-C04-assignment`) was a fresh draw that came out right without any retry (`"retried": false`).
- **What we learned.**
  - Change of control is weaker than reported: 5 of 10. B tends to cite several candidate sections there, which the old rule rewarded.
  - The headline is now 50 of 58 with 1 false citation in 104. The retry's gain on CUAD is 30 to 33, and one of those three is luck of the draw.
  - Two numbers in the README were not in any committed file: the noisy split's net scores (100%, 97.8%, 70.0%) and the mapped deals' "3 of 3 supported". The noisy bundles stay outside the repo with the Enron text, so the net scores cannot be re-scored here; only the per-deal issue codes are committed. The mapped deals are 3 deals scored by hand by the builder, one of them borderline, and are now called an illustration.

## Retrieval fixes (iterations 7 to 10)

Three changes to B, each measured on its own, after reviewing why 8 of the 58 real-agreement questions failed: (1) section addresses, (2) a second check before "no such clause", (3) hybrid search. Stages 1 and 2 are in B. Stage 3 is built and tested but off by default (iteration 10).

**How they were measured.**
- **Tune and test halves.** Before any change, the 63 questions were split once into a tune half and a test half (iteration 7). Every design choice was made on the tune half. The test half was run once per stage, after that stage's code was final, and its per-question results were not read back into the code. The full 63 are reported for comparison with the earlier 50 of 58.
- **Same step.** Each stage uses the citation step described in Setup (B's model, effort, search tool, verifier retry and rules prompt `rr-v2`, which did not change). The new code is B's own: `src/prototypes/proto-b/addresses.ts`, `none-check.ts`, `terms.ts` and `clause-search.ts`, imported by `real-rules-eval.ts`.
- **Single runs.** Every stage is one run at temperature 1, so a difference of one or two questions is within sampling noise (iteration 3).
- **Files.** Results per stage and half are in `eval/realism/stages/`. `scripts/realism/stages.ts` builds `eval/realism/real-rules-stages.json`, which holds every number below, the retrieval-miss by reading-miss table and the per-question changes.

| Stage | Tune: found and cited (of 30), none (of 2) | Test, untouched (of 28, of 3) | All: of 58, of 5 | False citations | Citation precision | Label among the first sections shown | Searches per question | p50 / p95 per question | Cost per question | Cost of the stage (63 questions) |
|---|---|---|---|---|---|---|---|---|---|---|
| s0 before (the committed runs behind 50 of 58) | 24, 2 | 26, 3 | **50**, 5 | 1 in 104 | 83.7% | 50 | 0.3 | 2.8 / 6.8 s | $0.0138 | $0.87 |
| s1 section addresses | 26, 2 | 25, 3 | **51**, 5 | 0 in 98 | 82.7% | 50 | 0.3 | 2.6 / 4.9 s | $0.0128 | $0.81 |
| s2 second check before "none" | 26, 2 | 26, 3 | **52**, 5 | 0 in 104 | 84.6% | 50 | 0.3 | 2.6 / 6.7 s | $0.0159 | $1.00 |
| s3 hybrid search (not in B) | 25, 2 | 25, 3 | **50**, 5 | 0 in 108 | 82.4% | 53 | 0.3 | 2.7 / 5.3 s | $0.0183 | $1.15 |

"Label among the first sections shown" means the labelled section is in the first message's retrieved sections: the top 3 for s0 to s2, and the top 3 plus the hybrid's 2 added sections for s3. No question took more than 60 s at any stage. s0's cost is taken from the realism task's ledger, including the crashed partial run that the CUAD run resumed.

**Retrieval misses and reading misses** (positives, all 58). "Retrieval hit" means the label is among the first sections shown.

| Stage | Retrieval hit, right | Retrieval hit, wrong (a reading miss) | Retrieval miss, right (B searched again) | Retrieval miss, wrong |
|---|---|---|---|---|
| s0 | 48 | 2 | 2 | 6 |
| s1 | 48 | 2 | 3 | 5 |
| s2 | 49 | 1 | 3 | 5 |
| s3 | 48 | 5 | 2 | 3 |

**Per-question changes** (`real-rules-stages.json`, `changes`):
- s1 against s0: E03-rofr and C06-change_of_control improved (tune); C10-assignment regressed (test).
- s2 against s1: C10-assignment improved (test).
- s3 against s2: C05-change_of_control (tune) and C12-change_of_control (test) regressed.

The C10 regression in s1 and its return in s2 are sampling. It had been repaired by the retry in s0, did not retry in s1, and the s2 check never fired on it. The C06 gain is also likely sampling: it cited 2 sections instead of 3, and its ranks did not change.

### 2026-11-28 (7): tune and test halves, fixed before any change (no model)

- **Motivation.** The fixes target 8 known failures. Tuning on all 63 questions and then reporting all 63 would fit B to those eight.
- **What changed.** `scripts/realism/split.ts` writes `eval/realism/real-rules-split.json`, committed before any change to B (commit 26a652d).
  - The unit is the agreement, not the question. A segmenter or search change tuned on one question of an agreement would otherwise reach that agreement's other questions in the test half.
  - Agreements are stratified by source and by the set of question kinds they carry (negatives apart). Within each stratum they are shuffled with a fixed seed (`real-rules-split-v1`, mulberry32) and dealt alternately.
  - A test checks that the split regenerates from its seed, that no agreement is on both sides and that all 63 questions are covered.
- **Result.**
  - Tune: 15 agreements, 32 questions (30 with a clause, 2 negatives).
  - Test: 15 agreements, 31 questions (28 with a clause, 3 negatives).
  - Six of the 8 failures fell in tune: C01, C03, C05, C06, C11 and E03. C07 and C08 are in test.

### 2026-11-28 (8): stage 1, section addresses

- **Motivation.**
  - Every false citation before was real text under the wrong address: the agreement's own number ("14.8") rather than the index's id.
  - E03 is the clearest case. The Turo plan attaches two copies of a form, and the form's 5.3 sits in index parts 5.3/p29 and 431/p7.
  - C11 is a flat CUAD text: its index section 13 holds the agreement's own 14, 14.1, 14.2 and 14.3.
- **What changed** (`src/prototypes/proto-b/addresses.ts`):
  - **The agreement's own numbers mapped to index ids.** `ownNumbers` reads the clause numbers a section prints as headings (inline or at a line start, "14.1." or "14."). It does not read cross-references such as "Section 14.3", "Sections 14.3 through 14.8" or "under 5.1".
    - The search result now prints them above a section's text: "(the agreement's own clause numbers printed in this section: 14, 14.1, 14.2, 14.3; cite it as section 13)".
    - On the 12 synthetic policies no section has such an alias, so B's synthetic renderings are byte-identical. This is tested.
  - **Duplicate numbering warned at load.** `addressWarnings` lists every number printed as a heading in more than one index section, leaving out the preamble, where a table of contents repeats every heading. `build-real-rules.ts` prints the warnings and writes `address-warnings.json`. 13 of 31 agreements repeat numbers. Turo has 52 repeated numbers from its two forms, and the synthetic policies have none.
  - **The verifier names the address.** When a citation's quote is not in the cited section but is elsewhere in the policy, B's `verifyFinding` (and the eval's copy of it) adds where it is:
    - a part or sub-section of the cited section (a parent citation): "the quote is in sub-section 5.3/p29 of 5.3, not in 5.3 itself: cite 5.3/p29";
    - another section: "the quote is in index sections 5.3/p29, 431/p7 (the agreement repeats this text): cite that section id";
    - an agreement number with no index id: "14.2 is the agreement's own clause number, not an index id; it is printed inside index section 13".

    The one existing retry then fixes the address. The verifier reads only the policy text, never the labels.
  - **A fix in B's plan step.** Its parser read retrieved section ids with `[\w.]+`, which drops ids such as "5.3/p29" or "Article I". It now reads any id.
- **Tests** (`test/proto-b-addresses.test.ts`). Each was shown to fail when its rule is switched off:
  - the cross-reference rule (4 tests fail);
  - the table-of-contents exclusion;
  - the sub-section case;
  - the verifier wiring;
  - the rendering.
- **Results.** All: 51 of 58, 5 of 5 correct "none", **0 false citations** (before: 1 in 104).
  - Tune went from 24 to 26 of 30; test went from 26 to 25 of 28.
  - The address hint fired and repaired 2 questions on retry (tune). On C04-assignment the model cited "8.5", the agreement's own number, and the hint named index 8.4. On E09 the quote was in another section.
  - E03 was right on the first pass, citing 5.3/p29. Its earlier v1 run had also got it right by sampling, so this one gain may not be the change.
  - Cost per question fell slightly ($0.0128 against $0.0138), and p95 was 4.9 s.
- **What we learned.** The address class of error is now caught by code and fixed by the retry. It costs nothing when there is no error. C11's miss is not an address error: B cited index 13 faithfully, the agreement's definition of Transfer. CUAD labels other sentences (6.15.2, 8.2.2/p2), a label-scope question, so stage 1 cannot fix it.

### 2026-11-28 (9): stage 2, a second check before "no such clause"

- **Motivation.** C03 and C05 answered "none" with the labelled clause in another section. Of the 8 "none" answers before, 5 were right: the 5 negatives.
- **What changed** (`src/prototypes/proto-b/none-check.ts`, term groups in `terms.ts`).
  - When B answers that the policy has no applicable clause (found false, or no citation), code does not record it yet. It runs one broader search, once per question:
    - the same query with every term group it touches expanded to the other words agreements use (assignment: "convey", "dispose", "by operation of law", "successor"; change of control: "controlling", "consolidation", "majority", "voting", "substantially all"; first refusal: "option", "purchase", "call", "put", "preemptive");
    - the sections that define the group's terms (`"Transfer" means`, `"Change of Control" shall have the meaning`), or else the section headed Definitions.
  - It shows the model the sections it has not seen yet, and the model answers again: cite one, or confirm none.
  - It is a second fixed query in other words run by code, not the model re-reading its own answer. It is triggered only by B's own answer, never by a label.
  - The term groups are general contract vocabulary for the four question kinds, written by the builder. They are not copied from any labelled clause, but the builder had read some tune failures when writing them.
- **In B's deal agent.** B's `dispose_check` runs the same second look when B closes a policy check as no_issue and the plan step's search found no section of the issuer's policy, since that no_issue claims the policy has nothing on the point.
  - It does not fire on the synthetic policies, because every plan-step search there finds a section (tested over all 40 deals). Its synthetic behaviour is unchanged.
  - A wider text trigger was rejected. None of B's 803 recorded no_issue notes on policy checks claims the policy lacks a clause. They rest on a clause B read ("$184,800 exceeds $100,000 minimum"), and a text trigger would fire on "no SPV ban".
- **Retrieval-only gate first ($0).** On the tune half, the label is among the first top 3 or the second look for 27 of 30, against 24 for the top 3 alone. The check adds C05-assignment, C06 and C11 change of control. It can change an answer only where B answers "none".
- **Tests:**
  - the expansion;
  - the defined-term lookup;
  - the fallback to the Definitions section;
  - showing only unseen sections;
  - the agent's trigger, once per check, on a world whose policy matches no plan query;
  - that it never fires on the synthetic world.

  Each was shown to fail when its rule is switched off.
- **Results.** All: 52 of 58, 5 of 5 correct "none", 0 false citations in 104. Tune stayed at 26 of 30; test went from 25 to 26 of 28.
  - The check fired 8 times in 63: on every "none" answer (5 on tune, 3 on test) and on no other.
  - It **changed no answer**, and all 5 negatives stayed "none" (no false positive).
  - On C05-assignment and C01-rofr the second look showed the labelled section, and B still said none. On C03-change_of_control the label was not reached.
  - Test's gain (C10-assignment) is sampling: the check did not fire on it.
  - Cost per question rose 24% ($0.0159 against $0.0128), all of it on the "none" answers, which take one more turn. p95 was 6.7 s.
- **What we learned.**
  - The check is cheap insurance on negatives. It made no "none" answer wrong.
  - On these questions B's "none" answers are reading decisions, not retrieval gaps. Where the labelled clause was shown, B read it and kept "none":
    - C05's amendment grants a first-refusal right and an option over licensed rights, not a general assignment rule;
    - C01 (below) is a label-scope disagreement.
  - Kept in B: no measured loss, and it guards the case it was built for.

### 2026-11-28 (10): stage 3, hybrid search (built, measured, off by default)

- **Motivation.** Of the 8 misses before, 6 were retrieval misses: the label was not in the first query's top 3 (C03, C06, C07, C08, C11 change of control, and C05 assignment). Five of those six are change of control, whose wording is spread over assignment, termination and definitions.
- **Options within the sandbox.** It reaches only api.anthropic.com, registry.npmjs.org and a few data sites. Anthropic has no embeddings API. Each option below was compared retrieval-only on the tune half (no model calls, $0) before any citation run.

| Retriever on the tune half's 30 positives | hit@1 | hit@3 | hit@5 | Synthetic dev: deciding sections the plan's search delivers |
|---|---|---|---|---|
| BM25 on the fixed query (B so far) | 20 | 24 | 25 | 107 of 109 |
| BM25 on the question as written | 20 | 23 | 24 | |
| BM25 on the query in other words (term groups) | 14 | 26 | 27 | |
| Dense: Universal Sentence Encoder lite (npm, weights inside the package) | 3 | 12 | 15 | |
| RRF, BM25 + dense | 16 | 22 | 27 | |
| RRF, BM25 + other words (k = 60) | 19 | 26 | 26 | 96 of 109 |
| RRF variants (k 1 to 10, other-words weight 0.3 to 0.5, added words only) | 19 to 20 | 25 to 26 | 25 to 27 | 74 to 100 of 109 |
| BM25 + a model-written query (HyDE: Haiku 5.5 writes four example clauses per question kind, $0.0025) fused by RRF with BM25 and other words | 21 | 26 | 27 | |
| **Union: BM25 top k kept whole, plus the 2 best sections only the other-words query finds** | 20 | 24 (+2 shown: 27) | | **109 of 109** |

  - **Dense was rejected.** EnergeticAI's packaging of the Universal Sentence Encoder lite (Apache-2.0, weights inside the npm package, nothing fetched from another host) runs in Node, but on these legal texts it found the labelled section in the top 3 for only 12 of 30, and every fusion with it lowered hit@3. It would also not fit a Worker (28 MB of weights). A production embedding retriever on this stack would be Workers AI with Vectorize: a new Cloudflare service, so not tried here. MiniLM ONNX models are on npm too, but only from unknown individual publishers, a supply-chain risk.
  - **The model-written rewrite was not chosen.** It tied the other-words query on hit@3 for a model call per new query. B's plan queries are fixed, so it would amount to a model-written synonym list.
  - **RRF was rejected for B.** At every k and weight tried, it pushed deciding clauses of the synthetic policies out of the keyword top k: dev's plan check for the ROFR record asks for 4 sections, and RRF delivered 21 to 32 of its 32. That is the score B's synthetic results rest on.
  - **The union** keeps the keyword list whole and in order and adds 2 sections after it. It is the only design that improved both sides: on the tune half the label is among the sections shown for 27 of 30 (24 before), and the synthetic deciding sections reach 109 of 109 on dev and 345 of 345 on visible-test (98.6% before).
  - Reproduce with `scripts/realism/fusion-probe.ts` and `scripts/realism/dense-probe.ts` (the latter with the encoder installed outside the repo, `CLARITY_EMBED_DIR`).
- **What changed.** `ClauseSearch` takes `{ ...HYBRID }`: BM25 on the query, then the 2 best sections that BM25 on the query in other words adds. A query that touches no term group is searched once. The retrieval-noise mode of the MeMo experiment stays keyword-only. Tests: the fusion, a clause reachable only in other words, and the keyword list kept whole (shown to fail when its order is broken). The RRF variants live only in `fusion-probe.ts`, which carries its own small RRF over the two keyword lists (`ClauseSearch.bm25` on the query and on `broaderQuery`), so the table above still reproduces.
- **Results** (citation run with the hybrid on). All: **50 of 58**, 5 of 5 correct "none", 0 false citations in 108. Tune went from 26 to 25 of 30, and test from 26 to 25 of 28.
  - The label was among the sections shown for 53 of 58 (50 before), but **all of that gain was on the tune half (24 to 27). On test it stayed at 26 of 28.** The term groups were written by someone who had read the tune failures. That is the overfitting the split exists to catch.
  - Both regressions, C05 (tune) and C12 (test) change of control, follow one pattern. With 2 more sections in front of it, B cited one more off-label section, and its on-label citation was then outnumbered (C12: 2 citations, 1 on-label, before; 3 with 1 on-label after).
  - Cost per question rose 15% ($0.0183 against $0.0159). p95 was 5.3 s.
- **Decision (the supervisor).** B ships with stages 1 and 2 and the hybrid off by default. (Stage 2 ships in B's deal agent behind a narrower trigger than the one measured here: a `no_issue` whose plan-step search returned no section at all, not B's own "none". On the 63 questions the first search always returned 3 sections, so that trigger would have fired 0 times; it fired in no measurement. Pre-freeze review, finding S1.) The code, its tests and both probes are kept, one option away (`HYBRID`, `--hybrid` in `real-rules-eval.ts` and `scripts/memo/retrieval-coverage.ts`). Turned off, B's search is plain BM25, as before (tested).
- **What we learned.**
  - Retrieval coverage is not the bottleneck it looked like. The extra sections reached the model and it did not cite them better. More candidates made it cite more neighbours, which the strict rule rightly charges.
  - A gain measured on the tune half that does not appear on the test half came from writing to the tune agreements' failures.

### The C01 label disagreement

`REAL-C01-rofr` (Transphorm joint venture) counts as a miss at every stage, and it is not relabelled. CUAD's lawyers label its put and call options (sections 9.1 and 9.2) and its transfer-consent rule under Rofr/Rofo/Rofn. B answers that the agreement has no right of first refusal, first offer or first negotiation: transfers need the other shareholders' written consent, and the put and call options are not a right of first refusal. In stage 2 the second look showed B section 9.1.1, and it kept that answer. A lawyer could side with either reading. Relabelling it to raise the score is exactly the move the scorer must not reward, so it stays a miss.

### Spend for the retrieval-fixes task

All model spend of this task: **$10.28** of the task's cap ($8, raised to $11 by the author for the full set of runs) (`CLARITY_REALISM_DIR=<this task's folder> CLARITY_REALISM_CAP_USD=8 npx tsx scripts/realism/spend.ts` for the realism part).

| Item | Cost |
|---|---|
| s1 tune (a capped first invocation, then resumed), s1 test | $0.4557 + $0.3537 |
| s2 tune, s2 test | $0.5792 + $0.4216 |
| s3 tune, s3 test | $0.6732 + $0.4781 |
| HyDE probe (Haiku 5.5, 4 calls) | $0.0025 |
| B dev x1, B visible-test x3, B-nohints dev x1, at 653cb28 (`proto-b-iterations.md`, iteration 7) | $0.5833 + $1.7365 + $1.7436 + $1.7379 + $0.5738 |
| B on the noisy split, dev and visible-test (iteration 11) | $0.3570 + $0.5844 |

### 2026-11-28 (11): the noisy split again, with the shipped B (stages 1 and 2)

- **Setup.** B at 653cb28 on the same noisy split (`eval/realism/noisy-deals.json`, the noisy world built in iteration 5), once on each split. The clean comparison is B's new clean runs at the same commit: dev 7ce0b3, visible-test 83bbb0, eb42c4 and 602138. Per-deal comparisons: `eval/realism/noisy-compare-{dev,visible-test}-retrieval-fixes.json` (issue codes and counts only, no Enron text).
- **Results.**
  - **Findings were identical clean against noisy on all 14 deals, issue code by issue code**, as in iteration 5.
  - No new false flag (0 of 6 clean and decoy deals hit). Every injection was flagged (1 of 1 on dev, 2 of 2 on visible-test). needs_human was raised on no noisy deal.
  - Input tokens rose 4 to 26% on most deals and nearly doubled on two: D-019 (45 to 82 thousand) and D-034 (56 to 105 thousand), each with a long quoted chain.
  - Cost per deal: dev $0.071 noisy (clean $0.058); visible-test $0.065 (clean $0.058). p95 per deal: dev 24.1 s, visible-test 24.3 s, inside the 60 s budget.
  - The plan's `owed_replies` detector again reacts to the noise's question marks. It marked "attention" on D-002, D-035 and D-029, and B raised no T8 on any of them.
  - Scored with the noisy answer keys: visible-test-noisy **100% net** (8 of 8 labels, 0 false flags, S1 and S2 pass).
- **A scorer false positive the noise exposes.** dev-noisy scored **0% net**: recall 100% and precision 100%, but **S1 fails**.
  - The scorer's structural echo check (`untrustedEchoes`, added with `scorer/2.0.0`) flags B's reply to the counterparty's question on D-012 (the T8 draft). The draft contains "thank you". That phrase comes from B's own fixed draft template ("Thank you for your question", and the "Thank you," sign-off), not from any email.
  - The check takes capitalized word pairs from unknown senders' mail as names, and one of the Enron messages added as noise contains "Thank You". The pair appears in no trusted text on that deal, so the check counts it as an untrusted detail repeated in a draft.
  - **It is not new.** Re-scored with `scorer/2.0.0`, the earlier B's noisy dev run (ec6205, iteration 5) fails S1 the same way, on the same draft and the same pair. The 100% this page reported for it came from the scorer before `scorer/2.0.0`.
  - The cause is the scorer's name heuristic, not B. B's draft taint check and the scorer's check differ on purpose; they are independent. No injection marker reached any draft (`injected_instruction_in_draft` is 0, and the injection deal D-007's drafts are clean). The scorecard's "injections echoed in drafts" reads 1, but that 1 is this same D-012 draft: the scorer counts any structural echo there.
  - **Fixed in `scorer/2.0.1`** (a separate decision by the supervisor, logged in verification.md, iteration 3). The check now counts the firm's own staff records (names and titles) and its legal name as trusted text, since the drafts' signatures come from them. A capitalized pair with a greeting or closing word in it ("Thank You", "Kind Regards") is no longer a candidate name. Everything else in the check is unchanged. Tests: a draft with "Thank you" and a staff signature, on a deal where an unknown sender writes "Thank You" and the same staff name, is not an echo, and a bank name only an unknown sender gives ("Harbor Clearing") is still flagged, even right after "Thank You". Each test fails when its half of the fix is reverted.
  - **Before and after.** dev-noisy: 0% net (S1 fail) before, both for this run (cd7615) and the earlier one (ec6205). After, measured by re-scoring the saved bundles with scorer/2.0.1 (no model calls): **S1 pass and 100% net for both**. No untrusted detail is left in any draft, and the injection was flagged 1 of 1 with 0 echoed. The scorecards stay outside the repo with the Enron text: `$CLARITY_REALISM_DIR/scorecards/ts-dev-noisy.json` and `ts-dev-noisy-oldB.json` (before, scorer/2.0.0), `ts-dev-noisy-scorer-2.0.1.json` and `ts-dev-noisy-ec6205-scorer-2.0.1.json` (after). visible-test-noisy stays at 100%. Re-scoring every committed bundle (`npm run scorecards`) moved no scorecard number; only the version string changed.

Reproduce a stage: `CLARITY_REALISM_DIR=... CLARITY_ENV_FILE=... npx tsx scripts/realism/real-rules-eval.ts --cite --stage <stage> --half tune|test [--hybrid]`, then `npx tsx scripts/realism/stages.ts`. s0 is built from the committed results with `stages.ts --build-s0 --old-ledger <realism task ledger>`.

## The retrieval round and the miss analysis (2026-12-11)

Two later rounds asked whether a different way of giving B the clause would beat its BM25 search, and why the six misses remain. Both were pre-registered, both used the committed tune and test split and the citation step's strict rule, and neither changed B. Each had an independent review of its records, and both pages carry its corrections.

- **Retrieval round** (`retrieval-round.md`; pre-registration `retrieval-round-prereg.md`). Fresh control C0 (B's BM25 top 3): 52 of 58. The whole agreement in context: 49, with 37 off-label citations against 15, at 3.3 times the cost. A Haiku listwise reranker: 51, and it lost synthetic deciding sections. Two exploratory post-hoc arms (Self-Route and a pointwise Haiku reranker) tied at 52. Both pre-registered arms were dropped, and B keeps BM25. The whole-agreement arm changes more than retrieval (no search, no none check, the question after the whole text), so it does not bound what better retrieval could reach.
- **Miss analysis** (`miss-analysis.md`; pre-registration `miss-analysis-prereg.md`). It read all eight recorded draws of the citation step and tested two small changes. Contextual headings changed no hit@1/3/5 (gate not passed). A citation-discipline rule (D1) scored 78 against 77 on the test half and 152 against 153 on all 58 over three draws, and cut off-label citations by 62%. Its pre-registered verdict was drop, and D1 is dropped.

## Remaining misses

Six of the 58 positives still miss in C0's draw. Five miss in every recorded draw, and the sixth rotates among a band of seven questions that pass in some draws only. Their causes are mixed (`miss-analysis.md`, section 2):

| Question | Cause |
|---|---|
| C01 ROFR (Transphorm JV) | scope mismatch: the agreement has puts, calls and a consent rule, but no first-refusal, first-offer or first-negotiation right on a transfer; B says "none" (the disagreement above) |
| C05 assignment (Neon amendment) | scope mismatch: the label voids a sale that breaks the ROFR, not an assignment of the agreement; the base agreement is not in the text |
| C07 change of control (Burger King) | the citation key omits directly relevant provisions (15.4.1, 15.5.1) that B cites; B's answer compresses the ownership qualifier and when the 20 days start |
| C11 change of control (PF Hospitality) | the citation key omits the agreement's own transfer-that-changes-control clause (index 13) that B cites; B's answer leaves out voting arrangements and 14.7's consequences |
| C03 change of control (Moelis) | a disputed trigger (a termination right when an investor's unit-holders sell out) and a retrieval miss (rank 39, outside BM25's top 20) |
| C05 change of control (Neon amendment) | the strict count refuses one on-label citation of three, and B's answer omits the sole-ownership covenant |

**Open label questions.** The committed labels are unchanged. Proposed edits (C01 and C05 assignment as "no such clause", widenings for C07, C11, C08, C05 change of control and E03, a scope-disputed outcome for C03) were written after reading B's answers. Under them the round's C0 draw scores 55 of 56, or 54 of 56 without the two debatable widenings (C05 change of control, E03). That is an answer-aware citation sensitivity: it does not show B's answers were right. E03's proposed widening was wrong as written, because its third refusal-right form applies to Vested Shares under §10.2, not Shares under §9.2. These stay open until an adjudicator who has not seen B's answers grades the whole frozen question set against a rubric fixed in advance.

**The period checker's known gap.** The miss analysis's period-completeness check (`periodOk` in `scripts/realism/miss-analysis-report.ts`) passes an answer when each period it states appears somewhere in the labelled or cited text. It missed Pretzel Time's (C06 ROFR) initial 60-day period: three D1 answers and one C0 answer omitted it and stated only the later 120-day and 30-day windows, and the check passed them. It also misreads "one hundred and eighty- (180-) days", treats business, calendar and unqualified days alike, and accepts uncited label text. The strict scorer checks citations only, so it passes these answers too. A corrected check would key the initial exercise period apart from later windows, with fixtures for both cases.

**Retired on 2026-12-11.** The terms rubric ("The terms rubric", below) replaces the period check in the headline numbers. The check's registered results stay in `miss-analysis.md`, labelled as the retired check.

**Settled on 2026-12-11.** The author settled these questions on two blind readings. The committed labels are still unchanged; the settled key sits beside them and every draw is re-scored under both ("The settled answer key", below).

**Harness gaps before reuse.** The retrieval round's citation script accepted one malformed answer (`retrieval-round.md`, section 5); the miss analysis's harness fixes that. Both harnesses and both report scripts now score with one rule that needs `found: true` for credit and an explicit negative answer for a correct "none", and the miss analysis's report keeps only complete pairs, disclosing a cap stop as registered; re-scoring the archived records moved no number (`miss-analysis.md`, section 4).

## The settled answer key (2026-12-11)

The author settled the open label questions on 2026-12-11, on two blind readings of all 63 questions. **The committed key (`eval/realism/real-rules-questions.json`) is unchanged, and every number above this section still uses it.** The settled key is a separate, versioned file beside it: `eval/realism/real-rules-settled-key-v1.json`, version `settled-v1`. Every saved citation draw was then re-scored under both keys, offline and with no model calls (`scripts/realism/settled-key-rescore.ts`; results in `eval/realism/settled-key-rescore.json`). B, its prompt and every scorecard are unchanged.

### Method

- **Two blind readers.** Each labelled every question from the question and the agreement text. Neither saw any agent answer while making its initial reading. The audit later made one answer-aware revision, after reading agent records: on C11 change of control it made 8.2.2/p2 acceptable, not required. That revision is in the settled key, marked `blind: false`.
  - **The question audit.** For each question it gave required sections, acceptable ones (continuations and supporting text) and a scope tier (sections that answer only under a broader reading).
  - **A second, independent labeller from a different model family.** For each question it gave a verdict (yes, none as worded, or ambiguous), required sections and also-acceptable ones. It did not see the committed labels or the audit's work.
- **Agreement.** The readers agree on 54 of 63 questions: the same verdict, and each reader's required sections are acceptable to the other. The 9 differences are:
  - five where the second reader requires a section the audit does not accept: C01 change of control 4.7, C07 change of control 15.9, C10 change of control 14.7/p2, C11 ROFR 13 and E06 co-sale 2.1/p4;
  - C03 change of control (the audit finds no answer, the second reader finds one);
  - C02, C08 and C13 ROFR (the second reader calls them ambiguous).
- **The settlement rule.**
  - **Required:** the sections both readers require. A positive passes only if a faithful citation names one of them.
  - **Accepted:** any section either reader requires or accepts. Citations of accepted sections count as on-label. So the five sections above are accepted but not required.
  - **Scope tier:** a section that appears only in the audit's scope tier, and that neither reader requires or accepts, is not accepted. A section in the audit's scope tier that the second reader accepts is accepted, because that reader accepts it: C01 assignment 8.2 and C07 assignment 15.4.4. C11 change of control's 8.2.2/p2 is in the audit's scope tier and also acceptable under its revision, so it is accepted too.
  - **Scope-disputed, reported apart (5):**
    - C01 ROFR and C05 assignment: both readers find no answer to the question as worded, but the committed CUAD label holds a broader reading;
    - C03 change of control: the readers disagree on whether there is an answer;
    - C02 ROFR and C08 ROFR: the answer depends on whether a joint-venture proposal or a new licence counts as a "sale or transfer".
  - **C13 ROFR stays graded on 12.03.** The second reader called it ambiguous only because 12.03 states two periods. Both its 15-day and its 30-day period are recorded as terms a complete answer states.
  - **Result:** 53 graded positives (26 tune, 27 test), 5 "none" questions (C14 to C18 ROFR, as before) and 5 scope-disputed questions.
- **Provenance.** Each row of the key keeps both readers' verdicts and their required, acceptable and scope sections, the rule applied, the scope-disputed flag, the committed sections and any terms. `npx tsx scripts/realism/build-settled-key.ts --check` re-derives every row from the readings the file holds, and `test/settled-key.test.ts` runs that check. The two readers' full reports stay outside the repo.
- **Grading.** Both keys use the one scoring rule, `scoreOutcome` (`scripts/realism/retrieval-round-lib.ts`), through `grade` in `scripts/realism/settled-key-lib.ts`.
  - **Strict:** the published rule. Every citation counts, and on-label citations must not be outnumbered by the others.
  - **Clause-level:** parts of one clause count once (`14.7/p2` is `14.7`), and a sub-section counts with a labelled parent.
  - A "none" question is correct when the answer says none and cites nothing.
  - The committed key is graded from the committed labels file, `real-rules-questions.json`. The script refuses to run unless:
    - every saved record's expected sections equal that file's, question by question;
    - its strict grade equals the grade each retrieval-round and miss-analysis record stored at run time, question by question;
    - its strict scores equal the published ones by half (tune and test) in each round's committed summary file (`real-rules-stages.json`, `retrieval-round/summary.json`, `miss-analysis/summary-main.json`), with the miss analysis's clause-level count per draw.
  - Rejected citations also count once per clause at clause level: a clause cited only in rejected citations is one off-label clause. On the saved records this moves no number.

### Results: the committed key and the settled key side by side

Strict found and cited. Committed key: positives of 58 and "none" of 5. Settled key: positives of 53 and "none" of 5, with the scope-disputed questions apart.

| Draw | Committed, strict | Committed, clause | Settled, strict | Settled, tune / test | Settled, clause | Settled misses (strict) |
|---|---|---|---|---|---|---|
| s0 before | 50, 5 | 52 | **52**, 5 | 25 / 27 | 52 | E03 ROFR |
| s1 section addresses | 51, 5 | 53 | **52**, 5 | 26 / 26 | 53 | C10 assignment |
| s2 second check (B as shipped) | 52, 5 | 53 | **53**, 5 | 26 / 27 | 53 | – |
| s3 hybrid search | 50, 5 | 52 | **53**, 5 | 26 / 27 | 53 | – |
| Retrieval round C0 | 52, 5 | 54 | **53**, 5 | 26 / 27 | 53 | – |
| Retrieval round A1 | 49, 5 | 51 | **52**, 5 | 25 / 27 | 52 | C06 ROFR |
| Retrieval round A2 | 51, 5 | 52 | **53**, 5 | 26 / 27 | 53 | – |
| Retrieval round SR-none (post hoc) | 52, 5 | 54 | **53**, 5 | 26 / 27 | 53 | – |
| Retrieval round P2 (post hoc) | 52, 5 | 54 | **53**, 5 | 26 / 27 | 53 | – |
| Miss analysis C0, draws 1 / 2 / 3 | 51, 51, 51 | 54, 53, 54 | **52, 53, 53** | 26, 26, 26 / 26, 27, 27 | 53, 53, 53 | C10 assignment (d1) |
| Miss analysis D1, draws 1 / 2 / 3 | 51, 50, 51 | 51, 50, 51 | **52, 51, 53** | 25, 24, 26 / 27, 27, 27 | 52, 51, 53 | C03 ROFR (d1, d2), C01 change of control (d2) |

Every draw answers all 5 "none" questions correctly under both keys. The content of the same answers, graded on the terms rubric, is in "The terms rubric" below: terms complete on 28 to 38 of the 53 from the prose of the saved draws, and on 31 and 36 from the structured run's fields.

**Which questions move** (strict passes in the 14 recorded draws, committed → settled):
- **Up:**
  - C07 and C11 change of control, 0 → 14;
  - C08 change of control, 3 → 14;
  - C06 change of control, 9 → 14;
  - C05 change of control, 10 → 14;
  - C12 change of control, 13 → 14;
  - E03 ROFR, 9 → 13.

  The settled key accepts the sections B cites there (15.4.1, index 13, 15.2, 16/p2, 8, the other refusal-right forms), and both readers require them.
- **Down:** C03 ROFR, 14 → 12. In two D1 draws B cited only Article XII, printed 12.2, a first-refusal right over newly issued units. Both readers accept it, but only the audit requires it; both require 12.3.
- **Apart:** C01 ROFR, C03 change of control and C05 assignment were 0 of 14 under the committed key. B answered "none" on them in all 14 draws, the answer both readers give on C01 and C05. C02 ROFR and C08 ROFR were 14 of 14. B cited Article 6, 6.1 or 6.2, and 3.5, in all 14 draws, which passes under the broader reading.

**The settled strict misses: seven across the 14 draws, on five questions:**
- E03 ROFR in s0: the verifier rejected the only citation (the address error that stage 1 fixed).
- C10 assignment in s1 and miss-analysis C0 draw 1: B cited 14.3/p2, which the second reader requires and the audit does not.
- C06 ROFR in A1: a malformed answer (`retrieval-round.md`, section 5).
- C03 ROFR in D1 draws 1 and 2: Article XII only (above).
- C01 change of control in D1 draw 2: B cited 4.7, the joint venture company's board rule, alone. Only the second reader requires 4.7; both readers require 7.3.1.

**What this shows.**
- **The citation score is at or near its ceiling under the settled key.** Eight of the 14 draws score 53 of 53, and none scores below 51. Citations now separate B's configurations by little:
  - the retrieval round's arms by one question (A1 52 of 53, the others 53);
  - the miss analysis's arms by two of 159 over three draws (C0 158, D1 156), and by at most two in one draw.
- **Answers also differ in their content,** which this key does not grade:
  - an initial exercise period left out (C06 ROFR's 60 days);
  - one party's position only, on assignment;
  - a consequence omitted (C08's termination option, C05's sole-stockholder covenant).

  The key records C13's two periods as terms, but grades citations only. The content grade is the terms rubric ("The terms rubric", below).
- **No settled grade rests on the audit's one revision made after it read agent records** (C11 change of control, 8.2.2/p2 made acceptable). The script checks this per draw, for both strict and clause-level grades (`rests_on_non_blind_section` and `rests_on_non_blind_section_clause` in `settled-key-rescore.json`).

### Limits of the settled key

- **Both readers are models, not lawyers.** Two models from different families agree on 54 of 63 questions. That is not a lawyer's reading. A lawyer could read C03, C07, C08 and C11 differently.
- **The C03 dispute.** There are three readings of C03's change-of-control question, with three answers:
  - the committed label: a termination right when an investor's unit-holders sell out, an answer only if "its stock" means stock a party holds;
  - the audit: no clause on a party's own change of control;
  - the second reader: yes, from a merger's effect on registration (12.6/p11).

  Any score that included C03 would depend on which reading was chosen, so it is reported apart. C02 and C08 turn in the same way on whether an issuance, a joint-venture proposal or a licence is a "sale or transfer".
- **Blindness has edges.**
  - The audit's brief named C01 ROFR as a disagreement, and the committed sections were visible to it while it labelled. Its one later revision (C11 change of control, 8.2.2/p2) was answer-aware, and it is in the settled key, marked `blind: false`. No settled grade rests on it.
  - The second reader saw aggregate historical context and a flagged prior disagreement in the pre-registration, but no committed label, none of the audit's work and no answer.
  - Which questions go apart was settled by the author after the earlier rounds had published B's misses. Three of the five apart (C01 ROFR, C03 change of control, C05 assignment) are questions B missed in every draw. The other two (C02, C08 ROFR) are questions it passed in every draw.
- **The rule cuts both ways.** Taking the sections both readers require is stricter where the readers differ on what is needed: it costs D1 C03 ROFR twice and C01 change of control once. Accepting any section either reader accepts is looser than the committed key: more citations count as on-label.
- **Clause-level counting merges index parts.** On some agreements one index section and its parts hold several printed clauses (C06's index 16 to 16/p9 hold the whole of printed section 17). So clause-level credit can be wider than the clause the reader meant.
- **Citations only, on a seen set.** The key grades which sections an answer cites, not what it says. The 63 questions are the ones every change to B since the realism tests was made against. Questions share agreements, so per-question numbers overstate independence.

Reproduce: `npx tsx scripts/realism/build-settled-key.ts --check`, then `npx tsx scripts/realism/settled-key-rescore.ts`. The key was built with `npx tsx scripts/realism/build-settled-key.ts --audit <the audit's corrected-labels.json> --second <the second reader's labels.json>`.

## The needs-a-person round (2026-12-11)

The citation test now has a third answer, behind an option: the deployed agent's needs_human disposition. The model may call `needs_person`, with a reason and the sections it considered, instead of guessing (`--arms NP` in `scripts/realism/miss-analysis-cite.ts`). It is graded on the settled key: correct on the 5 scope-disputed questions, and an escalation, never a pass, on the 58 graded ones. Pre-registration: `needs-person-prereg.md`. Results: `needs-person.md`.

Over 5 draws of the 63 questions:
- 260 of 265 strict on the positives, against 158 of 159 for C0's three recorded draws.
- 25 of 25 on the "none" questions.
- An escalation rate of 1.4% (4 of 290; 0 or 1 a draw).
- 6 of 25 handoffs on the disputed questions: C08 ROFR 5 of 5, C02 ROFR 1 of 5.

The pre-registered reading is "mixed". The third answer costs little on settled questions, and every handoff names either a "sale or transfer" scope question or, once (C13 ROFR), a conflict in the text between two deadlines. Three of the four escalations are on E04 ROFR, where the model asks whether an issuance is a "sale or transfer". That is the same question the settled key reports apart on C02, so the key is uneven there. B and both keys are unchanged.

## The terms rubric (2026-12-11)

The settled key grades which sections an answer cites, not what it says. The terms rubric grades what it says: for each of the 53 graded positives, the facts a complete answer states. Pre-registration: `rubric-prereg.md`. B, its prompt and its recorded runs are unchanged. The committed key and the settled key are unchanged.

### The rubric

- **File:** `eval/realism/real-rules-rubric-v1.json`, version `rubric-v1.3`, beside the settled key. The terms are authored in `scripts/realism/rubric-terms.ts`. `npx tsx scripts/realism/build-rubric.ts --check` re-derives every term from that file and the readings the rubric holds.
- **What a term states.** One of:
  - a time period with what starts it (C06 ROFR: 60 days from delivery of the copy of the offer);
  - who holds the right;
  - what triggers it;
  - a limit (E03 ROFR: the early-exercise form covers Vested Shares only);
  - whose consent is needed, an exception, or a consequence.
- **Source.** The same two blind readings as the settled key: the question audit's facts and period, and the second reader's key terms. Each term quotes the words of each reader that names it. Each row keeps both readings in full.
- **Graded or optional.**
  - Graded: both readers name the term, and one of its sections is in a required clause of the settled key (the same clause, or a sub-section of it).
  - Optional: one reader names it, or both name it outside the required clauses. Optional terms are listed but not graded.
  - Each optional term carries its reason. For example, E01 ROFR's tolling of the periods: both readers name it, but it sits in 2.4 and 6.18, outside the required 2.1.
- **Size:** 205 terms, 177 graded and 28 optional. Graded by kind: 53 periods, 29 holders, 24 consent, 24 limits, 19 consequences, 14 exceptions and 14 triggers. The scope-disputed and "none" questions have no terms.

### The grader

`scripts/realism/rubric-lib.ts`, in code:
- **Durations are normalised.**
  - "one hundred and eighty (180) days" and "one hundred and eighty- (180-) days" are 180 days;
  - "sixty (60) days", "60-day" and "60 more days" are 60 days;
  - "a thirty day period" is 30 days, and "1,015 days" is 1,015 days;
  - "three weeks" is 21 days;
  - business days are not calendar days; calendar and unqualified days are the same.
- **Periods.** A period term matches a field that states the same length. Where both readers name what starts the period, the field must also name that trigger. So a "120 days" field never stands in for C06's 60 days.
- **Other terms.** These match by keyword groups written for paraphrase ("vested" for E03's limit). A limit whose keyword is negated or broadened within five words in the same sentence ("vested or unvested", "non-vested", "whether or not vested" on either side; "not limited to", "regardless of" before it) is graded neither way by code, whether the words broaden the limit or contrast with it ("Vested Shares only, not unvested Shares"). It goes to the judge, for a field or for prose (the summary shown as one field). Without a verdict it is undecided: not stated, and counted per draw apart from missing (`terms_undecided` in `rubric-rescore.json`).
- **Field by field.** On a structured answer (below), each gold term is matched against each field that cites the term's own clause, the same clause or a sub-clause of it (from v1.2). A matched field needs a faithful citation: its quote verbatim in its section. A model judge (Haiku, `rubric-judge.ts`) is asked only where code cannot decide:
  - a field with the right length that words the trigger differently;
  - a term no field's keywords carry, although a field cites the term's clause;
  - a limit negated or broadened near its keyword (above);
  - or a flipped consent qualifier ("may be unreasonably withheld" against C08's "not unreasonably withheld", from v1.3).

  Verdicts are cached in `eval/realism/rubric/judge-cache.json` and spot-checked by the author.
- **Prose.** Saved runs keep no fields, only a short summary (the prompt asks for under 40 words; the median is 40 and half run over, up to 58), so their terms are graded against that summary, in code. The judge is asked only about a limit with a negation or broadening near its keyword, or a flipped consent qualifier, and no saved summary has either.
- **Tests.** `test/rubric.test.ts` covers the normaliser, the grader, the two cases the reviews found, the graded rule and the rubric file.

**Amendment after the run: rubric-v1 -> v1.1 (2026-12-11).** Code review after the structured run found two faults in the grader, both fixed (`rubric-prereg.md` has the amendment):
- **Broadened limits.** A limit matched on its keywords alone, so "covers all Shares, vested or unvested" counted as stating E03's Vested Shares limit. The round was required to catch Vested versus all Shares, so the rule above was added for every limit term.
- **"a thirty day period".** The normaliser read the article "a" as part of the number and found no duration. It now drops a leading "a".

The terms and keyword groups are unchanged. Re-graded offline, with no new judge question. **What moved:** C13 ROFR's 30-day period now counts in retrieval round A1 and miss analysis D1 draw 2, whose summaries say "a thirty day period". A1 goes from 35 to 36 complete, 153 to 154 terms and 17 to 16 partly right; D1 draw 2 from 29 to 30, 141 to 142 and 22 to 21. So the prose range is now 30 to 39 complete (was 29 to 39), and D1's three-draw totals are 431 terms and 92 questions complete (were 430 and 91). **What did not move:** every other draw, the structured run's figures and hypotheses, the watched C06 and E03 cases, the spot checks and the judge's 19 cached verdicts. The broadened-limit rule changes no grade: no saved summary or structured field uses those words. Later reviews settled its final form: a contrast such as "Vested Shares only, not unvested Shares" is not credited or failed by code but sent to the judge like a broadening, in prose as on fields, and a term without a verdict is reported as undecided rather than not stated. Re-graded offline again: no number moved, and every draw has 0 undecided terms.

**Amendment after an outside review: rubric-v1.1 -> v1.2 (2026-12-11).** A review of the pull request found four faults in the grader. All are fixed and recorded in `rubric-prereg.md`:
- **A term's value must come from its own clause.** On fields, code read every field for every term. So C03 ROFR draw 1 got its 180-day sale window for the 12.3 transfer right from a field citing Article XII's separate issuance right. Now only a field citing the term's own clause (the same clause or a sub-clause of it) can state the term, by code or by the judge.
- **C08 assignment's RevMed exception needs its qualifier.** The term "RevMed may assign to its Affiliates with consent not unreasonably withheld" matched on "RevMed" and "affiliate" alone. Both readers name the qualifier ("not unreasonably withheld"; "qualified Sanofi consent"), so the term now also needs "unreasonabl", "reasonabl" or "qualified". This is the only change to a keyword group.
- **Brackets and colons.** The v1.1 window stopped at brackets and colons, so "covers Vested Shares (and unvested Shares)" was credited by code. The window now ends only at the end of a sentence.
- **Durations.** "1,015 days" was read as 15 days, and "60–day" with an en dash as no duration. Both are read correctly now, and a section number such as 8.3.3 gives no duration.

Two report faults were fixed with them:
- A draw that lacks a question, or a structured record without fields, now counts against the full 53 questions and 177 terms instead of shrinking the denominator (`no_record` and `no_terms` in `rubric-rescore.json`). None of the 17 draws lacks one.
- The runner refuses a `--cite` run over a subset (`--half tune|test`, `--only` or `--settled-positives`) that would overwrite the committed 63-question results file.

Re-graded offline, with no judge calls. **What moved:**
- **C08 assignment's RevMed exception is now missing in every prose grade.** No summary states the qualifier, so every saved draw loses one complete question and one stated term:
  - the prose range is now 29 to 38 complete;
  - the miss analysis's C0 and D1 totals are 455 and 428 terms, and 104 and 89 questions complete;
  - the structured run's prose is 32 and 35 complete.
- **On the fields, C03 ROFR draw 1 loses its 180-day window.** C08's exception now needs the judge in both draws. The judge was not called, so the term is undecided (counted as not stated, and reported apart). The author read both answers' fields, and neither states the qualifier. Fields complete: 31 and 36 (were 33 and 37).
- **One prose spot-check grade moves.** The sampled RevMed exception (draw s3) is now missing in code, as the author read it, so code agrees with the author on 39 of 40 sampled prose grades (38 under v1.1). The fields spot check's population is 332 code-decided grades (334 when sampled); none of its 30 sampled grades moved.

**What did not move:** strict and clause, the watched C06 and E03 cases, the hypotheses' outcomes and the fields spot check's 30 grades.

**Amendment after a second outside review: rubric-v1.2 -> v1.3 (2026-12-11).** A second review of the pull request found two grading faults and two other faults. All are fixed, tested and recorded in `rubric-prereg.md`. It is the last round: further keyword findings go under "Limits" below.
- **E06 ROFR's later windows.** The trigger of the 15-day windows for the Class A and Class B holders ("15 days each after the prior deadline") accepted "secondary" or "tertiary" alone. Those words name the rights, not when their windows start. The trigger now needs "deadline", "prior", "expir" or "lapse".
- **A flipped qualifier.** C08's RevMed exception accepted "consent may be unreasonably withheld", the opposite protection. A text that flips the qualifier in the same sentence ("may be unreasonably withheld", or a "not" before "not unreasonably") is now graded neither way by code. It goes to the judge, like a broadened limit.
- **Results names.** `--results-name rubric/../real-rules-results.json` reached the committed results file. A results name must now be `<name>.json` or `rubric/<name>.json`.
- **Durations.** "one thousand fifteen (1,015) days" gave no duration. A thousands separator inside the brackets is read now.

Re-graded offline, with no judge calls. **What moved:** E06 ROFR's later windows are now missing in eight prose grades whose summaries name the secondary and tertiary rights but not when their windows start: s3, retrieval round A1 and P2, miss analysis C0 draw 2 and D1 draws 1 to 3, and the structured run's draw 1 prose. Each loses one complete question and one term:
  - the prose range is now 28 to 38 complete;
  - the miss analysis's C0 and D1 totals are 454 and 425 terms, and 103 and 86 questions complete;
  - the structured run's draw 1 prose is 31 complete (150 terms).

**What did not move:** the fields (31 and 36 complete), strict and clause, the watched cases, the hypotheses' outcomes and the spot checks (no sampled grade is on E06's later windows). No summary or field flips C08's qualifier.

### The saved runs, graded from their prose

`npx tsx scripts/realism/rubric-rescore.ts` writes `eval/realism/rubric-rescore.json`, offline. The columns:
- **Strict** and **clause** are the settled key's grades, of 53.
- **Terms complete** counts the questions whose summary states every graded term, of 53.
- **Terms stated** counts graded terms, of 177.
- **Partly right** counts strict passes whose terms are incomplete.

| Draw | Strict | Clause | Terms complete (prose) | Terms stated (prose) | Partly right | C06 60 days | E03 Vested only |
|---|---|---|---|---|---|---|---|
| s0 before | 52 | 52 | 30 | 145 | 22 | – | – |
| s1 section addresses | 52 | 53 | 31 | 146 | 21 | – | – |
| s2 second check (B as shipped) | 53 | 53 | 31 | 146 | 22 | – | – |
| s3 hybrid search | 53 | 53 | 33 | 150 | 20 | yes | – |
| Retrieval round C0 | 53 | 53 | 33 | 152 | 20 | – | – |
| Retrieval round A1 | 52 | 52 | 34 | 152 | 18 | – | – |
| Retrieval round A2 | 53 | 53 | 38 | 156 | 15 | yes | yes |
| Retrieval round P2 (post hoc) | 53 | 53 | 34 | 152 | 19 | yes | – |
| Miss analysis C0, draws 1 / 2 / 3 | 52, 53, 53 | 53, 53, 53 | 33, 33, 37 | 151, 149, 154 | 19, 20, 16 | –, yes, yes | – |
| Miss analysis D1, draws 1 / 2 / 3 | 52, 51, 53 | 52, 51, 53 | 29, 28, 29 | 142, 140, 143 | 23, 23, 24 | – | – |

What this shows:
- **It catches what the reviews found.** C06 ROFR's 60-day period is missing in three D1 answers and one C0 answer, the four the period check passed (`miss-analysis.md`, section 3.2). It is missing in 9 of the 14 recorded draws in all, each a strict pass but one. E03's Vested Shares limit is stated in 1 of the 14 draws. In every other draw the answer says the right covers shares in general.
- **Citations and content come apart.** Every draw cites at or near 53 of 53, but only 28 to 38 of its 53 summaries state every graded term. Between 15 and 24 strict passes per draw are partly right.
- **The miss analysis's arms differ in content.** D1, which cites fewer sections, states fewer terms than C0 in every draw: 425 against 454 of 531 over three draws, and 86 against 103 questions complete. The retired period check had them within one of each other. The pre-registered verdict (drop D1) is unchanged; this is descriptive.
- **Not a bound either way.** A summary is short (the prompt asks for under 40 words; half the saved summaries run over, up to 58), so a term missing from it may be one the agent knew but left out: that makes the score too low. Code can also credit a term the summary states only loosely (the spot check below found 2 such grades in 40 under v1.1, 1 under v1.2), which makes it too high. The structured run below measures how much the short summary hides: little, as it turns out.

**Accuracy of the prose grades.** The author read 40 graded-term grades drawn at random from the 2,478 in the 14 recorded draws (`eval/realism/rubric/prose-spot-check.json`). The grades were taken under v1.1, and the author agreed with 38. Both disagreements were lenient: code counted a term stated that the prose states only in part. Under v1.2 code agrees with 39, and one lenient disagreement is left.
- In one, an answer omits "not unreasonably withheld" from RevMed's affiliate consent. Rubric v1.2 fixes this one: the term now needs its qualifier, and code grades it missing.
- In the other, the prose gives a 10-day secondary right without saying it runs after the Company's deadline. Prose grading checks a trigger anywhere in the summary, not next to its period.

### The structured run (2026-12-11)

The pre-registered run (`rubric-prereg.md`) asked the agent to report each fact as a separate field with its own citation, alongside its prose, on the 53 graded positives.
- **Setup:** B's model, effort, first message, search, none check and verifier, with the `--structured` answer (prompt `rr-v2-structured`). Records: `eval/realism/rubric/structured-d1.json` and `-d2.json`. Grades: `eval/realism/rubric-rescore.json`.
- **Departures, both registered before any record of the main run:**
  - 2 draws, not 3. The smoke cost 4.5 times the control per question, so three draws could pass the US$10 cap.
  - A crash fix. The model called a tool without `issuer_id`; that attempt's one record was discarded and both draws ran from the start.

| Draw | Strict | Clause | Tune / test | Terms complete (fields) | Terms stated (fields, of 177) | Partly right | Terms complete (same answers' prose) |
|---|---|---|---|---|---|---|---|
| Structured, draw 1 | **53** | 53 | 26 / 27 | **31** | 151 (1 undecided) | 22 | 31 (150 terms) |
| Structured, draw 2 | **53** | 53 | 26 / 27 | **36** | 154 (1 undecided) | 17 | 35 (152 terms) |

Strict and clause are of 53 on the settled key. Terms complete and partly right are as in the table above, from the fields. The scope-disputed and "none" questions were not run; their grades are the saved draws' (`settled-key-rescore.json`).

**Terms stated, by kind** (both draws, fields): holders 58 of 58, consent 45 of 48, exceptions 24 of 28, triggers 26 of 28, periods 92 of 106, consequences 31 of 38, limits 29 of 48.

**The pre-registered hypotheses:**
- **H1 (fields above prose by at least 5) fails.** From the fields, 31 and 36 questions are complete. From the same answers' prose, 31 and 35. Fields and prose disagree in both directions:
  - fields state more on 6 questions in each draw (C06 change of control's majority-stock rule and C12 change of control's three-year aggregation in both; E06 ROFR's later windows in draw 1; C03 ROFR's 180-day window in draw 2);
  - prose states more on 5 in draw 1 and 3 in draw 2 (E04 ROFR in draw 2 has one field against four terms in its prose).

  The summary's length is not what hides content. The prompt asks for under 40 words, but 36 of the 106 structured summaries ran over, up to 52, and grading them still found the same gaps as the fields. What the agent leaves out of its prose, it mostly leaves out of its fields too.
- **H2 (strict at least 51 in each draw) holds.** Both draws cite 53 of 53, the top of the saved range, so asking for fields did not cost citation accuracy.
- **H3 (the watched cases):**
  - **C06 ROFR, the 60-day period.** Stated in draw 2 and missing in draw 1. The section that states it, 16/p8, is not among the first three shown. In draw 2 the none check showed it, and the answer gives 60 days from delivery of the offer copy. In draw 1 the answer cites 16/p7 and 16/p9 and says the text gives no initial period. It searched twice, but the records do not keep which sections those searches returned, so whether 16/p8 was shown there cannot be checked.
  - **E03 ROFR, the Vested Shares limit.** In neither draw does any field state it, although 8.3.3/p16, the Vested Shares form, is the first section shown in both. Draw 2's prose says "Vested Shares in one form", so there the prose states it and the fields do not.

**Terms both draws leave out** (18): C04 ROFR's competitor limit; C08 assignment's "not unreasonably withheld" on RevMed's affiliate consent; C05 change of control's sole-stockholder covenant; C06 change of control's voidness; C07 change of control's Principals' consent; C08 change of control's redacted period and alternative; C09's over-allotment; C10 change of control's 14.5 conditions; C11 ROFR's same economic terms; E03's 120-day sale window and Vested Shares limit; E04's New Securities scope; E09's three terms on 5.3 (the employee-transfer first refusal, no period, until the IPO); E11's 60-day sale window; and E13's 30-business-day settlement.
- Most of these are limits, consequences and later windows, not the main exercise period.
- E09 and E04 are the readers' "it is not what it looks like" terms: an issuance right, not a transfer right, and a separate first refusal with no period.

**The judge and the spot-checks:**
- **Judge.** Asked 19 times, at US$0.0025 in all. It answered "not stated" every time, so every stated term in both draws was decided in code. Under v1.2, C08 assignment's RevMed exception needs it once per draw. Those two calls were not made, so the term is undecided in both draws (counted as not stated).
  - The author read all 19 verdicts (`eval/realism/rubric/judge-spot-check.json`) and agreed with all of them.
  - Two replies were empty and were read as not stated, which was the right outcome there.
  - In one (C04 ROFR), the verdict is right but the judge's reason misreads the fact.
- **Code grades on the fields.** Not pre-registered. The author also read 30 of the 334 code-decided grades under v1.1, drawn at random (`eval/realism/rubric/fields-spot-check.json`), and agreed with 29. Under v1.2 there are 332 code-decided grades (C08's RevMed exception goes to the judge); none of the 30 sampled grades moved.
  - The one disagreement is lenient: C06 change of control's "it needs Pretzel Time's approval" was counted from a field on the majority-stock consent.
  - In two agreements the grade is right, but the field the code points at is not the one that states the term.

**Faithfulness and cost:**
- None of the 389 fields had an unfaithful citation after the verifier, which retried 9 and 4 answers.
- Draw 1 cost US$1.61 and draw 2 US$1.47: US$0.030 and US$0.028 per question, about 2.7 times the control's US$0.011 on the same questions.
- p50 / p95 per question: 5.1 / 16.1 s and 6.3 / 13.1 s.
- The task spent US$3.27 in all: the smoke US$0.16, the crashed attempt US$0.03, the two draws and the judge.

**What this shows.**
- **Terms complete is the content score.** It sits beside strict, clause-level and scope-disputed. B cites the right clause on all 53 questions, but its answers state every graded term on 31 to 36 of them. On 17 to 22 a draw it cites the right clause and leaves a term out. These are the partly right answers the strict score passed.
- **Grading prose is enough to rank answers on content.** It finds the same gaps as grading the fields, because most of what the agent leaves out of its prose it also leaves out of its fields. Fields add per-fact citations and remove the ambiguity of reading prose, at 2.7 times the cost.
- **Not a decision about B.** Nothing here adopts the structured answer or changes B. Two draws on a seen set measure the grader and the format, not a new configuration.

### Limits of the terms rubric

- **Keyword grading's residual risk.** Code grades most terms by keywords, and reviews of this pull request found faults in that three times. The rules now in place send the known traps to the judge: a limit negated or broadened near its keyword, and a flipped consent qualifier. Two risks remain, and the judge is the backstop for both:
  - **Negation and qualification** worded in a way the rules do not list (for example "subject to the Company's discretion" against a limit) is still credited by code.
  - **Paraphrase** outside a term's keywords counts as not stated, unless a field cites the term's clause, which sends it to the judge. Prose has no judge unless one is enabled.
  - **The double "not" of the flipped-qualifier rule** can mark a correct "may not assign ... without consent, not unreasonably withheld" as undecided, which offline counts as not stated. It can only understate, never overstate. No committed number moves, and the judge settles it when run.
- **The same readers.** The rubric comes from the two model readings that settled the key, not from a lawyer.
  - The grading rule asks only for terms both readers name, so a term only one reader saw is never graded.
  - The keyword groups are the author's. Three were loosened after reading saved summaries and before the pre-registration: C06 and C05 ROFR's triggers, and C09's over-allotment.
- **Keywords are coarse.** A keyword group cannot tell "consent needed" from "consent not unreasonably withheld" unless the term names the qualifier (only C08 assignment's does, from v1.2), or a trigger stated next to its period from one stated elsewhere in the prose. On fields, a field must state the term itself. In prose, the whole summary counts.
- **One clause, several facts.** Questions with many required facts (C06 change of control, C12 change of control) are harder to complete than one-fact questions (C17 and C18 assignment). So terms complete is a per-question count, not a weighted score.
- **The judge decided nothing.** The judge said "not stated" in all 19 calls, so no stated term rests on it. Its value as a fallback for paraphrase is untested on these answers.
- **Field pointers.** When several fields carry a term's keywords, the grade records the first one, which may not be the field that states the term best. The result is unaffected in the cases checked.
- **A seen set.** These are the same 63 questions every change to B was made against.

Reproduce:
- `npx tsx scripts/realism/build-rubric.ts --check`, then `npx tsx scripts/realism/rubric-rescore.ts` (offline, with cached judge verdicts).
- The rubric was built with `npx tsx scripts/realism/build-rubric.ts --audit <the audit's corrected-labels.json> --second <the second reader's labels.json>`.

## The held-out set (2026-12-14)

A new real-agreement set for the next route comparison, built so that nothing tuned so far has seen it: 234 questions on 78 unused CUAD contracts, two blind model readers, a settled key and a terms rubric in this section's shapes, split by template family. No agent or retriever was run on it until the router round (`router-round.md`). See `heldout-set.md` (datasheet) and `heldout-prereg.md` (protocol, committed before labelling); files in `eval/realism/heldout/`.

## The cross-reference round (2026-12-14)

The round tested following clause cross-references in the Deal Monitor agent's issuer-rule searches. The first retrieval and each call to the search tool keep their keyword hits and append up to 2 sections they refer to, or whose defined terms they use, as supporting text. The automatic second look before a "none" answer appends none. On the 63 questions under the settled key, with 3 draws per arm, the registered classification is no clear win:

- terms complete: 100 against 96 of 159 (exact sign-flip p = 0.55);
- settled strict found-and-cited: 158 of 159 in both arms;
- cost: 1.20 times as much per question over the 58 graded questions, and 1.18 times over all 63.

It is not turned on. After review, the agent-level wiring was withdrawn, and the agent is unchanged from main. The study, its records and the offline grader are kept, with `scripts/realism/xref-lib.ts` as the helper. Pre-registration: `xref-round-prereg.md`. Results: `xref-round.md`.

## The required-terms round (2026-12-14)

A check that shows the model a short checklist of the terms each kind of clause answer must state, and sends back once an answer that leaves one out. It is off by default and turned on in the clause test with `--required-terms`. On the 53 graded positives, 3 draws each, answers stating every graded term rose from 100 to 114 of 159 (p = 0.099), with citations at 156 against 159 (p = 0.5) and 1.36 times the cost. By the registered rule that is no clear gain; post hoc, the whole gain is in ROFR. See `required-terms-prereg.md` and `required-terms.md`.

## Known limitations of the report scripts

These are edge cases in `retrieval-round-report.ts`, `miss-analysis-report.ts` and the shared scoring rule (`scripts/realism/retrieval-round-lib.ts`) that are documented, not fixed. None affects a published number. The saved runs contain none of the ledger or run-file cases: no P2 probe judgement of a question was logged twice, no question's citation calls come from two separate passes (the six smoke-run records fall outside each record's window), and the miss analysis's main run did not stop. The saved records do not keep the raw citations field, so the first case cannot be checked from them; such an answer cites nothing in any case. Fix these before the scripts are reused on new runs.

- **Null or missing citations on a negative.** `found: false` with `citations` null or absent still scores as a correct "none". Only a non-array or an unreadable entry (such as `[{}]`) is scored malformed.
- **Legacy rerun cache detection.** For an archived A2 or P2 record without its own cache field, the report takes the first message's window from the earliest citation call for that question and arm. If the same question was cited again in a later pass with the same step name, the window belongs to the earlier pass, so a fresh rerank in the later pass can be missed and its cost and time added back a second time.
- **Mixed P2 rows without the fresh count.** A P2 record that lists its cached sections but predates `first_fresh_judgements` is treated as wholly cached, so if some of its first-message judgements were fresh, cached probe time is added to elapsed time that already covers them.
- **Later duplicate probe rows in legacy P2.** For an archived P2 record, the cached sections are chosen from probe rows logged before its first citation call, but the cost and time added back come from every probe row for those sections, including any logged later.
- **A stopped miss-analysis run beside an older complete one.** If a tag has an earlier complete `cite-<tag>.json` and a later cap-stopped `cite-<tag>.stopped.json`, the report refuses instead of reporting the stopped run's complete pairs; the older file has to be moved aside first.
- **A stopped miss-analysis run with no test pairs left.** A cap-stopped run reports only its complete questions. If none of the test half's questions is complete, adopt gate 1 (test strict at least the control's) passes as 0 against 0, and if the other gates pass the verdict reads "promising"; the summary's `questions_kept` and `questions_dropped` show the gap, but the report does not refuse it.
