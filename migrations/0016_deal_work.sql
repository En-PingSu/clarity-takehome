-- A person's open work on one deal of a run of the Deal Monitor agent, kept apart from the agent's output:
-- who owns it, the next action, a due date, and a snooze that takes the deal off the work list until its
-- date. The agent never reads this table, and nothing here changes a finding, a draft or a verdict.
-- Append-only: each save is a new row, and the latest row (by seq) per run, deal and reviewer scope is the
-- current state. owner_email is a demo visitor's own view; NULL is the shared view.
CREATE TABLE IF NOT EXISTS deal_work (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  work_id      TEXT NOT NULL UNIQUE,
  run_id       TEXT NOT NULL,
  entity       TEXT NOT NULL,          -- deal:D-015
  assignee     TEXT NOT NULL DEFAULT '',  -- who owns the next step (free text: a name or an email)
  next_action  TEXT NOT NULL DEFAULT '',
  due_date     TEXT,                   -- YYYY-MM-DD, or NULL
  snooze_until TEXT,                   -- YYYY-MM-DD (UTC day the deal comes back), or NULL
  recorded_by  TEXT NOT NULL,          -- the person's name, or a demo visitor's verified email
  recorded_at  TEXT NOT NULL,
  owner_email  TEXT
);
CREATE INDEX IF NOT EXISTS deal_work_item ON deal_work(run_id, entity, seq);

CREATE TRIGGER IF NOT EXISTS deal_work_no_update
BEFORE UPDATE ON deal_work
BEGIN
  SELECT RAISE(ABORT, 'deal_work is append-only');
END;
