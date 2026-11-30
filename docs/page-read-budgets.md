# Replay-page read budgets

The `test/page-read-budget.test.ts` counting wrapper measures the rows materialized through the D1-compatible interface for one request against the seeded demo database. It is a repeatable budget check for the Worker queries; D1's remote `rows_read` metric remains the deployment-side source of truth.

| Page | Before | After |
|---|---:|---:|
| `/` | 3 | 3 |
| `/b/queue` | 797 | 429 |
| `/b/queue?entity=deal:D-037` | 798 | 430 |
| `/b/deal-map` | 5 | 65 |
| `/b` | 2,390 | 1,071 |
| `/monitor` | 937 | 937 |
| `/runs` | 18 | 18 |
| `/runs/run-20261129T020312-d5400a` | 1,403 | 1,403 |
| `/scorecard` | 4 | 4 |

The baseline was measured from the branch starting point with the same seeded database and wrapper. The test enforces a per-route ceiling between the before and after counts where the change reduced reads (for example `/b/queue` below 600 and `/b` below 1,500), and close to the after count for the other routes.

The queue now aggregates findings and drafts once per run instead of executing correlated per-deal subqueries. The B monitor reads only the log kinds it displays for each run, and the queue shares its one event-log read with the initially rendered deal pane. The deal map reads the same per-deal urgency inputs as the queue (one row per deal plus the run's memory logs) to order its deal picker. Migration `0006_page_read_indexes.sql` adds matching run/entity indexes for replay and trace lookups.
