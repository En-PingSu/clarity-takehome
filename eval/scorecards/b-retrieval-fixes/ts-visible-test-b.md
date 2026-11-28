# B on visible-test: extra rows (3 runs)

| Run | Prompt | Net | Recall (w) | Matched | Precision | False alarms | Cited labels right | Citations on a gold section | First pass valid | Rescued (tp) | Dropped | Needs human (issue/clean/decoy) | Coverage | Turns | p50 / p95 per deal | p95 per call | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 83bbb0 | b-v3 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 15 | 34 of 35 | 1 of 1 | 1 | 3/0/0 | 238 of 238 | 3.67 | 17.5 s / 23.9 s | 10.4 s | $1.7365 |
| eb42c4 | b-v3 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 14 | 32 of 35 | 3 of 3 | 0 | 4/0/0 | 238 of 238 | 3.77 | 16.4 s / 24.6 s | 10.1 s | $1.7436 |
| 602138 | b-v3 | 100.0% | 100.0% | 32 of 32 | 100.0% | 0 of 8 | 14 of 14 | 14 of 14 | 33 of 35 | 2 of 2 | 1 | 3/0/0 | 238 of 238 | 3.6 | 17.1 s / 25.9 s | 10.3 s | $1.7379 |

pass^3 on critical labels: 100.0%

| Issue type | 83bbb0 | eb42c4 | 602138 |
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
