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
| **SEC EDGAR** | Pre-IPO right of first refusal and co-sale agreements, investors' rights agreements, a voting agreement and bylaws with transfer restrictions, filed as S-1 exhibits (list: `eval/realism/edgar-filings.json`) | Public filings. EDGAR full-text search (efts.sec.gov) accepted the generic client name `clarity-takehome-research`; the filing archive (www.sec.gov/Archives) refused it with HTTP 403 ("Undeclared Automated Tool"), since SEC asks automated clients for contact details. No personal name or email was sent. The captain chose to download the exhibits by hand. | Files outside the repo; the repo keeps the URLs, filing metadata and self-labelled expected sections |
| **Enron email corpus** (CMU, May 2015 release) | The first 2,400 messages in archive order (at most 300 per mailbox, 8 mailboxes), streamed from https://www.cs.cmu.edu/~enron/enron_mail_20150507.tar.gz; the rest of the 423 MB archive was never downloaded | Released for research by CMU; these are real people's emails. They are used only as background noise and **no Enron text is in this repo, its docs or its tests**. Only counts are reported. | Outside the repo only |

All downloads went into one folder outside the repo (`$CLARITY_REALISM_DIR`, here firstmate's `data/clarity-realism/`). The scripts parse them as text and never execute anything from them.

## Setup

PENDING
