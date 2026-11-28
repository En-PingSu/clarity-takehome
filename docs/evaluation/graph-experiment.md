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
- **Recommendation:** do not add a graph to B before the freeze. If one is added later, the link table is enough at Clarity's scale, and the graph database is not worth its operational cost until the questions need variable-depth paths across many entities (see the hypothesis).

## 2026-11-28 (1): graph build, two stores, retrieval-only test

### Motivation

The realism test's 8 misses (`realism.md`; the split in firstmate's renters comparison) are 6 retrieval misses and 2 reading misses:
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
- One hop is one SQL statement, a `UNION` of seven joins. It returns rows of (section, via, from), where via is one of: refers, definition, used_by, child, parent, amended_by, amends.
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
- **Citation step (step 4 of the plan): not run, by decision.** The plan allowed one small citation run (cap US$2) only if retrieval improved on the tune half. There is no tune half on main yet. On all 63, the graph matches the same-size BM25 control on hit@k (54 and 53 of 58), so it adds nothing beyond showing more sections and a citation run could not credit the graph with any gain. Firstmate chose to skip it.

### 2026-11-28 (2): v2 extraction, the clause heading inside a larger section (no model)

- **Motivation.** v1 left 345 cross-references unresolved (against 990 cross-reference edges placed), a label-free count. Many named a clause number that the segmenter had kept inside a larger section's text instead of making it an id.
- **What changed.** Before falling back to an ancestor, a reference now resolves to the indexed section whose text holds the number as a heading at a line start. If more than 2 sections hold it, the reference stays unresolved.
- **Results.** 30 references resolved this way, and unresolved fell from 345 to 330. Retrieval was unchanged on every question and every variant (v1 is kept outside the repo, in firstmate's `data/clarity-graph-experiment/graph-retrieval-v1.json`).
- **Analysis.** Most unresolved references point to numbers the segmenter merged without any heading a code rule can find. The section-address work fixes this at the source, not in the graph.

## 2026-11-28 (3): round 2, frozen before any result

The captain approved a second round. This entry was committed before any round-2 code ran, so the variants, controls and gate below could not be chosen from their results. Results follow in a later entry.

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
| **Documents / sections / edges** | Any | *Measured:* flat query latency to 3,100 documents, 216 thousand sections, 797 thousand edges; load 6.7 s. *Hypothesis:* fine to the low millions of edges per tenant; D1's per-database size cap (10 GB on the paid plan when this was written; check the current limit) is the bound, about 170 thousand agreements for the links alone, at the 257 edges and 58 KB of link rows with their indexes per agreement measured here | *Measured:* the same range, load 1.7 s by bulk copy. *Hypothesis:* tens of millions of edges on one machine | *Hypothesis:* beyond one machine's memory, or many writers | Indexing cost grows with the corpus: every chunk goes through a model. *Hypothesis:* the 31 agreements are 2.9 M characters (about 0.7 M tokens); a few passes of extraction and summarisation is a few million tokens, roughly $5 to $15 on Sonnet 5.5 or under $1 on Haiku 5.5, rerun on every document change |
| **Where the value is** | Distinctive wording (ROFR, co-sale: 100% hit@3 here) | Structure BM25 cannot see: a parent of a hit, the definition of a term, an amendment. *Measured:* one unique win (C07) in 58, and no gain over the same-size BM25 list overall | Same as the link table for one hop | Cross-document and cross-entity questions: amendment chains across agreements, beneficial-ownership chains (issuer → parent → affiliates → buyer), at the size of a real KYC graph. *Hypothesis* | Corpus-level synthesis, not retrieval of a citable clause |
| **Update rate** | Reindex FTS | *Measured:* rebuilding one agreement's links is about 7 ms of code, so rebuild on every policy change in the same transaction as its sections | Bulk reload is cheap (1.7 s for 797 thousand edges); incremental Cypher inserts are slow unless tuned. *Measured* | Built for continuous writes. *Hypothesis* | Every change means a model re-extraction and re-summarisation of its community. *Hypothesis* |
| **Multi-tenancy and permissions** | Filter by issuer_id | The same `WHERE issuer_id` / `doc_id` as B's search, and node ids carry the doc id, so links never cross documents (*measured* in tests). D1 also allows one database per tenant | One file or process per tenant, or an access layer written by hand. *Hypothesis* | Role-based access exists, but must be mapped onto Clarity's issuer and deal scopes. *Hypothesis* | **Risky:** a community summary built over two issuers' documents mixes them, and per-tenant indexes multiply the indexing cost. *Hypothesis* |
| **Latency** | FTS5 1.4 ms p50. *Measured* | 0.44 ms p50 for one hop, flat to 3,100 documents. *Measured* | 7.7 ms p50 for one hop, flat once queries use primary-key lookups (a naive `IN` filter scans). *Measured* | One network round trip per query on top. *Hypothesis* | A model call at index time; at query time, a search over summaries plus the model. *Hypothesis* |
| **Runs in B's stack** | Yes | **Yes: the same D1 database, no new service** | **No.** LadybugDB is a native Node addon, and Cloudflare Workers cannot load native addons. Kùzu's WebAssembly build is deprecated. It would run as a separate service | A separate service, a network domain and credentials | A separate indexing pipeline and store |
| **Operational burden** | None | None new: one table, one migration | A pinned native dependency (22 to 31 MB per platform), an upstream that changed hands (Kùzu archived in 2025, LadybugDB a young fork), and a service to run if used from the Worker | A database to run, back up, secure and upgrade | An indexing pipeline, model spend and summary versioning |
| **Auditability** | Hits are sections | **Every text edge has a verbatim quote; every edge has its origin (code or model) and how it was resolved; edges are ordinary rows.** *Measured:* 6,286 of 6,286 text-edge quotes verified; the 1,680 contains edges come from the numbering and carry no quote | The same, if quotes are stored as properties (they were not here, but could be) | The same | **Weak:** summaries blur provenance; a claim in a summary cannot be traced to one section verbatim |

**What would change the recommendation** (hypothesis):
- **To the link table**, from no graph. Agreements that are long and deeply nested, with labels that sit under a parent heading or behind a defined term the query does not use. This needs a test where the graph beats the *same-size* BM25 list on a held-out half, not just beats B's top 3.
- **To an embedded graph database**, from the link table. Path questions of variable depth over many relationship types become routine: amendment chains across several agreements, ownership chains across funds and SPVs, "every agreement where an affiliate of X holds a right". It also needs a corpus where one-hop SQL joins turn into many-way recursive CTEs that are hard to read and to check. On Clarity's stack it would still need its own service, because it cannot run in a Worker.
- **To a server graph database.** A shared, continuously updated graph used by many teams (KYC, beneficial ownership, conflicts), larger than one machine, with role-based access.
- **To GraphRAG summaries.** Only for global, exploratory questions where no single clause is the answer, and never as the source of a finding: B's rule is that every finding cites a section verbatim, and a summary cannot pass that check.

**Which parts are measured:** build time, edges per document and per section, extraction coverage, load time, query latency for both stores up to 3,100 documents, store agreement, the hit@k changes with their matched controls, how far each miss is from the hits, and the deal-side path. **Which parts are hypothesis:** every threshold above (document counts, edge counts, when hop depth starts to matter), GraphRAG's cost and behaviour, server graph databases, and anything about agreements unlike these 31.

### Limits

- **58 positive questions, single corpus, no held-out half.** A difference of one or two questions is within the noise of the realism test (`realism.md`). The graph's unique win (C07) is one question.
- **Retrieval only.** Whether the model cites better with 6 or 14 sections than with 3 was not tested, and neither was whether extra sections on the 5 negatives cause false "found" answers.
- **The labels are CUAD's lawyers' (40) and the builder's own (18, EDGAR).** The EDGAR questions all hit at rank 1 or 2 in every variant, so they do not separate the variants.
- **Extraction is regular expressions over one segmentation.** Different segmentation would change both the graph and the misses. The 330 unresolved references are a floor on what the graph cannot see.
- **Uses match the defined term exactly.** "Affiliate" does not link a section that only says "Affiliates", and "Transfer" does not link "Transfers" or "Transferred". This undercounts definition and used_by links, which biases the experiment slightly against the graph. The rule was fixed before the run and was not changed afterwards.
- **The scale probe copies real documents.** Real growth would add longer and more varied agreements, and cross-document links, which this probe does not have.
- **Latency is one laptop, in-process.** On D1, SQLite runs in Cloudflare's service, not in the Worker's process, so each query also pays a round trip. That was not measured here.

### Reproduce

```
export CLARITY_REALISM_DIR=/path/outside/repo   # with real-rules/ built by scripts/realism/build-real-rules.ts
npx tsx scripts/graph/graph-eval.ts              # eval/graph/graph-retrieval.json (uses eval/realism/real-rules-split.json when present)
npx tsx scripts/graph/graph-eval.ts --out v1.json  # writes eval/graph/v1.json instead; this is how v1 was kept, then moved to firstmate's data/clarity-graph-experiment/graph-retrieval-v1.json
npx tsx scripts/graph/deal-probe.ts              # eval/graph/deal-probe.json (synthetic world only)
npx tsx scripts/graph/scale-probe.ts             # eval/graph/scale-probe.json
npx vitest run test/graph.test.ts
```

Spend: $0 (no model calls).
