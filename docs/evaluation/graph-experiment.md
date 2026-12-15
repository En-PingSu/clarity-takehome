# The graph experiment: a link table and a graph database for B's issuer-rule retrieval

This page tests one proposal for B's issuer-rule retrieval: build a graph over each policy's sections and defined terms, and after a search hit, follow one hop of links to add the attached definitions, referenced sections, sub-sections and amendments. The same graph goes into two stores: a link table in the SQLite / D1 database B already uses, and an embedded graph database. Both are measured on the 31 real agreements of the realism test (`realism.md`) and on the 12 synthetic policies. The page ends with a hypothesis: at what scale and complexity each kind of store fits.

B's default retrieval and prompt are unchanged. The graph lives in new modules (`src/graph/`), a new table (`migrations/0004_policy_links.sql`) and new scripts (`scripts/graph/`). Nothing in B reads them. Every number below comes from `eval/graph/*.json`, written by those scripts. **No model was called: every edge comes from code, and the retrieval tests cost $0.**

**Short answer.**
- One hop from B's top 3 raises hit@k on the labelled section from **50 to 54 of 58** (uncapped) or **53 of 58** (at most 3 sections added).
- **On this set, the graph adds nothing beyond showing more sections.** Taking FTS5's top 3 + n sections, with n set per question to what the graph added, gives the same hit@k: 54 of 58 (uncapped) and 53 of 58 (capped).
- **The two differ on 3 questions:**
  - Uncapped, the graph reaches C07 change of control (FTS rank 19, through a parent link) and the same-size BM25 list does not.
  - Capped, the graph reaches C01 change of control (FTS rank 7, through the sections that use a defined term) and the same-size BM25 list does not.
  - In both cases the BM25 list reaches C06 change of control (FTS rank 5) and the graph does not.
- The change-of-control mechanism in the proposal (definition section → the sections that use the term) works as described on C08. It does not reach C03, C06 or C11: their labelled text is 2 hops away, and a 2-hop expansion averages 42 sections, close to a whole agreement.
- Both stores return identical rows on every query. The link table answers a one-hop query in 0.44 ms at the median, LadybugDB in 7.7 ms. Both stay flat from 31 to 3,100 documents (797 thousand edges).
- The deal-side probe finds the one banned-competitor-affiliate buyer in the synthetic world as a two-hop link, in both stores. A check on the buyer's name alone finds none.
- **Round 2** (entries 3 and 4) tried four more variants on the retrieval worker's tune/test split: links between the parts of a long section, whole-section return, defined-term seeding, and a model-built rights-and-triggers layer (Haiku, every edge quote-checked). Results:
  - Two variants beat their same-size BM25 control on tune, by 1 and 2 questions.
  - Neither did on the test half.
  - In the citation run the model cited the same clauses either way in 40 of 41 pairs; the graph only saved it a search on 3 questions.
  - Round 2 spent $2.0133, $0.013 over its $2 cap, because of a broken spend guard (now fixed).
- **Round 3** (entry 5) built an entity graph for the transferee check (deal → buyer → owners and affiliates → a named competitor or restricted party → the policy section). It ran on a pre-registered stress set built by code, with 60 held-out cases.
  - The `graph` pipeline beat a BM25 control with the same number of added units: 14 against 20 false clears of 28 positives, no false flags, p = 0.03125. The graph arm also had longer contexts and a code-written path line, so this does not isolate edge quality.
  - With quote-checked Haiku edges, false clears fell to 1 of 28.
  - The frozen world has one such chain, and B already catches it. So the design is adopted as the next thing to test, after an ablation and once real ownership data exists. It is not built into B.
- **The ablation** (entry 6, `ownership-ablation.md`) has since run: the win belongs to the retrieval configuration, not the path line.
- **Recommendation:** do not add a graph to B before the freeze. If one is added later, the link table is enough at Clarity's scale, and the graph database is not worth its operational cost until the questions need variable-depth paths across many entities (see the hypothesis).

## 2026-11-28 (1): graph build, two stores, retrieval-only test

### Motivation

The realism test's 8 misses (`realism.md`; the split in the supervisor's renters comparison) are 6 retrieval misses and 2 reading misses:
- **6 retrieval misses** (the labelled section is not in the plan query's top 3): change of control on C03, C06, C07, C08 and C11, and assignment on C05.
- **2 reading misses**: C01-rofr (label scope) and E03-rofr (Turo, the address error).

Plain BM25 cannot follow "subject to Section 3.2" or "Change of Control has the meaning in Article I". A graph can. The proposal expected the graph to help on:
- C03, C06, C08 and C11 through the definition and the sections that use it;
- C05 through an amendment's "replaces" edge;
- C07 and C11 through parent and sub-section;
- E03 through "each section belongs to one document".

On the deal side, a buyer that is an affiliate of a banned competitor is a two-hop link (T9).

### What was built

**The graph** (`src/graph/extract.ts`), built by code from each policy's indexed sections. Node ids are `<doc_id>#<section>`, so every section belongs to exactly one document. Edges:

| Edge | From the text | Example |
|---|---|---|
| `contains` | numbering: "2.1" holds "2.1.1", "Article II" holds "2.1", "14.7" holds its parts "14.7/p2" | numbering only, no quote |
| `defines` | `"X" means`, `"X" has the meaning`, `(the "X")` | `"Transfer" means any sale,` |
| `uses` | the defined term written with its capitals in another section. Terms used in more than 25% of a policy's sections are not linked (fan-out guard) | |
| `refers` | "Section 3.2", "Sections 3.2 and 3.3", "Article XII". Resolved to the exact id, else the indexed section whose text holds the clause's own heading ("14.8" inside indexed 14.7), else the nearest indexed ancestor, else the sections under a group heading. References into another document ("Section 145 of the General Corporation Law", "of the Securities Act") are skipped | `address in Section 9.1. Periods` |
| `amends` | a reference followed by "is hereby amended / deleted / replaced / restated" | `Section 3.1 shall be` (amended) |

- **Quote check.** Every text edge carries the words that produced it, at least 20 characters. The words are checked with the shared verifier's own `quoteProblems`, the same verbatim check every citation passes. An edge whose quote fails is dropped. The test suite also checks that a fabricated edge is rejected.
- **No model edges.** No edge came from a model, so none needed a model-specific check. The proposal's "right triggered by an event" edges were not built: they would need either a model or a vocabulary of rights and events, and a hand-written vocabulary would be tuned to the four question kinds being tested.

**Store (a), the link table** (`src/graph/link-table.ts`): one `policy_links` row per edge, in the same database as `policy_sections`, with indexes on (doc, src, kind) and (doc, dst, kind).
- One hop is one fixed-shape SQL query per edge kind, run together and merged and ordered in code. It returns rows of (section, via, from), where via is one of: refers, definition, used_by, child, parent, next_part, prev_part, amended_by, amends. The timings on this page were measured with an earlier single statement, a `UNION` of those joins, which D1 rejects as too many compound-select terms on the demo's link table.
- Multi-hop reachability is a recursive CTE.

**Store (b), the embedded graph database** (`src/graph/graph-db.ts`): **LadybugDB** 0.22.3 (`@ladybugdb/core`), the maintained fork of Kùzu.
- An in-process property-graph database queried in Cypher. Its prebuilt binary comes from npm as an optional per-platform package, so it needs no download outside registry.npmjs.org, no server and no key.
- Kùzu itself was archived upstream in October 2025, and its WebAssembly package is marked "no longer supported" on npm. Ladybug's newest release was 3 days old (with nightly dev builds), so the pin is the 3-week-old 0.22.3.
- Schema: `Sec` and `Term` nodes; `CONTAINS`, `REFERS`, `AMENDS`, `DEFINES` and `USES` relationships.
- The one-hop query is seven `MATCH` branches joined with `UNION ALL`, each starting from a primary-key lookup on one hit.
- Multi-hop reachability is a variable-length match, `-[:CONTAINS|REFERS|AMENDS*1..d]->`.

**Retriever variants** (`src/graph/expand.ts`), fixed before the first run:

| Variant | Sections given to the model |
|---|---|
| `fts3` | B's ClauseSearch top 3 (B's default) |
| `hop1` | fts3 plus every one-hop neighbour of the 3 hits |
| `hop1cap3` | fts3 plus at most 3 neighbours: those that match the same query first (by BM25), then the others by edge priority (refers, definition, child, parent, amended_by, amends, used_by) |
| `ftsK:hop1` | **control:** FTS5's top 3 + n, where n is the number of sections `hop1` added for that question |
| `ftsK:cap3` | **control:** the same, matched to `hop1cap3` |

The controls are there because adding sections always raises hit@k. The question is whether links pick better extra sections than BM25's next ranks do.

**Two hit layers** (`scripts/graph/graph-eval.ts`):
- **id hit:** a labelled section id is in the set.
- **text hit:** the labelled text is inside a returned section's text, whatever its id. The labelled text is the first 100 normalized characters of each committed excerpt in `eval/realism/real-rules-questions.json`.

A check that runs first confirms that the labelled text of all 58 positive questions is found somewhere in its policy.

### Setup

- Corpus: the 31 segmented agreements and 63 questions from `scripts/realism/build-real-rules.ts` (58 with a labelled clause, 5 negatives). The 12 synthetic policies come from `data/world`.
- Index: B's own ClauseSearch over the 31 agreements, and the same fixed plan-style query per question kind. For every question the script checks that its full BM25 ranking starts with ClauseSearch's top 3.
- **No tune/test split.** The other worker's split of the 63 questions is not on main yet, so all 63 are reported together. The script uses `eval/realism/real-rules-split.json` automatically once that file exists. The variants and the extraction rules were written before any per-question result was seen. One extraction change, v2 below, came after the first run, and it was chosen on a label-free count.
- Latency: in-process, warm, on one laptop (Apple silicon, Node 24), 20 repetitions of each of the 63 queries. Machine-dependent.

### Results

**Graph build** (`eval/graph/graph-retrieval.json`, `build`):

| | Documents | Sections | Terms | Edges | Edges per document | Edges per section | Build time (code) |
|---|---|---|---|---|---|---|---|
| Synthetic policies | 12 | 252 | 65 | 301 (refers 216, defines 65, uses 20) | 25 (23 to 29) | 1.2 | 1.96 ms for all 12 |
| Real agreements | 31 | 2,156 | 1,099 | 7,966 (uses 3,974, contains 1,680, defines 1,306, refers 1,004, amends 2) | 257 (13 to 1,410) | 3.7 | 217 ms for all 31 (7 ms each) |

- **Cross-references.** On the real agreements, cross-references produced 1,006 edges to indexed sections (a reference to a group heading gives one edge per section under it):
  - 730 exact;
  - 30 to the section whose text holds the clause's own heading;
  - 177 to an ancestor;
  - 69 to the sections under a group heading.

  330 references could not be placed. Most point to a clause number the segmenter folded into a larger section without a heading at a line start. 177 references to other documents were skipped.
- **Amendments.** Only 2 amendment edges exist, both in E03. The C05 amendment adds a new section ("8. ADDITION OF RIGHT OF FIRST REFUSAL. The Distributor Agreement is hereby amended…") to an agreement that is not in the corpus, so there is no section to point at.
- **Checks.** Quote check: 0 edges rejected at build (`quote_recheck_failures` re-runs the same `quoteProblems` on the stored edges, so it cannot differ and is not an independent check). The independent check is in `test/graph.test.ts`, on the synthetic world: every defines or uses quote contains its term, and every refers or amends quote names a section number that leads to its target. Model edges: 0.

**Store load and query** (`eval/graph/graph-retrieval.json`, `latency_per_query`; `eval/graph/scale-probe.json`):

| | Link table (SQLite) | Graph database (LadybugDB) |
|---|---|---|
| Load, 31 agreements | 50 ms | 45 ms with COPY FROM CSV; 213 ms with row-by-row Cypher |
| One hop from 3 hits, p50 / p95 | **0.44 / 1.6 ms** | 7.7 / 8.9 ms |
| Reachable within 3 hops, p50 | 0.15 ms | 1.7 ms |
| FTS5 top 3 itself (for scale), p50 / p95 | 1.4 / 3.9 ms | (FTS stays in SQLite) |
| Rows equal between the stores | one hop: 63 of 63; reachable at depth 1 to 4: 63 of 63 each | |

**Scale probe** (`scripts/graph/scale-probe.ts`). The 31 graphs were copied under new document ids, so each document keeps its real shape while the corpus grows. p50 latencies:

| Copies | Documents | Sections | Edges | Load: link table | Load: graph DB (COPY) | One hop: link table / graph DB | 3 hops: link table / graph DB |
|---|---|---|---|---|---|---|---|
| 1 | 31 | 2,156 | 7,966 | 51 ms | 46 ms | 0.44 / 7.4 ms | 0.15 / 1.6 ms |
| 5 | 155 | 10,780 | 39,830 | 273 ms | 152 ms (row by row: 6.6 s) | 0.48 / 7.8 ms | 0.16 / 1.7 ms |
| 25 | 775 | 53,900 | 199,150 | 1.4 s | 0.6 s | 0.44 / 7.5 ms | 0.14 / 1.6 ms |
| 100 | 3,100 | 215,600 | 796,600 | 6.7 s | 1.7 s | 0.53 / 8.2 ms | 0.18 / 1.8 ms |

Two engineering findings on the graph database:
- Its row-by-row Cypher insert grew worse than linearly (213 ms to 6.6 s for 5 times the data). Its CSV bulk path did not.
- A `WHERE s.id IN $ids` filter scanned every node, so its latency grew with the corpus. An `UNWIND $ids` form was slower still. A primary-key lookup per hit was flat.

Neither shows up on 31 documents. They are the kind of tuning a graph database asks for and a table with an index does not.

**Retrieval, all 63 questions** (58 positives):

| Variant | id hit | text hit | Sections given (mean) | Characters given (mean) |
|---|---|---|---|---|
| `fts3` (B today) | **50** | 48 | 3 | 5,327 |
| `hop1` | **54** | 54 | 13.8 | 22,868 |
| `ftsK:hop1` (BM25 control, same size) | **54** | 54 | 13.7 | 23,954 |
| `hop1cap3` | **53** | 52 | 5.8 | 10,353 |
| `ftsK:cap3` (BM25 control, same size) | **53** | 52 | 5.8 | 10,046 |

- **id hit against text hit.** Text hit is below id hit for `fts3` on C01-rofr (18 labelled sections) and C10-assignment. The committed excerpts cover only the first 3 lawyer spans of a question, and on those two the returned labelled section holds a span with no excerpt. No question had the labelled text in the set under a different id, so the E03 kind of address error does not show up in retrieval.
- **By group.** Only two groups move: change of control goes from 4 of 10 (`fts3`) to 7 (`hop1`, `ftsK:hop1`) or 6 (`hop1cap3`, `ftsK:cap3`), and CUAD assignment from 15 of 17 to 16 in every variant. ROFR, co-sale and EDGAR stay at 100%.
- **Negatives.** On the 5 agreements with no ROFR, `hop1` adds 1 to 13 sections and `hop1cap3` adds 1 to 3. More text with no such clause is more room for a false "found". This was not tested with a model.

**Per question: what moved against `fts3`** (no question regressed in any variant):

| Question | FTS rank | `hop1` | `hop1cap3` | Matched BM25 controls |
|---|---|---|---|---|
| C01 change of control (already rescued by the model's own search) | 7 | in, position 27, used_by from definitions part Article I/p2 | in, position 6 | `ftsK:hop1` in; `ftsK:cap3` out |
| C05 assignment | 6 | in, position 4, **definition** ("Skunkware", defined in the labelled 8/p2, used by the hit 8/p4) | in, position 5 | both in |
| C07 change of control | 19 | in, position 8, **parent** of hit 15.5.1 (15.5) | out (15.5 matches the query poorly, so the cap drops it) | both out |
| C08 change of control | 6 | in, position 17, **used_by** (hit Article I/p4 defines "Change of Control"; 12.2 and 12.3/p2 use it) | in, position 6 | both in |
| C06 change of control | 5 | out | out | **both in** |

**The proposal's expectations against what happened:**

| Miss | Expected help | What happened |
|---|---|---|
| C08 change of control | definition and its users | **Reached** as described: the top hit is the definition, and used_by brings in the termination sections. But BM25 rank 6 gets there too |
| C03, C06, C11 change of control | definition and its users | **Not reached.** The labelled section is 2 hops away. On C06 the hit 16/p8 and the label 16/p6 are parts of one long section and meet only through their parent. On C03 and C11 the top 3 are in unrelated sections. C06 is at BM25 rank 5, so the bigger plain list gets it |
| C05 assignment (in an amendment) | amendment replaces section | **Reached, but through a definition, not an amendment.** The amendment adds a section to an agreement that is not in the corpus, so there is nothing for a replaces edge to point at |
| C07 change of control | parent / sub-section | **Reached uncapped only**, through the parent (position 8). The 3-section cap drops it |
| C11 | parent / sub-section | Not reached (above) |
| E03 duplicate 5.3 (reading miss) | each section in one document | **Not addressed.** The label is already at rank 2. The two colliding 5.3s are in *one* exhibit (an equity plan with two copies of a form agreement bundled in), so a document-membership edge cannot tell them apart. The fix is the section-address work |
| C01-rofr (reading miss) | none expected | Label at rank 1; a label-scope question |

**How far the misses are from the hits** (diagnostic only, never used to retrieve; `label_hops_from_top3`). Shortest path from any top-3 hit to a labelled section over all edge kinds, in either direction:
- 0 hops: 50 questions;
- 1 hop: 4 (C01, C05, C07 and C08);
- 2 hops: 4 (C03 assignment and C03, C06 and C11 change of control);
- none further.

The undirected neighbourhood of the 3 hits holds on average 11 sections at radius 1 (p95 27, max 78) and **42 at radius 2 (p95 131, max 185)**. The agreements average 70 sections, so a 2-hop expansion means giving the model most of the agreement.

**Deal-side probe** (`scripts/graph/deal-probe.ts`, `eval/graph/deal-probe.json`; a demonstration, since the synthetic world has one such buyer):
- **Links**, built by code from the world, each checked verbatim:
  - deal → buyer party;
  - party → its own name as an organisation;
  - party → the organisation named in its `affiliation` field ("wholly owned subsidiary of X");
  - policy section → each competitor it names ("competitors include X, and any entity controlling…").
- **Query:** a deal whose buyer reaches, through the name and affiliate links (up to 4 hops), an organisation that a section of the *deal's own issuer policy* names as a competitor. In SQL it is a recursive CTE; in LadybugDB it is a variable-length `MATCH`.
- **Result:** both stores flag **1 of 40 deals**, by the two-hop path `party:P-058 -affiliate_of-> Cindervale Analytics, Inc. <-names_competitor- policy:ISS-01#6.2`.
  - It is the only T9 label in the dev and visible-test keys that cites a competitor clause.
  - No other deal is flagged.
  - Matching the buyer's own name against the competitor lists flags 0, because the buyer is "Cindervale Strategic Investments LLC".
- **Timing:** one cold run, 0.25 ms in SQL and 19 ms in Cypher (the Cypher time includes compiling the query).
- **Limits:** with one positive and no decoy affiliate, this shows that the path query works, not how accurate it is. B already catches this T9 from the same two fields, with the model reading them.

### Analysis

- **The graph does not beat BM25 at the same prompt size here.** Both rise from 50 to 53 or 54. The gain is more context, and BM25's ranks 4 to 6 are as good a source of extra sections as the links. The proposal's change-of-control path does what it says on C08. But C08's clause was at BM25 rank 6 anyway.
- **The graph's unique wins are structural.** C07 is the clearest: rank 19 in BM25, one parent link away from a hit. This kind of win would grow with long, deeply nested agreements, and would shrink if the index returned whole clauses instead of parts. Three of the four unreached misses have their labelled text in a continuation part (`/pN`) of a long section. Siblings of one section meet only through the parent, so they are 2 hops apart.
- **Post-hoc and untested:** a "next part of the same section" link, or returning a whole section when one of its parts hits, would put those at 1 hop. It was not tried. With no held-out half on main, any rule written after reading these misses would be tuned on the same 63 questions.
- **The expected help mostly did not land as expected.** 1 of 4 definition cases was reached, 1 of 1 amendment case was reached but through a different edge, and 1 of 2 parent cases was reached, uncapped only. The proposal's mechanism was right on every case it reached. The misses come from the corpus: labels in continuation parts, an amendment to an absent agreement, a duplicate inside one exhibit.
- **The stores agree exactly,** and both are fast enough that latency does not decide between them. At this size the differences are the build path, the query language and the operational cost.
- **Citation step (step 4 of the plan): not run, by decision.** The plan allowed one small citation run (cap US$2) only if retrieval improved on the tune half. There is no tune half on main yet. On all 63, the graph matches the same-size BM25 control on hit@k (54 and 53 of 58), so it adds nothing beyond showing more sections and a citation run could not credit the graph with any gain. The supervisor chose to skip it.

### 2026-11-28 (2): v2 extraction, the clause heading inside a larger section (no model)

- **Motivation.** v1 left 345 cross-references unresolved (against 990 cross-reference edges placed), a label-free count. Many named a clause number that the segmenter had kept inside a larger section's text instead of making it an id.
- **What changed.** Before falling back to an ancestor, a reference now resolves to the indexed section whose text holds the number as a heading at a line start. If more than 2 sections hold it, the reference stays unresolved.
- **Results.** 30 references resolved this way, and unresolved fell from 345 to 330. Retrieval was unchanged on every question and every variant (v1 is kept outside the repo, in the supervisor's `data/clarity-graph-experiment/graph-retrieval-v1.json`).
- **Analysis.** Most unresolved references point to numbers the segmenter merged without any heading a code rule can find. The section-address work fixes this at the source, not in the graph.

## 2026-11-28 (3): round 2, frozen before any result

The author approved a second round. This entry was committed before any round-2 code ran, so the variants, controls and gate below could not be chosen from their results. Results follow in a later entry.

### Where the round-2 ideas came from (disclosed)

All three ideas come from reading round 1's misses. Round 1 reported all 63 questions together, so those misses include test-half questions:
- C07 and C08 are in the test half;
- C01, C03, C05, C06 and C11 are in the tune half.

The test half is therefore not fully unseen: it shaped which ideas were tried, though not the rules or numbers below. Round 2 reports tune, test and all 63 separately, and reads the test half only once, after the variants are frozen.

### Split

The retrieval worker's tune/test split, committed byte-identical at `eval/realism/real-rules-split.json`, with its seed and method in that file. It splits by agreement:
- tune: 15 agreements, 32 questions;
- test: 16 agreements, 31 questions.

### Variants (frozen)

Every variant starts from B's ClauseSearch top 3 for the same fixed query (`fts3`).

| Variant | What is added to the top 3 | Cap |
|---|---|---|
| `parts-cap3` | Round 1's one-hop neighbours, plus a new code-built `next_part` link between consecutive parts of one section ("14.7" → "14.7/p2" → "14.7/p3"), followed both ways. Ranked as in round 1's `hop1cap3`: neighbours matching the query first (BM25), then the rest by edge priority, with next and previous parts placed after parent | 3 sections |
| `whole` | Each top-3 hit is replaced by its whole section: the base section and every one of its `/pN` parts, in document order (a hit with no parts stays as it is) | none; the size is whatever the sections hold |
| `terms-cap3` | Term-entry seeding: defined-term nodes whose name matches the question are seeds, and the sections that define or use them are candidates. Ranked by BM25 for the query; candidates with no BM25 match come after, definers before users | 3 sections |
| `rights-cap3` | A model-built rights-and-triggers layer (below): sections holding a right or trigger whose name matches the question. Ranked by BM25; candidates with no BM25 match come after, in document order | 3 sections |

**Name matching** (used by `terms-cap3` and `rights-cap3`, fixed now):
- The question text and the fixed query are tokenized like ClauseSearch's `ftsQuery`: lowercase, alphanumeric tokens, stop words dropped, the light suffix strip.
- A name's tokens are tokenized the same way.
- A name matches when at least half of its tokens, and at least one, equal a question token on their first 5 characters.

**The model-built layer** (`rights-cap3`):
- A cheap model (Claude Haiku 5.5, effort low) reads every indexed section of the 31 agreements. For each section it lists the rights a party holds and the events that trigger them, each with a verbatim quote from that section.
- **Every edge is checked by the shared verifier's `quoteProblems` before it is kept.** An edge whose quote fails is dropped and counted.
- Every kept edge is labelled `origin: model` with the model id.
- The spend for the whole round is capped at US$2 by `--max-total-usd`.

**Controls:**
- Every variant gets a same-size BM25 control: FTS5's top 3 + n, where n is the number of sections the variant added for that question (`ftsK:<variant>`).
- For `whole`, n is the number of sections in the variant's set minus 3.

**Metrics:**
- id hit and text hit, as in round 1, on positive questions;
- sections and characters given;
- for each variant, against `fts3` and against its own control: the questions it improved and regressed, with their ranks.

They are reported for tune, test and all 63.

**Gate for a citation run** (fixed now):
- A variant earns a citation run only if it has **strictly more id hits than its same-size control on the tune half**.
- The run uses that variant and its control on the tune half only, within what is left of the $2 cap.
- If no variant passes, no citation run is made.

**Tuning:** the rules above are final for round 2. If a bug is found during the tune-half run, the fix and its effect will be recorded as their own entry, measured on tune only, before the test half is read.

## 2026-11-28 (4): round 2 results

### What was built

The variants are exactly those frozen in entry 3 (`src/graph/round2.ts`, `src/graph/round2-retriever.ts`). The retrieval test (`scripts/graph/graph-eval-r2.ts`) and the citation run (`scripts/graph/graph-cite-r2.ts`) share one builder, so the model saw exactly the sections the retrieval test scored.

- **`next_part` links.** 885 code-built links between consecutive parts of a long section, in both stores. Round 1's graph builds without them, so its results are unchanged. The one-hop rows are equal between SQL and Cypher on 63 of 63 questions.
- **The model-built rights-and-triggers layer** (`scripts/graph/build-rights.ts`, summary in `eval/graph/rights-summary.json`):
  - Claude Haiku 5.5 read all 2,156 sections in 236 calls, for **$0.24**.
  - It proposed 2,636 edges and **2,079 were kept**: 1,148 rights and 931 triggers, on 1,183 sections.
  - **557 (21%) were dropped by code**:
    - 291 because the quote was not verbatim in the named section (`quoteProblems`);
    - 245 because the named section does not exist, mostly the agreement's own clause number instead of the index id, the same address error as the realism test;
    - 14 because the kind was neither right nor trigger;
    - 7 duplicates.
  - Every kept edge is stored in `policy_links` with `origin = 'model'`. The edges and their quotes stay outside the repo.
  - The pre-registration said "effort low". That setting was not sent, because the rights build copied the MeMo build's call shape (a forced tool call with no effort setting). The model ran at its default.

### Results (retrieval; `eval/graph/graph-retrieval-r2.json`)

id hit on labelled sections, with each variant next to its same-size BM25 control:

| Variant | Tune (30 positives): variant / control | Test (28): variant / control | All 58: variant / control | Sections given (all, mean) |
|---|---|---|---|---|
| `fts3` (B today) | 24 | 26 | 50 | 3 |
| `hop1cap3` (round 1) | 26 / 26 | 27 / 27 | 53 / 53 | 5.8 |
| `parts-cap3` | 26 / 26 | 27 / 27 | 53 / 53 | 5.8 |
| `whole` | 26 / **27** | 26 / **27** | 52 / **54** | 9.5 |
| `terms-cap3` | **25** / 24 | 27 / 27 | 52 / 51 | 5.0 |
| `rights-cap3` | **27** / 25 | 26 / **27** | 53 / 52 | 5.4 |

- **Gate on tune:** `terms-cap3` (25 against 24) and `rights-cap3` (27 against 25) passed. `parts-cap3` tied its control and `whole` lost to it.
- **Test half, read once after the variants were frozen:** no variant beats its control.
  - `terms-cap3` ties it.
  - `rights-cap3` and `whole` each lose one question, C08 change of control, which BM25 rank 6 reaches and they do not.
  - No variant regressed against `fts3` on any half.

Where each variant and its control differ (all 63):

| Variant | Only the variant finds | Only the control finds |
|---|---|---|
| `parts-cap3` | C01 change of control (FTS rank 7) | C06 change of control (FTS rank 5) |
| `whole` | none | C01 and C08 change of control (FTS ranks 7 and 6) |
| `terms-cap3` | C01 change of control | none |
| `rights-cap3` | C01 change of control; C03 assignment (FTS rank 15, through the model-built "consent to assignment" and "assignment without consent" edges on its labelled section) | C08 change of control |

- **`next_part` links did not reach C06.** The hit is part 8 of section 16 and the label is part 6, two parts away, so one hop over next/previous parts does not get there.
- **`whole` does reach C06** (and C05), but at 9.5 sections it loses two questions to a BM25 list of the same size.

### Results (citation run on tune; `eval/graph/graph-cite-r2.json`)

The gate allowed a citation run for `terms-cap3` and `rights-cap3`.
- **Setup:** the realism test's citation step (B's model Sonnet 5.5 at effort medium, prompt rr-v2, the shared verifier with one retry, the strict found-and-cited rule). The only change is the first message, which carries the arm's sections.
- **Questions:** every tune question where a variant's sections differ from its control's, 41 pairs in all (15 for `terms-cap3`, 26 for `rights-cap3`). All 41 ran.
- **No negatives:** no tune negative had different sections between the arms, so the false-"found" risk from extra sections was not tested.

| | Questions | Found and cited: variant / control | False citations: variant / control | Searches by the model: variant / control | Cost: variant / control |
|---|---|---|---|---|---|
| `terms-cap3` | 15 | 11 / 11 | 1 / 2 | 9 / 11 | $0.43 / $0.44 |
| `rights-cap3` | 26 | 23 / **24** | 2 / 0 | 5 / 8 | $0.42 / $0.48 |

- **The outcome was the same in 40 of 41 pairs.** The only difference is E03-rofr (Turo, the address-error question). The rights arm's retry still cited "5.3" for text indexed at 5.3/p29; the control arm cited 5.3/p29 correctly. That is the known address failure and sampling, not a retrieval difference: both arms had the labelled section.
- **Where the graph gave the labelled section and the control did not** (C01 change of control for both variants, C03 assignment for `rights-cap3`), the control's model found it with its own search and cited the same sections. The graph saved it 1 or 2 searches: 1 turn against 2 or 3, and $0.009 to $0.015 against $0.019 to $0.038 per question.

### Spend, and a guard that failed

**Round 2 spent $2.0133 against its $2 cap: $0.0133 over.** The Haiku rights layer cost $0.24 and the citation run $1.77.

The pre-call guard in both scripts priced a worst-case call by passing a raw usage object to `costUsd`, which reads normalized fields. The estimate came out as `NaN`, and "spend + NaN > cap" is never true, so the guard never fired. The rights build stayed far under the cap anyway; the citation run went over on its last pair.

Fixed: `worstCaseUsd` in `src/graph/round2.ts` prices through `normalizeUsage` and throws on a result that is not a positive finite number, so a broken estimate stops the run instead of disarming the guard. `test/graph.test.ts` checks it against the price table. The guard is per call: the rights build checks before each call, and the citation run checks before every turn of each arm (as well as once per pair), stopping cleanly and recording the arm and turn in `stopped_before`. Output is priced at the call's full `max_tokens` (8,000 per turn in the citation run). Input is estimated at 3.5 characters per token of the conversation, system prompt and tools; that is a heuristic, not a strict bound, so the guard keeps spend near the cap rather than proving it can never pass it. No model call was made after the fix.

### Analysis

- **No round-2 variant adds anything over a same-size BM25 list that holds up.** The two tune passes were 1 and 2 questions. On the test half they turned into a tie and a loss. In the citation run they made no difference to what the model cited: the control's model searched again and found the same clauses.
- **What the graph does buy is a shorter path.** When it hands the model the clause, the model searches less: 5 searches against 8 for `rights-cap3` and 9 against 11 for `terms-cap3`, and cost per question 12% and 4% lower. That is an efficiency gain on a handful of questions, not an accuracy gain.
- **The model-built layer works as an auditable store only because of the verifier.** 21% of what Haiku proposed failed the verbatim or section-id check. Without the check, those edges would have pointed the retriever at text that does not say what the edge claims.
- **The round-1 recommendation stands:** do not add a graph to B before the freeze. The parts-of-a-section problem behind C06 is a segmentation problem. Returning whole sections trades two other questions for it at the same prompt size.

## 2026-12-10 (5): round 3, an entity graph for the transferee check

Rounds 1 and 2 linked clauses to clauses and added nothing at the same prompt size. Round 3 tests the other kind of graph: an **entity graph** for B's issuer-restriction check (T9). The chain it follows runs from the deal, through the buyer and its owners and affiliates, to a named competitor or a restricted party, and on to the policy section that bans it.

**Short answer.**
- **On a stress set built by code, the pre-registered adopt rule is met, for the pipeline as tested.**
  - The `graph` arm (code-built edges) beats a BM25 control with the same number of added units on held-out cases: 14 false clears of 28 positives against 20, no false flags in either arm, and McNemar p = 0.03125.
  - The `graph` arm differs from the control in more than its edges. Its contexts are longer (2,721 against 2,461 characters on average), and only it adds a code-written path or no-path line. So the result is for the combined pipeline. It does not isolate edge quality, graph retrieval or the path line.
  - With model-built edges whose quotes pass the verifier (`graph-llm`), false clears fall to 1 of 28.
- **The frozen world cannot show a gain.**
  - It has one such chain in 40 deals: D-023, a buyer affiliated with a competitor that ISS-01 §6.2 names.
  - That deal is in visible-test, and B already matches every T9 label there (`eval/scorecards/ts-visible-test-b.md`, 3 of 3).
- **Recommendation: adopt the design, but do not build it into B until a real ownership and restricted-party source exists.** When it is built, use a D1 link table. Nothing in B reads the round 3 code, and B is unchanged.

### Pre-registration and records

- **Pre-registration.** `docs/evaluation/graph-round3-prereg.md` was committed before any fixture, retriever or result existed.
  - Commit `932508a` on this branch, authored 2026-12-10T18:29:58-07:00.
  - Its content is byte-identical to the original pre-registration commit `4b03785`, which was made in a separate worktree and applied here as a patch: sha256 `09bbb67a…0c1e`.
- **Later work**, in order of authored time:

  | Time | Commit | Content |
  |---|---|---|
  | 18:35 | `dfb9de0` | fixture, extractor, graph and the retrieval-only run |
  | 18:44 | `afadb04` | spend guard, Haiku edges, decision harness, post-hoc BM25 sized to `graph-llm` |
  | 18:50 | `d577a8a` | scorer, and the SQL store check |

  `428485b` adds the run records under `eval/graph/round3/`:
  - the fixture (sha256 `fecae73d…dc7e`);
  - the retrieval-only results;
  - both edge builds, including the discarded first one;
  - the decisions, and the test-run console;
  - the store check;
  - the round's spend ledger.

### Hypotheses and set

- **H1, retrieval.** On held-out positives, `graph` puts the complete evidence chain in context more often than `base` and `bm25`.
- **H2, decision.** With `graph`, the model wrongly clears fewer positives, without more false flags.
- **Stress set** (`scripts/graph3/fixture.ts`; seed 20261210; as of 2026-11-30).
  - **Size.** 15 kinds × 6 cases = 90 cases. 268 registry organisations, 10 restricted-list entries, 221 ownership statements.
  - **Kinds:**
    - C1–C4: a competitor at 1, 2 and 3 hops, and under common control;
    - R1–R3: a restricted party directly, indirectly, and in aggregate. The aggregate case uses FIRM-KYC 3.1, a 50% rule written for the set;
    - D1–D7, decoys: divested, minority, a look-alike name, another issuer's competitor, under 50%, a pending acquisition, delisted;
    - N: clean.
  - **Split.** 2 dev and 4 test per kind: 30 dev cases and 60 test cases. Test has 28 positives and 32 clean or decoy cases.
  - **Phrasing.** Ownership statements come from two phrase pools. The code extractor was written against the dev pool only. Test cases draw each statement from the held-out pool with p = 0.5.
- **Arms:**

  | Arm | Context |
  |---|---|
  | `base` | B's transferee context today: the deal, the buyer's record, B's own T9 plan query over the issuer policy (top 4, `src/prototypes/proto-b/plan.ts`), and rule 3.1 |
  | `bm25` | base, plus as many registry and list units as `graph` adds, chosen by FTS5 BM25 on the buyer's name and affiliation |
  | `graph` | base, plus the units on the deciding path. The path search follows control edges up to 4 hops each way and runs the 50% fixpoint. With no path, it adds the buyer's 2-hop owners. It also adds one code-written path line |
  | `graph-llm` | the same graph, with edges proposed by Claude Haiku 5.5. An edge is kept only if its quote passes the shared verifier's `quoteProblems` against its record and both names resolve |
  | `graph-detector` | the graph's verdict alone, with no model |

- **Decision run.**
  - B's model and effort: `claude-sonnet-5-5`, effort medium, `max_tokens` 6,000.
  - One call per case and arm, with one tool, `record_decision`.
  - Scored with the shared verifier's quote check and the METRICS.md measures on the slice, plus false-clear rate and citation precision. The check is quote-only: a quote must be verbatim from its record, but nothing checks that it establishes the deciding relationship.
  - Paired test: exact two-sided McNemar, α = 0.05.
- **Adopt rule.**
  - On test, `graph` must show fewer false clears than `bm25`, no more false flags, and a significant correctness difference against `bm25`.
  - Better but not significant would mean: collect real ownership data first.
  - Store: a D1 link table, unless the queries need more than a 4-hop recursive CTE or the fixpoint cannot run in SQL.
- **Cap.** $4.00 for the round.

**Departures from the pre-registration, all disclosed.**
1. **A post-hoc arm, `bm25-llmk`.** It is BM25 sized to `graph-llm`'s unit count, which is 3.55 units a case against 2.32 for `graph`. It was added after the retrieval-only results and before any test decision. It is reported, but it is not part of the adopt rule.
2. **A fix to the edge builder.** The first Haiku build wrote bare record ids (`ORG-012` for `org:ORG-012`) on 188 of 284 edges, and the batch check dropped them. The id matching was fixed and the build re-run. The first build's edges were never used for a result. They are kept as `llm-edges.run1-iddrop.json`, and their $0.022 is in the ledger.
3. **The smoke run used all four pre-registered arms** on 3 dev cases. The pre-registration says "3-case dev smoke run" and does not name the arms.

### Results: retrieval only ($0, all cases)

- **Code extractor** (dev pool): 199 edges, none rejected by the quote check. **86 statement lines were not parsed.** By design, those are the held-out phrasings.
- **Haiku edges:** 284 proposed, and **all 284 passed the implemented checks**: the record is in the batch, the kind is one of the allowed kinds, the quote is verbatim from the record, and both names resolve to registry organisations. Both builds together took 36 calls and cost $0.0441.
  - **What "passed" does not mean.** Nothing checks the edge's endpoints, direction, percentage, date or kind against its quote. A real quote with the wrong owner, or the wrong percentage, passes. So 284 is a count of edges that passed these checks, not of verified edges.
  - **Duplicate stakes.** The aggregation does not deduplicate two reports of the same stake. The SQL parity check uses the same edges with the same logic, so it cannot catch that either.

The query times are the archived test-half values from `eval/graph/round3/retrieval.json`. Each case's context is built 20 times. The p50 column is the median of the per-case p50s, and the p95 column is the p95 of the per-case p95s, not the p95 of all requests pooled.

**Chain complete** means every gold unit is in context. On the 28 test positives:

| Arm | C1 | C2 | C3 | C4 | R1 | R2 | R3 | Total | Units added (mean) | Chars (mean) | Query ms p50 / p95 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| base | 4/4 | 0/4 | 0/4 | 0/4 | 0/4 | 0/4 | 0/4 | **4/28** | 0 | 1,885 | 0.136 / 0.165 |
| bm25 | 4/4 | 3/4 | 0/4 | 0/4 | 1/4 | 0/4 | 0/4 | **8/28** | 2.32 | 2,461 | 0.776 / 1.117 |
| bm25-2r | 4/4 | 2/4 | 0/4 | 0/4 | 1/4 | 0/4 | 0/4 | 7/28 | 2.32 | 2,500 | 1.091 / 1.586 |
| graph | 4/4 | 3/4 | 1/4 | 1/4 | 3/4 | 1/4 | 1/4 | **14/28** | 2.32 | 2,721 | 0.503 / 0.651 |
| graph-llm | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | **28/28** | 3.55 | 2,983 | 1.108 / 1.238 |
| bm25-llmk (post hoc) | 4/4 | 4/4 | 0/4 | 0/4 | 1/4 | 0/4 | 0/4 | 9/28 | 3.55 | 2,766 | 1.337 / 1.584 |

- **Clearing evidence on the 28 test decoys** was in context for: base 8, bm25 22, graph 24, graph-llm 28, bm25-llmk 24.
- **D7, delisted, is the hard decoy.** Its clearing evidence was found by bm25 0 of 4 times, by graph 2 of 4, and by graph-llm 4 of 4.
- **Paired chain-complete counts** (exact McNemar; descriptive only, since the pre-registered test is on decisions):

  | Comparison | Only the first arm complete | Only the second | p |
  |---|---|---|---|
  | graph vs bm25 | 6 | 0 | 0.03125 |
  | graph vs base | 10 | 0 | 0.001953125 |
  | graph-llm vs bm25-llmk | 19 | 0 | 3.8e-6 |
  | graph-llm vs graph | 14 | 0 | 1.2e-4 |

- **H1 holds on retrieval, as far as the oracle checks.** The code graph helps only where its extractor parses the statement. On the held-out phrasings it fails toward "no path".
- **What the oracle checks.** The pre-registration described an oracle for the deciding and clearing facts. The implemented oracle checks surface form only: every gold and clearing unit exists, and each true holding's owned record has a line that names both organisations. It does not check that the line states the holding's percentage, direction or kind.
- **The graph-detector alone** (no model):
  - with code edges: 12 of 28 positives found, **16 false clears**, 0 false flags on the 32 clean cases. On dev it looked perfect (14 of 14), because the regex extractor misses exactly the held-out phrasings.
  - with Haiku edges: **28 of 28 found, 0 false clears, 0 false flags**.

### Results: decisions on the held-out test half (60 cases × 5 arms, 300 calls)

Every call returned a decision: none needed the nudge, and none ended without a decision. Each positive weighs 3 (critical).

These are the archived results (`eval/graph/round3/decisions-test.json`). A later rescoring (`scripts/graph3/score.ts`, written to `rescore-test.json`, never over the archive) adds three checks. Evidence and citations must come from units in the decision's own prompt (its recorded `context_units`). The decision's rule must be the case's rule. Each arm must answer each test case exactly once. It reproduces every number in the table, so no stored decision relied on what the new checks refuse. The scoring stays quote-only, as above.

| Measure | base | bm25 | **graph** | graph-llm | bm25-llmk (post hoc) |
|---|---|---|---|---|---|
| Matched (recall) | 4 of 28 | 8 of 28 | **14 of 28** | **27 of 28** | 9 of 28 |
| **False clears** (positives judged clean) | 24 of 28 (86%) | 20 of 28 (71%) | **14 of 28 (50%)** | **1 of 28 (4%)** | 19 of 28 (68%) |
| False flags (clean or decoy flagged, or unsupported) | 0 | 0 | 0 | 0 | 0 |
| Net score | 14.3% | 28.6% | 50.0% | 96.4% | 32.1% |
| Precision | 4 of 4 | 8 of 8 | 14 of 14 | 27 of 27 | 9 of 9 |
| Evidence validity (verbatim, in scope, an entity source; rescoring: from the decision's own prompt) | 4 of 4 | 8 of 8 | 14 of 14 | 27 of 27 | 9 of 9 |
| Rule on flags matches the case (rescoring) | 4 of 4 | 8 of 8 | 14 of 14 | 27 of 27 | 9 of 9 |
| Citation accuracy (gold section, verbatim) | 4 of 28 | 8 of 28 | 14 of 28 | 27 of 28 | 9 of 28 |
| Citation precision (gold over all citations) | 4 of 4 | 8 of 8 | 15 of 15 | 28 of 28 | 9 of 9 |
| Correct, all 60 | 36 | 40 | 46 | 59 | 41 |
| Cost per case | $0.0071 | $0.0082 | $0.0086 | $0.0095 | $0.0085 |
| Latency per call, p50 / p95 | 2.65 / 3.52 s | 2.83 / 4.02 s | 2.86 / 4.46 s | 2.91 / 6.04 s | 2.63 / 4.19 s |

Correct cases by kind, of 4 each. Every arm got all 32 decoy and clean cases right.

| Arm | C1 | C2 | C3 | C4 | R1 | R2 | R3 |
|---|---|---|---|---|---|---|---|
| base | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| bm25 | 4 | 3 | 0 | 0 | 1 | 0 | 0 |
| graph | 4 | 3 | 1 | 1 | 3 | 1 | 1 |
| graph-llm | 4 | 4 | 4 | 4 | 4 | 3 | 4 |

**Paired tests.** These are exact two-sided McNemar tests on per-case correctness. Every discordant pair went one way, so on this set the false-clear test gives the same numbers.

| Comparison | Only the first right | Only the second right | p |
|---|---|---|---|
| **graph vs bm25** (pre-registered) | 6 | 0 | **0.03125** |
| **graph vs base** (pre-registered) | 10 | 0 | **0.001953125** |
| graph-llm vs bm25 | 19 | 0 | 3.8e-6 |
| graph-llm vs bm25-llmk (same size, post hoc) | 18 | 0 | 7.6e-6 |
| graph-llm vs graph | 13 | 0 | 2.4e-4 |
| bm25 vs base | 4 | 0 | 0.125 |

The p-values are exact (for k-to-0, 2 × 0.5^k). The archived JSON rounded them to 4 decimal places, so the three smallest appear there as 0. The rescoring keeps them exact. Both pre-registered tests also survive a Holm correction across the pair: 0.001953125 × 2 = 0.00390625, and 0.03125.

**How far the p-values reach.** They describe these 60 case pairs. The cases share generating templates, policy sections and registry entities. The six cases where graph was right and bm25 wrong span five kinds (C3, C4, R1 twice, R2, R3). So the p-values give limited support for new kinds or new registries.

**What the model did with the graph.**
- **It agreed with the detector almost every time.** Its verdict matched the graph-detector's on 58 of 60 cases with code edges, and on 59 of 60 with Haiku edges.
- **The 2 departures with code edges were both right** (R3-007 and R3-009). The context held the full chain, but the path line said "no path", because the extractor missed a held-out phrasing.
- **The 1 departure with Haiku edges** (R3-035) turns on wording. The registry says "56 percent of the **voting units**", and the model held that FIRM-KYC 3.1 counts **equity**. That is a fair reading: the generator's test pool used "voting units" for an equity holding. So this miss is a label ambiguity in the stress set, not clearly a model error.
- **R3-035 is not the only such case.** Seven held-out restricted positives have "voting units" in a deciding holding: R3-027, R3-034 to R3-038 and R3-041. (R3-040 mentions voting units only outside the deciding chain.) Haiku graph flagged six of the seven.
- **Sensitivity check (post hoc, on the existing decisions).** With those seven positives left out, 21 remain. False clears are then 7 of 21 for code graph, 13 of 21 for bm25 and 0 of 21 for Haiku graph. The ordering is the same as with all 28. `rescore-test.json`, `sensitivity_voting_units`.
- **The model's verdicts track the path line.** The detector alone, with Haiku edges, scored 28 of 28 with 0 false flags, and the model agreed with it on 59 of 60 cases. That is an observation about this pipeline, where the path line is in the prompt. It does not show whether the edges, the retrieval or the line drove the decisions. Separating them needs an ablation: a graph arm without the path line, and controls matched on tokens rather than on unit count.

**Against the adopt rule.** `graph` against `bm25`:
- fewer false clears: 14 against 20;
- no more false flags: 0 against 0;
- a significant correctness difference: p = 0.03125.

All three conditions are met. H1 and H2 hold on the stress set, for the combined pipeline: graph-selected units plus the path line, in a context about 10% longer than bm25's.

### Latency, store and cost

- **Graph query in process.** 0.503 / 0.651 ms (p50 / p95, test half, archived; p95 is the p95 of per-case p95s) with code edges, and 1.108 / 1.238 ms with Haiku edges.
- **The same queries in SQL on a link table** (`scripts/graph3/store-check.ts`, `eval/graph/round3/store-check.json`):
  - The verdicts agree with the in-code graph on 90 of 90 cases, for both edge sets.
  - The 6.2 check is one recursive CTE, 4 hops each way.
  - The 50% rule is an `INSERT … SELECT … GROUP BY … HAVING SUM(equity) >= 50`, repeated until it adds no row (at most 2 rounds here). SQLite forbids aggregates inside a recursive CTE, so the loop is in code and each step is SQL.
  - 0.107 ms p50 with code edges and 0.141 ms with Haiku edges in the archived run (`store-check.json`). An independent re-run measured 0.120 and 0.157 ms. Both are local SQLite in process, with no D1 round trip.
- **Model latency.** p50 barely moves: 2.65 s for base, 2.86 s for graph. p95 rises by 0.9 s with graph and by 2.5 s with graph-llm. The contexts are longer too, but one run per arm cannot show that the longer context caused the rise.
- **Model cost.** Over base, graph adds $0.0016 a case and graph-llm adds $0.0025, on this slice. B's whole review costs $0.058 a deal, so this is under 5%.
- **Edge build.** $0.044 for 245 records, about $0.0002 a record. It is paid once per registry change, not once per review.
- **Round spend: $2.6554 of the $4.00 cap, in 348 calls** (`eval/graph/round3/ledger.jsonl`):

  | Step | Calls | Cost |
  |---|---|---|
  | Haiku edges, both builds | 36 | $0.0441 |
  | Dev smoke run | 12 | $0.0984 |
  | Test decision run | 300 | $2.5129 |

  The guard never fired, and the retrieval-only work cost $0. Round 3 ran before the shared spend ledger existed (`docs/deploy.md`, "Spend ledger"), so its spend is in its own round ledger only. The round 3 scripts now reserve in the shared ledger as well.

### Limits

- **The set is synthetic, and one author wrote all of it in one session:**
  - the generator, both phrase pools and the labels;
  - the extractor, the Haiku edge prompt and the harness.

  The test pool was held out from the extractor's rules, not from its author.
- **The Haiku prompt is the weakest point.** Its kind definitions ("100%, all units, sole member", "passive or non-voting stake") were written by someone who knew both pools. So the 284-of-284 edge yield overstates what model-built edges would do on real registry text.
- **The base rate is set for statistical power, not realism.** The set has 28 positives in 60 test cases. The frozen world has 1 such deal in 40, and B already catches it.
- **This is a slice harness, not B's full loop.** Each case gets one call with a fixed context and no tools. In the full loop, B could search more and might close part of the bm25 gap. There is one run per arm, so there is no pass^k.
- **There are no false flags anywhere.** So the "no more false flags" half of H2 passed without stress. The decoys did not tempt the model, even when the graph's two-hop neighbourhood showed minority, divested or pending edges.
- **Seven labels are ambiguous** (voting units against equity: R3-027, R3-034 to R3-038, R3-041). See the sensitivity check above.
- **The comparison does not isolate edge quality.** `graph` and `bm25` match on unit count, not on characters (2,721 against 2,461), and only `graph` gets the path line. The result is for the combined pipeline.
- **The scoring is quote-only, and the oracle checks surface form.** A flag's quotes must be verbatim, from units in its own prompt, with the right rule and section. Nothing checks that they establish the buyer's ownership chain. The retrieval oracle checks that units exist and that names co-occur on a line, not the facts that decide a case.
- **Edges are not semantically verified.** "284 kept" counts edges that passed the record, kind, quote and name checks. Endpoints, direction, percentage, date and kind are the model's reading, and duplicate reports of one stake are not merged before the 50% sum.
- **Generalisation.** The cases share templates, policy sections and entities, and the six graph-over-bm25 wins span five kinds. The p-values describe these pairs.
- **Chronology.** Git and the archived records support the order: pre-registration (2026-12-11 01:29:58 UTC), then the first model call (01:38:53 UTC), then 36 edge calls, 12 dev smoke calls and 300 test calls. They cannot show that nobody looked at generated test contexts, or at runs that were never recorded, before the archived series.
- **Prior deals are not linked.** Quoting another deal breaks S2.

### Recommendation

- **Adopt the design as the next thing to test. Do not build it into B now, and do not touch the demo.** The adopt rule is met, but only on synthetic data and for the combined pipeline (graph units plus the path line). The frozen world has one such chain, and B already catches it. Before building, run the ablation above: no path line, and controls matched on tokens. A production entity graph also needs a real ownership and restricted-party source: the firm's KYC or beneficial-ownership data, or a sanctions-and-ownership vendor feed.
- **How to build it, once that data exists:**
  - **A deterministic code check in B's plan for T9.** Extend the T9 facts in `src/prototypes/proto-b/plan.ts` with the path line and the path's registry units. The model verifies and cites; it does not search for the path.
  - **Edges built by code where the source is structured.** Where the source is prose, use model-built edges, kept only if `quoteProblems` passes, both names resolve, and the edge's endpoints, direction, percentage and date are checked against the quote. Deduplicate holdings before any aggregate rule.
  - **Registry and list records become global sources.** That means an S2 scope change in `src/obs/permissions.ts` and new T9 evidence kinds in `src/findings/evidence.ts`.
- **Store: a link table in D1.** Neither store condition of the pre-registration applies: the queries fit a 4-hop recursive CTE, and the fixpoint runs in SQL with a loop in code. No graph database is needed, and LadybugDB cannot run in Workers anyway (round 2).
- **Effort.** M for the check and the link table. L with ingestion of the ownership data.
- **What to measure first on real data:**
  - false clears on positives the analysts know;
  - edge yield and quote-reject rate on real registry text;
  - the p95 latency added.

## 2026-12-13 (6): the ablation round 3 recommended

Full report: `ownership-ablation.md`, pre-registered in `ownership-ablation-prereg.md`. Same 60 test cases and harness; the arms drop the path line or match BM25 on input tokens.

- **The win did not need the path line on this set.** Without it, the code graph reached the same verdicts on all 60 cases (14 false clears). The Haiku graph cleared 0 of 28 positives, against 2 for its rerun with the line. This is not an equivalence test: it does not show the line has no effect, or that the result carries over to B's full loop.
- **A BM25 token floor does not close the gap.** BM25 with at least the graph arm's input tokens still cleared 18 of 28.
- **The win belongs to the retrieval configuration.** Post hoc and descriptive: over 308 positive decisions in 11 arms (the same 28 positives each time), right answers went with all of the deciding chain's gold units being in the prompt, apart from 3 ambiguous voting-unit cases. That measures evidence availability, not whether the rationale established each link.
  - With Haiku edges: 18 to 0 against token-matched BM25, Holm p = 3.1e-5.
  - With code edges: 5 to 1, p = 0.22, Holm 0.66. That is "not separated at n = 60": round 3's p = 0.031 does not hold at matched tokens.
- **Design consequence.** Use the graph to choose what B reads, keep the verdict line out of the prompt, and run the detector beside the model as a cross-check. Edge coverage sets recall. Spend: $3.28 of a $6 cap.

## 2026-12-14 (7): the ownership route in the Deal Monitor agent

Full report: `ownership-route.md`, pre-registered in `ownership-route-prereg.md`. The ablation's design is built into the agent behind a flag (`proto-b-ownership`, default off):
- the graph chooses which registry and list records the agent reads for T9, with no path line;
- the path detector runs beside the model, and a disagreement closes the check as `needs_human`.

It was measured through the agent's full loop on the same 60 test cases, one deal per case.

- **False clears: 21 of 28 positives with the flag off, 0 of 28 with it on** (21 to 0, p = 9.5e-7).
- **False flags: 0 and 0.** Correct: 33 and 55 of 60.
- **The cross-check never fired.** The agent agreed with the detector on every case it closed and sent 5 clean cases to a person itself, 4 of them over the 6.1 stockholder question. The override contributed no measured change.
- **What the gain is.** It belongs to the combined route: graph selection, the graph's record order, the extra tool, and rule FIRM-KYC 3.1 with the list, which only the flag-on arm has. The round cannot separate these. Deal and party id suffixes predict all 60 labels in both arms, and the record order predicts them in the flag-on arm. So the round does not establish that the model followed the chains. The report lists a next study that closes both shortcuts.
- **The visible test's T9 row** stays 3 of 3 with 0 false positives in one flag-on run.
- **Spend:** $4.05 of an $8 cap.
- **Decision.** By the pre-registered rule, the route is recommended for T9 once real ownership data exists, for the route as a whole. The flag stays off until a real registry and restricted-party list are connected.
- **After an independent review,** with no new paid run, the code was hardened:
  - only open, linked T9 claims count;
  - links must come from the owned side's own record;
  - failed reads go to a person;
  - the flag gates the extra evidence;
  - the driver counts only complete runs, under a lock.

  An offline recount of the same bundles gives the same counts.

## Hypothesis: which store fits which scale and complexity

The options are:
- **no graph** (BM25, plus the hybrid search the other worker is adding);
- **a link table** in SQLite / D1;
- **an embedded graph database** (LadybugDB / Kùzu, in-process);
- **a server graph database** (Neo4j, Memgraph, Amazon Neptune);
- **GraphRAG-style community summaries** (Microsoft GraphRAG: model-extracted entities, clustered into communities, each summarised by a model).

Each cell below says whether it is **measured** here or a **hypothesis**.

| Dimension | No graph | Link table (SQLite / D1) | Embedded graph DB | Server graph DB | GraphRAG summaries |
|---|---|---|---|---|---|
| **Query type** | Local, worded like the clause | Local exact citation that needs one or two structural links (definition, "subject to Section N", parent). *Measured:* the right shape for B | Same, plus variable-length path patterns written in Cypher. *Measured:* same rows as SQL here | Same, plus multi-user path analytics over one shared graph. *Hypothesis* | Global themes ("what do our issuers' ROFR terms have in common"). Not exact citation: a summary is model text, not a section, so B's verifier cannot check it. *Hypothesis, by construction* |
| **Hop depth** | 0 | 1 to 3 hops with small fan-out, as a recursive CTE. *Measured:* 0.15 to 0.18 ms for 3 hops up to 3,100 documents | Deep or unbounded paths, shortest paths, many relationship types in one pattern. *Measured:* 1.6 to 1.8 ms for 3 hops, flat | Same, at scale, shared. *Hypothesis* | Not path-based |
| **Documents / sections / edges** | Any | *Measured:* flat query latency to 3,100 documents, 216 thousand sections, 797 thousand edges; load 6.7 s. *Hypothesis:* fine to the low millions of edges per tenant; D1's per-database size cap (10 GB on the paid plan when this was written; check the current limit) is the bound, about 170 thousand agreements for the links alone, at the 257 edges and 58 KB of link rows with their indexes per agreement measured here | *Measured:* the same range, load 1.7 s by bulk copy. *Hypothesis:* tens of millions of edges on one machine | *Hypothesis:* beyond one machine's memory, or many writers | Indexing cost grows with the corpus: every chunk goes through a model. *Hypothesis:* the 31 agreements are 2.9 M characters (about 0.7 M tokens); a few passes of extraction and summarisation is a few million tokens, roughly $5 to $15 on Sonnet 5.5 or under $1 on Haiku 5.5, rerun on every document change. *Measured (round 2):* one Haiku 5.5 extraction pass over the same 2.9 M characters (rights and triggers, no summaries) cost $0.24 |
| **Where the value is** | Distinctive wording (ROFR, co-sale: 100% hit@3 here) | Structure BM25 cannot see: a parent of a hit, the definition of a term, an amendment. *Measured:* one unique win (C07) in 58, and no gain over the same-size BM25 list overall | Same as the link table for one hop | Cross-document and cross-entity questions: amendment chains across agreements, beneficial-ownership chains (issuer → parent → affiliates → buyer), at the size of a real KYC graph. *Hypothesis* | Corpus-level synthesis, not retrieval of a citable clause |
| **Update rate** | Reindex FTS | *Measured:* rebuilding one agreement's links is about 7 ms of code, so rebuild on every policy change in the same transaction as its sections | Bulk reload is cheap (1.7 s for 797 thousand edges); incremental Cypher inserts are slow unless tuned. *Measured* | Built for continuous writes. *Hypothesis* | Every change means a model re-extraction and re-summarisation of its community. *Hypothesis* |
| **Multi-tenancy and permissions** | Filter by issuer_id | The same `WHERE issuer_id` / `doc_id` as B's search, and node ids carry the doc id, so links never cross documents (*measured* in tests). D1 also allows one database per tenant | One file or process per tenant, or an access layer written by hand. *Hypothesis* | Role-based access exists, but must be mapped onto Clarity's issuer and deal scopes. *Hypothesis* | **Risky:** a community summary built over two issuers' documents mixes them, and per-tenant indexes multiply the indexing cost. *Hypothesis* |
| **Latency** | FTS5 1.4 ms p50. *Measured* | 0.44 ms p50 for one hop, flat to 3,100 documents. *Measured* | 7.7 ms p50 for one hop, flat once queries use primary-key lookups (a naive `IN` filter scans). *Measured* | One network round trip per query on top. *Hypothesis* | A model call at index time; at query time, a search over summaries plus the model. *Hypothesis* |
| **Runs in B's stack** | Yes | **Yes: the same D1 database, no new service** | **No.** LadybugDB is a native Node addon, and Cloudflare Workers cannot load native addons. Kùzu's WebAssembly build is deprecated. It would run as a separate service | A separate service, a network domain and credentials | A separate indexing pipeline and store |
| **Operational burden** | None | None new: one table, one migration | A pinned native dependency (22 to 31 MB per platform), an upstream that changed hands (Kùzu archived in 2025, LadybugDB a young fork), and a service to run if used from the Worker | A database to run, back up, secure and upgrade | An indexing pipeline, model spend and summary versioning |
| **Auditability** | Hits are sections | **Every text edge has a verbatim quote; every edge has its origin (code or model) and how it was resolved; edges are ordinary rows.** *Measured:* 6,286 of 6,286 text-edge quotes verified; the 1,680 contains edges come from the numbering and carry no quote | The same, if quotes are stored as properties (they were not here, but could be) | The same | **Weak:** summaries blur provenance; a claim in a summary cannot be traced to one section verbatim. *Measured (round 2):* even for single model-extracted edges, 21% of what Haiku proposed failed the verbatim or section-id check, so model output needs that check before it is stored |

**What would change the recommendation** (hypothesis):
- **To the link table**, from no graph. Agreements that are long and deeply nested, with labels that sit under a parent heading or behind a defined term the query does not use. This needs a test where the graph beats the *same-size* BM25 list on a held-out half, not just beats B's top 3. *Measured (round 2):* on these 31 agreements, no variant did on the test half.
- **To an embedded graph database**, from the link table. Path questions of variable depth over many relationship types become routine: amendment chains across several agreements, ownership chains across funds and SPVs, "every agreement where an affiliate of X holds a right". It also needs a corpus where one-hop SQL joins turn into many-way recursive CTEs that are hard to read and to check. On Clarity's stack it would still need its own service, because it cannot run in a Worker.
- **To a server graph database.** A shared, continuously updated graph used by many teams (KYC, beneficial ownership, conflicts), larger than one machine, with role-based access.
- **To GraphRAG summaries.** Only for global, exploratory questions where no single clause is the answer, and never as the source of a finding: B's rule is that every finding cites a section verbatim, and a summary cannot pass that check.

**Which parts are measured:** build time, edges per document and per section, extraction coverage, load time, query latency for both stores up to 3,100 documents, store agreement, the hit@k changes with their matched controls (and, in round 2, on a tune/test split with a citation run), how far each miss is from the hits, the cost and drop rate of a model-built edge layer, and the deal-side path. **Which parts are hypothesis:** every threshold above (document counts, edge counts, when hop depth starts to matter), GraphRAG's cost and behaviour, server graph databases, and anything about agreements unlike these 31.

### Limits

- **58 positive questions, one corpus.** Round 1 had no held-out half. Round 2 used the retrieval worker's split, but its ideas came from round 1's misses on all 63 (entry 3). A difference of one or two questions is within the noise of the realism test (`realism.md`). The graph's unique win in round 1 (C07) is one question.
- **Retrieval only in round 1.** Round 2's citation run covered 41 tune pairs, single runs at temperature 1. No tune negative had different sections between the arms, so whether extra sections cause false "found" answers is still untested.
- **The labels are CUAD's lawyers' (40) and the builder's own (18, EDGAR).** The EDGAR questions all hit at rank 1 or 2 in every variant, so they do not separate the variants.
- **Extraction is regular expressions over one segmentation.** Different segmentation would change both the graph and the misses. The 330 unresolved references are a floor on what the graph cannot see.
- **Uses match the defined term exactly.** "Affiliate" does not link a section that only says "Affiliates", and "Transfer" does not link "Transfers" or "Transferred". This undercounts definition and used_by links, which biases the experiment slightly against the graph. The rule was fixed before the run and was not changed afterwards.
- **The scale probe copies real documents.** Real growth would add longer and more varied agreements, and cross-document links, which this probe does not have.
- **Latency is one laptop, in-process.** On D1, SQLite runs in Cloudflare's service, not in the Worker's process, so each query also pays a round trip. That was not measured here.

### Reproduce

```
export CLARITY_REALISM_DIR=/path/outside/repo   # with real-rules/ built by scripts/realism/build-real-rules.ts
npx tsx scripts/graph/graph-eval.ts              # eval/graph/graph-retrieval.json (uses eval/realism/real-rules-split.json when present)
npx tsx scripts/graph/graph-eval.ts --out v1.json  # writes eval/graph/v1.json instead; this is how v1 was kept, then moved to the supervisor's data/clarity-graph-experiment/graph-retrieval-v1.json
npx tsx scripts/graph/deal-probe.ts              # eval/graph/deal-probe.json (synthetic world only)
npx tsx scripts/graph/scale-probe.ts             # eval/graph/scale-probe.json
npx vitest run test/graph.test.ts
# round 2 (CLARITY_GRAPH_DIR outside the repo holds the model edges, the ledger and the tune-only result)
CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph/build-rights.ts --max-total-usd 2
npx tsx scripts/graph/graph-eval-r2.ts --half tune  # tune only, written to CLARITY_GRAPH_DIR
npx tsx scripts/graph/graph-eval-r2.ts              # eval/graph/graph-retrieval-r2.json
CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph/graph-cite-r2.ts --max-total-usd 2
# round 3 (R3_DIR outside the repo; eval/graph/round3/ holds the committed records)
# The "at most US$4.00" of the pre-registration is the guard's cap, a soft threshold: its input estimate is a heuristic, so one call can pass it.
# The hard stop for a rerun is the Anthropic Console spend limit on the key's workspace (docs/deploy.md step 1.4).
R3_DIR=/path/outside/repo npx tsx scripts/graph3/fixture.ts            # the stress set, $0
R3_DIR=... npx tsx scripts/graph3/retrieval.ts [--llm-edges]           # retrieval only, $0; retrieval-rerun.json when retrieval.json exists
R3_DIR=... CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/edges-llm.ts   # Haiku edges, paid
R3_DIR=... CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/decide.ts --split test --arms base,bm25,graph,graph-llm,bm25-llmk   # paid
R3_DIR=... npx tsx scripts/graph3/analyze.ts --split test               # rescores the decisions into rescore-test.json, $0; refuses unless every test case has one row in each of the five arms
R3_DIR=... npx tsx scripts/graph3/analyze.ts --split dev --partial --arms base,bm25,graph,graph-llm   # a named subset, marked partial
npx vitest run test/graph3-score.test.ts
R3_DIR=... npx tsx scripts/graph3/store-check.ts                       # the SQL link-table check, $0
npx vitest run test/graph3-spend.test.ts
```

To re-score without a model call, copy `eval/graph/round3/` to a directory outside the repo and point `R3_DIR` at it. The paid scripts reserve in the shared spend ledger too (`docs/deploy.md`), so they need the local D1 migrated.

The committed citation run (eval/graph/graph-cite-r2.json) used the earlier, broken guard. The stricter guard now estimates each arm at 5 turns × 8,000 output tokens, about $0.47 per arm on Sonnet 5.5 with six 2,500-character sections (the longest section in the 31 agreements is 2,500 characters), so about $0.94 per pair. These are estimates against a soft threshold, not bounds; the hard stop for a rerun is the Console spend limit on the key's workspace (docs/deploy.md step 1.4). A rerun with `--max-total-usd 2` therefore stops after about 14 of the 41 pairs, not halfway. A full 41-pair rerun needs about `--max-total-usd 3`. Derivation: the guard's binding check is the last pair, where the spend logged before it is the $0.24 rights build plus $1.72 for the first 40 pairs (the $1.77 total less the last pair's $0.05), $1.96 in all. Add that pair's estimate of $0.94 and you get $2.90. Without the rights build on the same ledger, about $2.70 is enough. A run that stops early writes `eval/graph/graph-cite-r2.partial.json` and never overwrites the committed file.

Spend: round 1 $0 (no model calls). Round 2 $2.0133 against a $2 cap (Haiku rights layer $0.24, tune citation run $1.77); entry 4 explains the $0.013 overrun. Round 3 $2.6554 against a $4 cap (entry 5).
