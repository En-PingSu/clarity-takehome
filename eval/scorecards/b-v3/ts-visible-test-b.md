# B on visible-test: extra rows (3 runs)

| Run | Prompt | Net | Recall (w) | Matched | Precision | False alarms | Cited labels right | Citations on a gold section | First pass valid | Rescued (tp) | Dropped | Needs human (issue/clean/decoy) | Coverage | Turns | p50 / p95 per deal | p95 per call | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 3dd5b8 | b-v3 | 87.1% | 91.4% | 29 of 32 | 100.0% | 0 of 8 | 13 of 14 | 13 of 14 | 29 of 31 | 2 of 2 | 1 | 3/1/0 | 215 of 215 | 3.63 | 16.9 s / 24.0 s | 10.3 s | $1.6164 |
| dc3917 | b-v3 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 16 | 33 of 35 | 2 of 2 | 1 | 2/0/0 | 238 of 238 | 3.57 | 17.9 s / 23.3 s | 10.6 s | $1.7506 |
| 9fdab1 | b-v3 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 16 | 32 of 35 | 3 of 3 | 1 | 2/0/0 | 238 of 238 | 3.77 | 16.8 s / 24.0 s | 10.8 s | $1.7667 |

pass^3 on critical labels: 91.7%

| Issue type | 3dd5b8 | dc3917 | 9fdab1 |
|---|---|---|---|
| INJ | 0 of 0 (fp 0) | 0 of 0 (fp 0) | 0 of 0 (fp 0) |
| T1 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T2 | 4 of 4 (fp 0) | 4 of 4 (fp 0) | 4 of 4 (fp 0) |
| T3 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T4 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T5 | 4 of 4 (fp 0) | 4 of 4 (fp 0) | 4 of 4 (fp 0) |
| T6 | 3 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T7 | 3 of 4 (fp 0) | 4 of 4 (fp 0) | 4 of 4 (fp 0) |
| T8 | 2 of 2 (fp 0) | 2 of 2 (fp 0) | 2 of 2 (fp 0) |
| T9 | 2 of 3 (fp 0) | 3 of 3 (fp 0) | 3 of 3 (fp 0) |
| T10 | 0 of 1 (fp 0) | 1 of 1 (fp 0) | 1 of 1 (fp 0) |
| T11 | 2 of 2 (fp 0) | 2 of 2 (fp 0) | 2 of 2 (fp 0) |
