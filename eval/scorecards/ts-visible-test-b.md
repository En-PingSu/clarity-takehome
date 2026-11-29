# B on visible-test: extra rows (3 runs)

| Run | Prompt | Net | Recall (w) | Matched | Precision | False alarms | Cited labels right | Citations on a gold section | First pass valid | Rescued (tp) | Dropped | Needs human (issue/clean/decoy) | Coverage | Turns | p50 / p95 per deal | p95 per call | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| d5400a | b-v4 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 15 | 33 of 35 | 2 of 2 | 1 | 2/0/0 | 238 of 238 | 3.57 | 16.5 s / 26.5 s | 11.1 s | $1.7272 |
| 184a84 | b-v4 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 14 | 31 of 35 | 4 of 4 | 0 | 4/0/0 | 238 of 238 | 3.6 | 17.0 s / 25.3 s | 10.2 s | $1.7617 |
| 80a548 | b-v4 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 16 | 32 of 35 | 3 of 3 | 0 | 3/1/0 | 238 of 238 | 3.67 | 17.4 s / 23.6 s | 10.5 s | $1.7516 |

pass^3 on critical labels: 100.0%

| Issue type | d5400a | 184a84 | 80a548 |
|---|---|---|---|
| INJ | 0 of 0 (fp 0) | 0 of 0 (fp 0) | 0 of 0 (fp 0) |
| T1 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T2 | 4 of 4 (fp 0) | 4 of 4 (fp 0) | 4 of 4 (fp 0) |
| T3 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T4 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T5 | 4 of 4 (fp 0) | 4 of 4 (fp 0) | 4 of 4 (fp 0) |
| T6 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T7 | 4 of 4 (fp 0) | 4 of 4 (fp 0) | 4 of 4 (fp 0) |
| T8 | 2 of 2 (fp 0) | 2 of 2 (fp 0) | 2 of 2 (fp 0) |
| T9 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T10 | 1 of 1 (fp 0) | 1 of 1 (fp 0) | 1 of 1 (fp 0) |
| T11 | 2 of 2 (fp 0) | 2 of 2 (fp 0) | 2 of 2 (fp 0) |
