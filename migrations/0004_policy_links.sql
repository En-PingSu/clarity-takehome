-- Graph experiment (docs/evaluation/graph-experiment.md): the link table. One row per
-- edge of the code-built graph over an issuer policy's indexed sections (src/graph/extract.ts).
-- src is a section id; dst is a section id, or a defined term for kind defines / uses.
-- quote is the verbatim text of src that produced the edge (NULL for numbering edges).
-- B's default retrieval never reads this table; only the experiment's variants do.
CREATE TABLE IF NOT EXISTS policy_links (
  rowid            INTEGER PRIMARY KEY,
  doc_id           TEXT NOT NULL,         -- policy:ISS-04
  issuer_id        TEXT NOT NULL,
  kind             TEXT NOT NULL,         -- contains | defines | uses | refers | amends | next_part; model layer: right | trigger
  src              TEXT NOT NULL,         -- "3.2"
  dst              TEXT NOT NULL,         -- "3.1", or a term: "Change of Control"
  quote            TEXT,
  basis            TEXT NOT NULL,         -- text | numbering
  origin           TEXT NOT NULL,         -- code | model (every edge so far: code)
  resolved         TEXT,                  -- exact | ancestor | group | inner (refers / amends only)
  UNIQUE (doc_id, kind, src, dst)
);
CREATE INDEX IF NOT EXISTS policy_links_src ON policy_links (doc_id, src, kind);
CREATE INDEX IF NOT EXISTS policy_links_dst ON policy_links (doc_id, dst, kind);
