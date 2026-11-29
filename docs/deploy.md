# Deploying the demo to Cloudflare

This runbook puts the demo on `workers.dev`. It is a Worker called `clarity-takehome-demo` with its own remote D1 database, `clarity-demo`. Both are defined in the `[env.demo]` section of `wrangler.toml`. The top-level config stays local-only, so `npm run dev` is not affected.

What a visitor gets:
- **Replay, for anyone.** These pages read recorded runs seeded into D1 and never call a model:
  - `/b/queue`: B's approval queue, in the style of Front;
  - `/b`: B's monitor;
  - `/runs/<id>`: the trace of a run, and `/replay/<id>` to step through it;
  - `/monitor` and `/scorecard`.
- **A live run, behind a gate.** `/live` runs one prototype on one deal, with real model calls. Each run needs:
  - the demo passcode;
  - a passed Cloudflare Turnstile check;
  - room under the daily run limit and the spend caps.

  The gate is in `src/worker/live.ts`. Drafts that a live run proposes go to the approval queue. Nothing is ever sent, because the outbox is a mock.

The steps are in order. The **captain** steps need the Cloudflare account and the secrets. The **operator** steps need only a shell logged in to that account, a checkout of this repo, and `npm ci`. Secret values are typed only into wrangler's hidden prompts. They never go into this file, the repo, a chat or a command line.

## 1. Captain: account, subdomain, Turnstile

1. **Log in.** Run `npx wrangler login` and approve in the browser. To use an API token instead:
   - create the token from the "Edit Cloudflare Workers" template and add **D1: Edit**;
   - export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in your own shell, not in a file in the repo.

   Check with `npx wrangler whoami`.
2. **Pick the workers.dev subdomain.** In the dashboard, go to Workers & Pages and set the account's `workers.dev` subdomain (once per account). The demo URL is then `https://clarity-takehome-demo.<subdomain>.workers.dev`. Set it before the operator's deploy in step 2.6.
3. **Create the Turnstile widget.** In the dashboard, go to Turnstile, then Add widget:
   - name: `clarity-demo`;
   - hostname: `clarity-takehome-demo.<subdomain>.workers.dev`;
   - widget mode: Managed.

   Keep both keys it shows:
   - the **site key** is public. Give it to the operator for step 2.3;
   - the **secret key** is for step 4 only.
4. **Optional, recommended: a dedicated Anthropic key with a spend limit.** Create a key in its own Anthropic Console workspace and give that workspace a monthly limit, for example $25. This is the outer limit: it holds even if every limit in this repo failed.

## 2. Operator: database and config

Run these from the repo root on the branch you deploy.

1. Run `npm ci && npm run check`. It must pass.
2. **Create the database.** Run `npx wrangler d1 create clarity-demo`. Copy the `database_id` it prints into `wrangler.toml`, under `[[env.demo.d1_databases]]`, in place of `FILL-IN-AFTER-wrangler-d1-create`. The id is not a secret.
3. **Put in the Turnstile site key.** In `wrangler.toml`, under `[env.demo.vars]`, replace `FILL-IN-TURNSTILE-SITE-KEY` with the site key from step 1.3. Until this is a real key, live runs stay off.
4. **Migrate.** Run `npx wrangler d1 migrations apply clarity-demo --env demo --remote`. It applies `migrations/0001` to `0004`.
5. **Seed.** Run these two commands:
   ```
   npm run demo:seed -- --out .wrangler/demo-seed.sql
   npx wrangler d1 execute clarity-demo --env demo --remote --file .wrangler/demo-seed.sql
   ```
   The first one runs locally with no network. It writes about 15 MB of SQL: 18 runs, an audit head at seq 594, and the policy clauses with their FTS5 index and link table. To check the seed:
   ```
   npx wrangler d1 execute clarity-demo --env demo --remote --command "SELECT (SELECT COUNT(*) FROM runs) AS runs, (SELECT MAX(seq) FROM audit_log) AS audit_head, (SELECT COUNT(*) FROM policy_links) AS links"
   ```
   Expect `runs` = 18 and `audit_head` = 594.
6. **Deploy.** Run `npx wrangler deploy --env demo --var GIT_SHA:$(git rev-parse HEAD)`.

   At this point the demo serves replay only. `LIVE_RUNS` is `"on"`, but the secrets are missing, and the gate fails closed: `/live` says live runs are off.

   To check the bundle without deploying, run `npm run demo:bundle`, which is a dry run with no account needed.

## 3. Smoke test (replay)

Set `BASE=https://clarity-takehome-demo.<subdomain>.workers.dev`, then run:

```
curl -fsS $BASE/healthz                                              # ok
for p in / /b/queue /b /monitor /runs /scorecard /live /runs/run-20261129T022041-80a548 /replay/run-20261129T022041-80a548 "/b/queue?run=run-20261129T064707-b73d7f"; do
  curl -fsS -o /dev/null -w "%{http_code} $p\n" "$BASE$p"; done     # every line 200
curl -fsS $BASE/api/monitor | grep -o '"audit":{"ok":true'           # audit chain intact
```

In a browser, check that:
- `/` shows the demo banner;
- `/b/queue` lists deals, with drafts, findings and citations.

## 4. Captain: secrets (turns live runs on)

Run each command and paste the value into its hidden prompt:

```
npx wrangler secret put DEMO_PASSCODE --env demo       # a passphrase you choose; share it only with the people who should run live
npx wrangler secret put TURNSTILE_SECRET --env demo    # the widget's secret key from step 1.3
npx wrangler secret put ANTHROPIC_API_KEY --env demo   # the key from step 1.4
```

Each `secret put` deploys at once, and no redeploy is needed. To check, run `npx wrangler secret list --env demo`. It shows the three names and never the values.

## 5. Smoke test (live)

1. Open `$BASE/live`. It shows the passcode form and the Turnstile widget.
2. Pick a deal, enter the passcode, pass Turnstile and start the run. After up to a minute the browser lands on `/runs/run-...`. That trace shows `mode live`, the model calls and their cost.
3. Check that `/monitor` shows "Live runs today 1 of 20".
4. Check one refusal: a wrong passcode gives "Wrong passcode." with HTTP 403, and no model call is made.

## 6. Post-deploy smoke test (gate)

Run this against the deployed demo, from your own shell or browser, outside the sandbox. The sandbox cannot start `wrangler dev`, so these six checks have been run only as automated tests in `test/demo.test.ts`, never against a live Worker. `$BASE` is set as in step 3. To read the counters, use:

```
q() { npx wrangler d1 execute clarity-demo --env demo --remote --command "$1"; }
q "SELECT name, day, count FROM daily_counters WHERE day = date('now')"
```

1. **Replay makes no model calls.** Run the loop in step 3 (every line 200), then open `/`, `/b/queue`, `/b`, `/monitor`, `/runs`, one `/runs/<id>`, `/scorecard`, `/replay` and `/approvals`. Afterwards the Anthropic Console shows no new requests for the key, and the `live_runs` counter has not moved.
2. **The kill switch and missing secrets.** Run `npx wrangler secret delete DEMO_PASSCODE --env demo`, then:
   ```
   curl -s -o /dev/null -w "%{http_code}\n" -X POST -d deal=D-002 -d passcode=x -d cf-turnstile-response=x $BASE/live/run   # 503
   curl -s $BASE/live | grep -o 'Live runs are <b>off</b>'
   ```
   Put the secret back with `secret put`. Setting `LIVE_RUNS = "off"` and redeploying, or leaving `TURNSTILE_SITE_KEY` at its `FILL-IN` placeholder, also gives 503. In every case no Turnstile siteverify call and no model call is made.
3. **Turnstile failures do not lock the gate.** Send 35 token-less posts and 35 posts with a fake token:
   ```
   for i in $(seq 35); do curl -s -o /dev/null -w "%{http_code} " -X POST -d deal=D-002 -d passcode=x $BASE/live/run; done; echo                            # all 403
   for i in $(seq 35); do curl -s -o /dev/null -w "%{http_code} " -X POST -d deal=D-002 -d passcode=x -d cf-turnstile-response=fake $BASE/live/run; done; echo  # all 403
   q "SELECT count FROM daily_counters WHERE name = 'live_auth_fail' AND day = date('now')"   # no row, or 0
   ```
   A token whose siteverify response has no action, or a different one, is also a 403. Automated tests cover this case, since curl cannot get a real token. Then run a live run in the browser as in step 5. It still lands (303) on a `/runs/run-...` trace that shows `mode live`.
4. **30 wrong passcodes lock the gate.** This locks live runs until the next UTC day, so run it last or skip it. In the browser, pass Turnstile and enter a wrong passcode 30 times. Each attempt is a 403 "Wrong passcode.", and `live_auth_fail` reaches 30. The right passcode then gets a 429, "Too many failed attempts today", with no siteverify call and no model call. To unlock early, run `q "DELETE FROM daily_counters WHERE name = 'live_auth_fail' AND day = date('now')"`.
5. **Deal and caps.**
   - **Unknown deal.** In the browser, edit the form's deal to `D-H21` (dev tools) and submit: 400 "Unknown deal.".
   - **Monthly cap.** Set `MONTHLY_SPEND_CAP_USD = "0.40"`, below the $0.50 run cap, and redeploy. A correct run then gets a 429 that names the monthly cap.
   - **Daily limit.** Set `DAILY_LIVE_RUN_LIMIT = "2"` and redeploy. The first two correct runs land on traces (303), and the third gets a 429, "live runs are used up".
   - **Per-run cap.** Check that it is recorded: `q "SELECT run_id, budget_usd FROM runs WHERE mode = 'live'"` shows 0.5.

   Put the vars back and redeploy (step 2.6) afterwards.
6. **The local config is unchanged.** Run `npm run dev`. `http://localhost:8787/` shows no demo banner. `curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8787/live/run` gives 503, because live runs are off.

## Turn live mode off

Replay keeps working in every case.

- **Fastest, no redeploy:** run `npx wrangler secret delete DEMO_PASSCODE --env demo`. With a secret missing the gate is closed, so no model client is built. Put the secret back to turn live runs on again.
- **Lasting:** set `LIVE_RUNS = "off"` under `[env.demo.vars]`, then redeploy (step 2.6).
- **Outer:** revoke the key in the Anthropic Console.

## Roll back

- **Code:** run `npx wrangler deployments list --env demo`, then `npx wrangler rollback <version-id> --env demo`. Secrets and D1 are unchanged.
- **Data:** D1 Time Travel restores the database to any minute in the last 30 days:
  ```
  npx wrangler d1 time-travel restore clarity-demo --env demo --timestamp <RFC3339>
  ```
  For example, use the moment before the seed or before a bad live run. It overwrites the current data, so it is the captain's call.
- **Take the demo down:** run `npx wrangler delete --env demo` to delete the Worker. The database is deleted separately, with `npx wrangler d1 delete clarity-demo`. Both cannot be undone.

## Re-seeding and resetting

- **Running the seed file again is safe.** Every row is `INSERT OR IGNORE`, and the same bundles give the same ids, event seqs and audit hashes, so a second run writes nothing. Visitor decisions and live runs made since are kept.
- **The guard.** The file's first statement checks that the remote `audit_log` is empty, or that it already holds this seed's head (seq 594, same hash). If not, the file stops with `malformed JSON` before it writes a row. This happens, for example, when live runs came before the first seed, or when a different bundle set was seeded.
- **To reset or change the bundle set,** seed a fresh database: create a new D1 database, put its id in `wrangler.toml`, migrate, seed and redeploy. Visitor approvals and live runs live in the old database.
- **Visitor decisions persist.** Approvals, rejections and overrides are real rows in the hash-chained audit log, so the first visitor to approve a draft approves it for everyone.

## What the seed contains, and what it never does

`DEMO_RUNS` in `scripts/lib/demo-seed.ts` lists every seeded run with a reason:
- visible-test runs:
  - the rules baseline;
  - A (`a-v2`), three repeats;
  - B (`b-v4`, the submission), three repeats;
  - C (`c-v2`), three repeats;
- all eight runs from the two holdouts. Their scorecards and bundles are already public in `eval/holdout/`.

It also contains:
- the scorecards `ts-visible-test`, `cc-visible-test` and the two holdout scorecards;
- the world's issuer policy clauses, with the FTS5 index and the `policy_links` link table.

The seed reads only `eval/runs/`, `eval/holdout/` and `eval/scorecards/`. `assertSeedSource` refuses any other path, including:
- `data/clarity-verify`;
- the answer keys;
- any holdout world, key or canary.

The holdout deals are not in the bundled world. On a holdout run's queue page, a deal therefore shows its id without issuer or stage.

## Cost and abuse limits

| Limit | Where | Value | What happens |
|---|---|---|---|
| Kill switch | `LIVE_RUNS` var, or any secret missing | `"on"` | Off means replay only, and no model client is ever built |
| Turnstile | `TURNSTILE_SECRET`, siteverify on the server | one token per attempt | No token, a failed check or a missing or wrong action is refused (403) before the passcode is checked; this does not count as a failed attempt |
| Passcode | `DEMO_PASSCODE`, compared in constant time (SHA-256 of both sides, XOR) | one shared phrase | A wrong passcode is refused (403) |
| Failed attempts | `LIVE_AUTH_FAIL_LIMIT` | 30 per UTC day | Counts wrong passcodes sent with a valid Turnstile token. At the limit, live runs lock until the next UTC day (429) |
| Live runs | `DAILY_LIVE_RUN_LIMIT`, an atomic D1 counter | 20 per UTC day | Refused (429); the monitor shows `LIVE_CAP` |
| Per run | `RUN_SPEND_CAP_USD`, below A's own `max_usd` of 2 | $0.50 | The harness stops the run (`budget_stop`) |
| Per month | `MONTHLY_SPEND_CAP_USD` | $25 of live spend | Refused when this month's live spend plus one run's cap would pass $25 |
| Visitor decisions | `DAILY_DEMO_WRITE_LIMIT` | 300 per UTC day | Further approvals and overrides are refused |
| Outer limit | the Anthropic workspace limit (step 1.4) | your choice | Holds whatever the Worker does |

With these defaults the worst case is 20 runs at $0.50, so $10 a day, and never more than $25 a month. One A run on one deal has cost $0.01 to $0.03 so far: the visible-test runs cost $0.49 to $0.76 for 30 deals.

More details:
- **Recorded runs do not count.** The monthly cap counts only live runs (`runs.mode = 'live'`), so the seeded runs never use it up. The monitor's "Spend this month" tile adds up every model call in the table by its timestamp. In November 2026 it therefore also shows the recorded runs, about $9.
- **Concurrency.** The daily run counter is atomic. The monthly check is not: two runs that start at the same moment can each pass it. The overshoot is at most one run's cap per run in flight.
- **Cloudflare free plan.**
  - Workers: 100,000 requests a day, and 10 ms of CPU per request.
  - D1: 5 million rows read and 100,000 rows written a day.
  - The seed writes about 25,000 rows, plus index and FTS writes, once.
  - The largest pages, such as a 1,300-event trace, may pass 10 ms of CPU. If a page returns error 1102, the Workers Paid plan ($5 a month) raises the limit to 30 s.
- **Why live runs use A.** The live prototype is A (`LIVE_PROTOTYPE`, `proto-a` or `proto-a-haiku`), because A runs inside a Worker unchanged. B's clause search opens an in-memory `node:sqlite` database, which a Worker does not have, so on the demo B is replay-only.
