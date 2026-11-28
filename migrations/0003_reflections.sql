-- MeMo experiment (docs/evaluation/memo-experiment.md): checked question-and-answer
-- reflections built from the issuer policies (data/reflections/<version>/), searched
-- with FTS5 by the B-reflections configuration. Each row names the policy sections
-- its answer rests on; findings cite those sections, never the reflection.
CREATE TABLE IF NOT EXISTS policy_reflections (
  rowid            INTEGER PRIMARY KEY,
  reflection_id    TEXT NOT NULL UNIQUE,  -- R-ISS-04-012
  issuer_id        TEXT NOT NULL,
  doc_id           TEXT NOT NULL,         -- policy:ISS-04
  step             TEXT NOT NULL,         -- direct | indirect | merged | entity | cross
  question         TEXT NOT NULL,
  answer           TEXT NOT NULL,
  sources          TEXT NOT NULL          -- comma-separated section numbers, e.g. "2.2,3.2"
);
CREATE VIRTUAL TABLE IF NOT EXISTS policy_reflections_fts USING fts5(
  question, answer, content='policy_reflections', content_rowid='rowid'
);
