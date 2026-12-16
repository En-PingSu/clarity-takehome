# Deploying the demo to Cloudflare

This runbook puts the demo on `workers.dev`, at `https://clarity-takehome-demo.enpingsu555.workers.dev`. It is a Worker called `clarity-takehome-demo` with its own remote D1 database, `clarity-demo`. Both are defined in the `[env.demo]` section of `wrangler.toml`, together with the account id. The top-level config stays local-only, so `npm run dev` is not affected.

What a visitor gets:
- **Replay, for anyone.** These pages read recorded runs seeded into D1 and never call a model:
  - `/b/queue`: B's approval queue;
  - `/b/deal-map`: the relationship view of one deal;
  - `/b`: B's monitor;
  - `/runs/<id>`: the trace of a run, and `/replay/<id>` to step through it;
  - `/monitor` and `/scorecard`.
- **Decisions, after sign-in.** Approve, edit, reject, snooze and override need an email verified by Cloudflare Access (section "Reviewer sign-in"). The verified email is recorded as the reviewer, and each visitor sees only their own decisions.
- **A live run, behind a gate.** `/live` runs one prototype on one deal, with real model calls: B, the submission, by default, or A, picked on the form. Each run needs:
  - a signed-in email;
  - the demo passcode;
  - a passed Cloudflare Turnstile check;
  - room under the daily run limit and the spend caps.

  The gate is in `src/worker/live.ts`. Drafts that a live run proposes go to the approval queue. Nothing is ever sent, because the outbox is a mock.

**B on Cloudflare runs through a deployment adapter changed after the freeze.** The frozen B, at tag `freeze-2026-11-28`, produced every reported number. Those runs used an in-memory `node:sqlite` clause index, which a Worker cannot open. So the Worker opens the same index on its D1 binding instead. Nothing else about B changed. The section "B in the Worker: the deployment adapter" below covers what changed and the parity results.

The steps are in order. The **author** steps need the Cloudflare account and the secrets. The **operator** steps need only a shell logged in to that account, a checkout of this repo, and `npm ci`. Secret values are typed only into wrangler's hidden prompts. They never go into this file, the repo, a chat or a command line.

## 1. Author: account, subdomain, Turnstile

1. **Log in.** Run `npx wrangler login` and approve in the browser. To use an API token instead:
   - create the token from the "Edit Cloudflare Workers" template and add **D1: Edit**;
   - export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in your own shell, not in a file in the repo.

   Check with `npx wrangler whoami`.
2. **The workers.dev subdomain.** Done: the account's subdomain is `enpingsu555`. The Worker name is `clarity-takehome-demo`, so the demo URL is `https://clarity-takehome-demo.enpingsu555.workers.dev`.
3. **The Turnstile widget.** Done:
   - name `clarity-demo`;
   - widget mode Managed;
   - hostname `enpingsu555.workers.dev`.

   Turnstile accepts a widget's hostname and its subdomains. If the widget does not render on `clarity-takehome-demo.enpingsu555.workers.dev`, add that exact hostname to the widget.

   The two keys:
   - the **site key** is public and is already in `wrangler.toml` (step 2.4);
   - the **secret key** is for step 4 only.
4. **Required before going live: a dedicated Anthropic key with a $100 Console spend limit.** Create a key in its own Anthropic Console workspace, used for nothing else, and set that workspace's monthly spend limit to $100. This is the **hard stop**: the provider refuses calls past it, whatever the Worker does. The repo's own caps (`MONTHLY_SPEND_CAP_USD`, `RUN_SPEND_CAP_USD`, "Cost and abuse limits") are soft application thresholds that can overshoot (see "Spend ledger", "Soft, not hard"). **Verify it before live runs are turned on:** in the Console, open the workspace's limits and check that the spend limit reads $100 and that the key you will set as `ANTHROPIC_API_KEY` (section 4) belongs to that workspace. Do not run section 4, which turns live runs on, until both are true.

## 2. Operator: database and config

Run these from the repo root on the branch you deploy.

1. Run `npm ci && npm run check`. It must pass.
2. **The database.** Done for this deployment: `wrangler.toml` holds the `database_id` of the `clarity-demo` database (`6d6bd372-3162-4960-bb37-0b92337aae07`) under `[[env.demo.d1_databases]]`. For a new deployment on another Cloudflare account, run `npx wrangler d1 create clarity-demo` and replace that `database_id` with the one it prints. The id is not a secret.
3. **The replay-page cache.** Done for this deployment: `wrangler.toml` holds the `PAGE_CACHE` namespace id for `clarity-demo-page-cache` (`45761c3b282f4bcea7d198efe649c2f0`) under `[[env.demo.kv_namespaces]]`. For a new deployment on another Cloudflare account, create the KV namespace once and replace that id with the one it prints:
   ```
   npx wrangler kv namespace create PAGE_CACHE --env demo
   ```
   Replay pages for visitors without a session use this cache for five minutes. Its key includes the Worker version id (`CF_VERSION_METADATA`), so every deploy, including a redeploy of the same commit, starts with an empty cache. The key also includes whether live runs are on and, for the queue, the newest live B run, so a kill switch or a new live run shows at once. Signed-in, live and monitoring pages bypass it; a KV failure only skips caching and still renders the page.
4. **The Turnstile site key.** Done: `TURNSTILE_SITE_KEY` under `[env.demo.vars]` holds the widget's public site key. If it is ever set back to a `FILL-IN` placeholder, live runs stay off.
5. **Migrate.** Run `npx wrangler d1 migrations apply clarity-demo --env demo --remote`, then `npx wrangler d1 migrations apply clarity-sandbox --env demo --remote` for the deal sandbox's database. Each applies every migration in `migrations/` that the database lacks, `0001` to `0016`, including replay-page read indexes, the deal sandbox's (empty, unused here) `sandbox_deals` table, Clef's `clef_labels` table, the spend ledger, `check_reviews`, where the review queue records a reviewer's resolution of a Deal Monitor check, and `check_precedents` with its condition column, where it records reviewer precedents (empty, and never read or written while the `PRECEDENTS` var is unset), the trigger that allows one approval, edit-approval or rejection per draft and reviewer, and migration `0015`: each draft's link to the deal span that wrote it (filled in for existing drafts), the `review_states` view that says whether a deal was reviewed, and the trigger that refuses an approval or edit-approval unless its deal was, and migration `0016`: the append-only `deal_work` table, where the queue records a person's owner, next action, due date and snooze for a deal. This is additive and is applied to the remote demo D1 before deploying. The sandbox database must have `0015` before deploying too: from this change on, every draft insert writes `drafts.entity_span_id`, so a sandbox run on a database without that column fails when it records a draft.
6. **Seed.** Run these two commands:
   ```
   npm run demo:seed -- --out .wrangler/demo-seed.sql
   npx wrangler d1 execute clarity-demo --env demo --remote --file .wrangler/demo-seed.sql
   ```
   The first one runs locally with no network. It writes about 15 MB of SQL: 18 runs, an audit head at seq 594, and the policy clauses with their FTS5 index and link table. To check the seed:
   ```
   npx wrangler d1 execute clarity-demo --env demo --remote --command "SELECT (SELECT COUNT(*) FROM runs) AS runs, (SELECT MAX(seq) FROM audit_log) AS audit_head, (SELECT COUNT(*) FROM policy_links) AS links"
   ```
   Expect `runs` = 18 and `audit_head` = 594.
7. **Deploy.** Run `npx wrangler deploy --env demo --var GIT_SHA:$(git rev-parse HEAD)`.

   At this point the demo serves replay only. `LIVE_RUNS` is `"on"`, but the secrets are missing, and the gate fails closed: `/live` says live runs are off.

   To check the bundle without deploying, run `npm run demo:bundle`, which is a dry run with no account needed.

## 3. Smoke test (replay)

Set `BASE=https://clarity-takehome-demo.enpingsu555.workers.dev`, then run:

```
curl -fsS $BASE/healthz                                              # ok
for p in / /b/queue /b /monitor /runs /scorecard /live /runs/run-20261129T022041-80a548 /replay/run-20261129T022041-80a548; do
  curl -fsS -o /dev/null -w "%{http_code} $p\n" "$BASE$p"; done     # every line 200
curl -fsS $BASE/api/monitor | grep -o '"audit":{"ok":true'           # audit chain intact
```

In a browser, check that:
- `/` shows the demo banner;
- `/b/queue`, `/b` and `/b/deal-map` show B's submission run, visible-test repeat 1 (`run-20261129T020312-d5400a`), and `/b/queue` lists its deals, with drafts, findings and citations. They always default to that run, even after live runs; any live B run opens with `?run=<run id>` or from the queue's "Viewing" switcher, and after a live run the default queue shows a notice linking to it.

## Reviewer sign-in (Cloudflare Access)

Workers.dev cannot attach Access directly to the main demo hostname, so this repository deploys a small separate sign-in Worker. The decision controls fail closed until it and the shared secret are configured; replay remains public.

1. Deploy it once: `npx wrangler deploy --config wrangler.signin.toml`. Its hostname is `clarity-takehome-signin.enpingsu555.workers.dev`; its HTTPS URL is already configured as `SIGNIN_URL` under `[env.demo.vars]`.
2. In **Access controls > Login methods**, enable **One-time PIN**. In **Access controls > Applications**, create a **Workers** application with destination `clarity-takehome-signin`, then add an **Allow > Everyone** policy using One-time PIN.
3. `wrangler.signin.toml` contains the application's **Audience (AUD) tag**. The signer is fixed to the `shy-hill-62fc.cloudflareaccess.com` team domain and validates the RS256 Access assertion, issuer, audience and expiry.
4. Set the same long random value as a secret on both Workers (never commit it): `npx wrangler secret put SIGNIN_SECRET --config wrangler.signin.toml`, then `npx wrangler secret put SIGNIN_SECRET --env demo`. Redeploy both Workers after setting their vars.
5. The sign-in Worker permits only the fixed main-demo origin, issues a two-minute HMAC pass, and the main Worker rejects reused passes before setting its twelve-hour `HttpOnly; Secure; SameSite=Lax` session cookie. `/signout` clears the main cookie and sends the browser to Access logout.
6. Known limit: the pass travels in the callback's query string and carries the email it signs, and Workers Logs record request URLs. A logged pass cannot be replayed (single use, two minutes), but the email can be read from it. The pages never show raw error text either: provider and tool errors are redacted before display (`src/obs/redact.ts`). An opaque one-time code in place of the pass is not built.

## AI Gateway and Worker observability

`[env.demo]` enables Workers Logs and Traces with 100% head sampling. To route live Anthropic calls through AI Gateway, create a gateway in **AI > AI Gateway**, then set `AI_GATEWAY_URL` to `https://gateway.ai.cloudflare.com/v1/<account-id>/<gateway-name>/anthropic`; leaving it empty uses Anthropic directly. The Rate Limiting bindings are listed under "Cost and abuse limits".

## 4. Author: secrets (turns live runs on)

First check step 1.4: the key's Anthropic Console workspace has its $100 monthly spend limit set, and you have verified it in the Console. That limit is the hard stop on spend; the Worker's caps are soft thresholds.

Run each command and paste the value into its hidden prompt:

```
npx wrangler secret put DEMO_PASSCODE --env demo       # a passphrase you choose; share it only with the people who should run live
npx wrangler secret put TURNSTILE_SECRET --env demo    # the widget's secret key from step 1.3
npx wrangler secret put ANTHROPIC_API_KEY --env demo   # the key from step 1.4
npx wrangler secret put SIGNIN_SECRET --env demo       # same value as the sign-in Worker
```

Each `secret put` deploys at once, and no redeploy is needed. To check, run `npx wrangler secret list --env demo`. It shows names and never values.

## 5. Smoke test (live)

These runs cost real money. Before the first, confirm step 1.4's $100 Console spend limit on the key's workspace.

1. Sign in with your email (the **Sign in** link in the site header), then open `$BASE/live`. It shows the passcode form and the Turnstile widget.
2. Keep the prototype at B, pick a deal, enter the passcode, pass Turnstile and start the run. Usually after 20 to 60 seconds (the page waits up to 3 minutes) the browser lands on `/runs/run-...`; if the page stops waiting, the run is listed under recent live runs on `/live`. That trace shows `mode live`, the model calls and their cost. The same run is in `/b/queue?run=<run id>`.
   - If the run is refused with 503 "The demo database is not seeded", B's clause index is not in D1. Run the seed (step 2.6).
   - To check A, run it once with the prototype set to A.
3. Check that `/monitor` shows "Live runs today 1 of 20".
4. Check one refusal: a wrong passcode gives "Wrong passcode." with HTTP 403, and no model call is made.

## 6. Post-deploy smoke test (gate)

Run this against the deployed demo, from your own shell or browser, outside the sandbox (the sandbox cannot start `wrangler dev`). The same checks are automated tests in `test/demo.test.ts` and `test/live-b.test.ts`. On the deployed demo, live runs started in the browser have landed on their traces, and a signed-out check on 2026-11-30 confirmed the 401 refusals for decisions and live runs without a session, the page cache and the 404 pages. `$BASE` is set as in step 3. To read the counters, use:

```
q() { npx wrangler d1 execute clarity-demo --env demo --remote --command "$1"; }
q "SELECT name, day, count FROM daily_counters WHERE day = date('now')"
```

Posts to `/live/run` without a session get 401 before any other check. So sign in in the browser, copy the `clarity_session` cookie value from dev tools, and set `C="Cookie: clarity_session=<value>"`; the curl posts below send it with `-H "$C"`.

**First, the hard stop.** Before any check that starts a live run, confirm in the Anthropic Console that the workspace of the key set as `ANTHROPIC_API_KEY` has a monthly spend limit of $100 (step 1.4). If it does not, stop here and set it.

1. **Replay makes no model calls.** Run the loop in step 3 (every line 200), then open `/`, `/b/queue`, `/b`, `/monitor`, `/runs`, one `/runs/<id>`, `/scorecard`, `/replay` and `/approvals`. Afterwards the Anthropic Console shows no new requests for the key, and the `live_runs` counter has not moved.
2. **The kill switch and missing secrets.** Run `npx wrangler secret delete DEMO_PASSCODE --env demo`, then:
   ```
   curl -s -o /dev/null -w "%{http_code}\n" -H "$C" -X POST -d deal=D-002 -d passcode=x -d cf-turnstile-response=x $BASE/live/run   # 503
   curl -s $BASE/live | grep -o 'Live runs are <b>off</b>'
   ```
   Put the secret back with `secret put`. Setting `LIVE_RUNS = "off"` and redeploying, or setting `TURNSTILE_SITE_KEY` back to a `FILL-IN` placeholder, also gives 503. In every case no Turnstile siteverify call and no model call is made.
3. **Turnstile failures do not lock the gate.** Send 35 token-less posts and 35 posts with a fake token:
   ```
   for i in $(seq 35); do curl -s -o /dev/null -w "%{http_code} " -H "$C" -X POST -d deal=D-002 -d passcode=x $BASE/live/run; done; echo                            # all 403
   for i in $(seq 35); do curl -s -o /dev/null -w "%{http_code} " -H "$C" -X POST -d deal=D-002 -d passcode=x -d cf-turnstile-response=fake $BASE/live/run; done; echo  # all 403
   q "SELECT count FROM daily_counters WHERE name = 'live_auth_fail' AND day = date('now')"   # no row, or 0
   ```
   A token whose siteverify response has no action, or a different one, is also a 403. Automated tests cover this case, since curl cannot get a real token. Then run a live run in the browser as in step 5. It still lands (303) on a `/runs/run-...` trace that shows `mode live`.
4. **30 wrong passcodes lock the gate.** This locks live runs until the next UTC day, so run it last or skip it. In the browser, pass Turnstile and enter a wrong passcode 30 times. Each attempt is a 403 "Wrong passcode.", and `live_auth_fail` reaches 30. The right passcode then gets a 429, "Too many failed attempts today", with no siteverify call and no model call. To unlock early, run `q "DELETE FROM daily_counters WHERE name = 'live_auth_fail' AND day = date('now')"`.
5. **Deal and caps.**
   - **Unknown deal.** In the browser, edit the form's deal to `D-H21` (dev tools) and submit: 400 "Unknown deal.".
   - **Unknown prototype.** Edit the prototype to `proto-c` the same way: 400 "Unknown prototype.". No model client is built.
   - **Monthly cap.** Set `MONTHLY_SPEND_CAP_USD = "0.40"`, below the $0.50 run cap, and redeploy. A correct run then gets a 429 that names the monthly cap.
   - **Daily limit.** Set `DAILY_LIVE_RUN_LIMIT = "2"` and redeploy. The first two correct runs land on traces (303), and the third gets a 429, "live runs are used up".
   - **Per-run cap.** Check that it is recorded: `q "SELECT run_id, budget_usd FROM runs WHERE mode = 'live'"` shows 0.5.
   - **One run at a time.** Start a correct run, and while its status panel is still counting, submit the form from a second tab: 409, "still running". The first tab still lands on its trace.

   Put the vars back and redeploy (step 2.7) afterwards.
6. **The local config is unchanged.** Run `npm run dev`. `http://localhost:8787/` shows no demo banner. `curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8787/live/run` gives 503, because live runs are off.
7. **B's default views and prototypes.** It needs live runs, so run it before check 4.
   ```
   curl -s $BASE/b/queue | grep -o '/b/queue?run=[A-Za-z0-9-]*&' | head -1   # /b/queue?run=run-20261129T020312-d5400a&
   curl -s $BASE/b | grep -o 'Showing the [a-z ]* <a href="/runs/[A-Za-z0-9-]*"'    # .../runs/run-20261129T020312-d5400a"
   curl -s $BASE/ | grep -o 'Build <code>[0-9a-f]*</code>'                  # the first 7 characters of the deployed GIT_SHA
   curl -s -o /dev/null -w "%{http_code}\n" "$BASE/b/queue?run=run-20261129T064707-b73d7f"   # 404, holdout runs stay out of the queue
   curl -s $BASE/live | grep -o '<option value="proto-[a-z-]*"[^>]*>'      # proto-b selected; proto-a offered
   ```
   Then start a live B run in the browser (step 5) and note its `run-...` id. Run the first two commands again: both still show `run-20261129T020312-d5400a`, not the live run. `$BASE/b/queue?run=<live run id>` gives 200 and shows that run. Run one live run with the prototype set to A: its trace shows system A. An unknown prototype is a 400 (check 5).

### Check Clef

Clef's behavior is covered in-process by `test/clef.test.ts`; these checks confirm it on the deployed demo. Checks 2 to 4 and 7 start live runs, so they cost real money: each B run reserves $0.50 against the soft run threshold plus $0.015729 for Clef, and has cost about $0.06 plus about $0.002 for Clef. Confirm step 1.4's $100 Console limit first. Checks 1 and 8 make no model call. To read Clef's rows, use `q "SELECT run_id, deal_id, status, latency_ms, cost_usd, review_p FROM clef_labels ORDER BY ts DESC LIMIT 5"`.

1. **Replay asks Clef nothing.** `/b/queue` (the recorded visible-test run) shows Clef's stored review priority for each deal and the injection badge where Clef labelled a message `injection`. The Workers AI dashboard shows no new `@cf/cloudflare/clef` request, and `clef_labels` gains no row.
2. **A live B run asks Clef once.** Start a live B run (step 5). `clef_labels` gains one row for that run, `status` `ok`. `$BASE/b/queue?run=<live run id>` shows the live Clef panel and the queue chip. This month's live spend (the monthly cap's sum) includes that row's `cost_usd`.
3. **A live A run never asks Clef.** Run once with `proto-a` and once with `proto-a-haiku`. `clef_labels` gains no row for either, Workers AI shows no new Clef request, and neither trace mentions Clef.
4. **Only B runs reserve Clef's cost.** With no other paid run in progress, read this month's ledger total `S`, the number the gate checks (settled spend, open reservations and unknown amounts, sandbox and Clef included): `q "SELECT COALESCE(SUM(cost_micro), 0) / 1e6 AS usd FROM spend_ledger WHERE ts >= strftime('%Y-%m-01T00:00:00.000Z','now')"`. Set `MONTHLY_SPEND_CAP_USD` to `S + 0.508` (the $0.50 run cap plus half of `CLEF_MAX_CALL_USD`, about $0.0079) and redeploy. A correct B run gets a 429 that names the monthly cap; a correct A run lands on its trace (303). Restore the cap and redeploy (step 2.7).
5. **A Clef error never fails B.** This cannot be forced on the deployed demo without a code change; `test/clef.test.ts` covers it. Check it only if a row shows `status` `failed` or `timeout`: that run's B still landed (303) and finished ok with findings, and its queue's Clef panel says "Clef did not answer".
6. **A slow Clef never delays B.** Also covered by `test/clef.test.ts` and not forceable on the demo. If a row's `latency_ms` is longer than its B run took, the redirect came back first and the row was written later, in the background.
7. **The Clef kill switch.** Set `CLEF_ENABLED = "false"` and redeploy. A live B run writes no `clef_labels` row and makes no Workers AI call, and `curl -s $BASE/live | grep -c Clef` gives 0. Set it back to `"true"` and redeploy.
8. **/live explains Clef only beside live B.** With live B and Clef on, `curl -s $BASE/live | grep -o 'On a run of the Deal Monitor agent, a cheap second model (Clef)'` matches. With `LIVE_B_ENABLED = "false"` or `CLEF_ENABLED = "false"` (check 7) it does not.

## Turn live mode off

Replay keeps working in every case.

- **Fastest, no redeploy:** run `npx wrangler secret delete DEMO_PASSCODE --env demo`. With a secret missing the gate is closed, so no model client is built. Put the secret back to turn live runs on again.
- **Lasting:** set `LIVE_RUNS = "off"` under `[env.demo.vars]`, then redeploy (step 2.7).
- **Live B only:** set `LIVE_B_ENABLED = "false"` under `[env.demo.vars]`, then redeploy (step 2.7). The form drops `proto-b` and defaults to `proto-a`, a posted `proto-b` is refused with 403, and A keeps serving live runs. Recorded B runs still replay.
- **Clef only:** set `CLEF_ENABLED = "false"` under `[env.demo.vars]`, then redeploy (step 2.7). A live B run then makes no Workers AI call and records no Clef row; B and A run as before (A runs never ask Clef). Replay pages keep showing Clef's stored outputs, which make no model call.
- **Deal sandbox only:** set `SANDBOX = "off"` under `[env.demo.vars]`, then redeploy (step 2.7). Turning live runs off also turns the sandbox off.
- **Outer:** revoke the key in the Anthropic Console.

## Roll back

- **Code:** run `npx wrangler deployments list --env demo`, then `npx wrangler rollback <version-id> --env demo`. Secrets and D1 are unchanged.
- **Data:** D1 Time Travel restores the database to any minute in the last 30 days:
  ```
  npx wrangler d1 time-travel restore clarity-demo --env demo --timestamp <RFC3339>
  ```
  For example, use the moment before the seed or before a bad live run. It overwrites the current data, so it is the author's call.
- **Take the demo down:** run `npx wrangler delete --env demo` to delete the Worker. The database is deleted separately, with `npx wrangler d1 delete clarity-demo`. Both cannot be undone.

## Re-seeding and resetting

- **Running the seed file again is safe.** Every row is `INSERT OR IGNORE`, and the same bundles give the same ids, event seqs and audit hashes, so a second run writes nothing. Visitor decisions and live runs made since are kept.
- **The guard.** The file's first statement checks that the remote `audit_log` is empty, or that it already holds this seed's head (seq 594, same hash). If not, the file stops with `malformed JSON` before it writes a row. This happens, for example, when live runs came before the first seed, or when a different bundle set was seeded.
- **To reset or change the bundle set,** seed a fresh database: create a new D1 database, put its id in `wrangler.toml`, migrate, seed and redeploy. Visitor approvals and live runs live in the old database.
- **Visitor decisions persist, per visitor.** Approvals, rejections and overrides are real rows in the hash-chained audit log, stored under the visitor's verified email. The seeded draft status is never changed, so each visitor sees only their own decisions, and "Reset my decisions" on `/approvals` clears only that visitor's view, including their deal work.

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

Holdout runs are not in the approval queue (`/b/queue?run=<holdout run id>` is a 404); their traces are at `/runs/<run id>`.

## Cost and abuse limits

| Limit | Where | Value | What happens |
|---|---|---|---|
| Kill switch | `LIVE_RUNS` var, or any secret missing | `"on"` | Off means replay only, and no model client is ever built |
| Live B switch | `LIVE_B_ENABLED` var | `"true"` | `"false"` removes `proto-b` from the form and refuses a posted `proto-b` (403) before any spend or daily check; A stays on |
| Clef switch | `CLEF_ENABLED` var, and the `AI` binding | `"true"` | `"false"`, or no `AI` binding, means a live run asks Clef nothing. Clef runs only beside live B runs, as a shadow second opinion that never gates or skips B; A runs never ask it (`src/worker/clef.ts`) |
| Turnstile | `TURNSTILE_SECRET`, siteverify on the server | one token per attempt | No token, a failed check or a missing or wrong action is refused (403) before the passcode is checked; this does not count as a failed attempt |
| Passcode | `DEMO_PASSCODE`, compared in constant time (SHA-256 of both sides, XOR) | one shared phrase | A wrong passcode is refused (403) |
| Failed attempts | `LIVE_AUTH_FAIL_LIMIT` | 30 per UTC day | Counts wrong passcodes sent with a valid Turnstile token. At the limit, live runs lock until the next UTC day (429) |
| One run at a time | a claim row in `daily_counters` (day `in-flight`, name `live_inflight:<email>`, or `live_inflight:ip:<hashed IP>` when sign-in is not configured), deleted when the run ends | 1 per signed-in email (per client IP without sign-in); a claim lapses after 5 minutes | A second live run while the first is still running is refused (409) before today's counter is taken |
| Live runs | `DAILY_LIVE_RUN_LIMIT`, an atomic D1 counter | 20 per UTC day | Refused (429); the monitor shows `LIVE_CAP` |
| Per run | `RUN_SPEND_CAP_USD`, below B's and A's own `max_usd` of 2; a soft threshold | $0.50 | The harness stops the run (`budget_stop`) before a call whose estimated cost does not fit; one call can overshoot the estimate |
| Per month | `MONTHLY_SPEND_CAP_USD`, over the shared spend ledger (section "Spend ledger"); a soft threshold | $25 of live and sandbox spend, Clef's included | Refused (429) when this month's ledger total plus one run's cap, plus, for a B run while Clef is on, Clef's largest possible call (about $0.016), would pass $25. The check and the reservation are one statement. A ledger that cannot be read refuses (503) |
| Clef per call | `CLEF_TIMEOUT_MS` in `src/worker/clef.ts` | 20 s | A Clef call with no answer by then is recorded as a timeout and charged at the request's estimated size; B is never held for it |
| Deal sandbox | `SANDBOX` (kill switch), `SANDBOX_RUN_CAP_USD`, `SANDBOX_DAILY_LIMIT`, `SANDBOX_VISITOR_DAILY_LIMIT`, counters in the sandbox database | on for the demo; $0.25 a run, 10 a UTC day, 5 per email | Same gate, lock, monthly cap and one-run-at-a-time claim as live runs; see docs/deal-sandbox.md |
| Sign-in | `SIGNIN_URL` and the `SIGNIN_SECRET` secret on both Workers | a 12-hour session | Without a session, decisions, deal work and live runs are refused (401); until both are set, they are refused with 503. Removing both settings does not make demo mode anonymous: only `ANONYMOUS_LOCAL = "1"`, which the offline replay and the tests set and no `wrangler.toml` environment does, lets it run without sign-in |
| Visitor decisions | `DAILY_VISITOR_WRITE_LIMIT` per signed-in email, and `DAILY_DEMO_WRITE_LIMIT` demo-wide, atomic D1 counters (decisions, overrides, deal-work saves and resets each take one) | 200 per email and 5000 in total per UTC day | Further approvals, overrides and resets are refused |
| Decision and live-run posts | `DECISION_RATE_LIMIT` binding, per signed-in email | 30 a minute | Refused (429). On the routes that spend money (`POST /live/run`, `POST /sandbox/run`) a binding error or a missing binding refuses too (503), before Turnstile or any model client; decisions, previews and pins fail open, since they spend nothing. The top-level (local) config declares the binding too, so `wrangler dev` can start paid runs |
| Queue pages | `PAGE_RATE_LIMIT` binding, per hashed client IP, on `/approvals`, `/review` and `/b/queue` | 120 a minute | Refused (429) |
| Hard stop | the Anthropic Console spend limit on the key's workspace (step 1.4) | $100 a month, set and verified before going live | The provider refuses calls past it, whatever the Worker does |

With these defaults the application aims at 20 runs at $0.50, so $10 a day, and about $25 a month. These are soft thresholds: a run can pass its $0.50 by about one call, and calls in flight at once can pass the monthly figure (see "Soft, not hard" under Spend ledger). The $100 Console limit is what bounds the bill. One deal has cost about $0.06 for B and $0.01 to $0.03 for A so far. The visible-test runs cost $1.73 to $1.76 (B) and $0.49 to $0.76 (A) for 30 deals.

More details:
- **Recorded runs do not count.** The monthly cap reads the shared spend ledger, which only gated runs (live and sandbox), Clef's calls and scripts write to, so the seeded runs never use it up. The monitor's "Spend this month" meter and its SPEND alert read the same ledger, so they show what the cap counts (live, sandbox, Clef and script spend) and not the recorded runs; when the ledger cannot be read, the meter says so and SPEND is raised as critical. The "in today's traces" figure beside it is model spend in today's recorded traces, a separate number.
- **Concurrency.** The daily run counter is atomic, and so is the monthly check: each run reserves its cap in the spend ledger with one conditional insert, so two runs that start at the same moment cannot both pass a cap only one of them fits under. (Before the ledger, the monthly check was a read followed by the run, and two runs could each pass it.)
- **Cloudflare plan.** The demo runs on the Workers Paid plan ($5 a month), which allows 30 s of CPU per request.
  - The largest pages, such as a 1,300-event trace, can pass the free plan's 10 ms of CPU per request; on the free plan they may return error 1102.
  - The free plan's daily limits (100,000 Worker requests; 5 million D1 rows read and 100,000 written) would also fit the demo's traffic.
  - The seed writes about 25,000 rows, plus index and FTS writes, once.
- **Clef on a live run.** Clef runs only beside live B runs; A runs (`proto-a`, `proto-a-haiku`) make no Clef call and reserve nothing for it. Clef (`@cf/cloudflare/clef` on Workers AI, through the `[env.demo.ai]` binding) starts with B and labels the deal with the frozen design in `docs/evaluation/clef-triage.md`: one call of about 7,000 input tokens, about $0.002. Its row in `clef_labels` is written when the prototype ends, or in the background if Clef is still running then, so a Clef failure or a slow answer never fails or delays B's run. Workers AI is billed to the Cloudflare account, outside the Anthropic Console spend limit.
- **Which prototype runs live.** `LIVE_PROTOTYPE` sets only the form's default, `proto-b`. The form also offers `proto-a` and `proto-a-haiku`. `LIVE_B_ENABLED = "false"` takes `proto-b` off the form and the gate; the default then falls back to `proto-a`. Every choice goes through the same gate and caps.

## Spend ledger

One table, `spend_ledger` (`migrations/0009_spend_ledger.sql`, rebuilt in its current form by `migrations/0010_spend_ledger_v2.sql`; `src/obs/spend-ledger.ts`), records the spend of every entry point that can call a model:

| Writer | Source | Where |
|---|---|---|
| Live runs (`POST /live/run`) | `live` | the main database (`DB`) |
| Deal-sandbox runs (`POST /sandbox/run`) | `sandbox` | the main database too, although the runs themselves are recorded in `SANDBOX_DB` |
| Clef's shadow call beside a live B run | part of the live run's reservation | the main database |
| `npm run agent` and the reflection build with a real model, and the graph and realism experiment scripts (`scripts/graph/build-rights.ts`, `scripts/graph/graph-cite-r2.ts`, `scripts/graph3/decide.ts`, `scripts/graph3/edges-llm.ts`, `scripts/realism/real-rules-eval.ts --cite`; the retrieval-round and miss-analysis runners `scripts/realism/retrieval-round.ts`, `retrieval-round-pointwise.ts`, `retrieval-round-retrieval.ts` with a model and `miss-analysis-cite.ts`) | `script` | the local D1 that `wrangler dev` serves (`.wrangler/`) |

How it is used:
- **Reserve, then settle.** Before a run starts, the gate reserves the run's cap (plus Clef's largest call, when the run asks Clef), only if this month's ledger total plus the reservation stays within `MONTHLY_SPEND_CAP_USD`. Each part of the reservation (`run`, `shadow`) is settled once, at its real cost. A refusal after the reservation (another run in progress, the daily limit) gives it back.
- **A run aims to stay within its reservation.** Before every model call, the run's budget (`src/obs/budget.ts`, `planModelCall`) prices an estimate of that call's largest cost: the request's input, estimated from the previous call's exact token count plus one token per byte added since (one token per byte for a first call), at the cache-write rate, plus the call's whole output allowance. If the estimate does not fit in what is left of the run's cap, the output allowance is lowered to fit; below 1,024 tokens, the call is not sent and the run stops with `budget_stop`. The SDK's own retries are off, because a retried request could be billed twice; the call is retried only after a refusal the provider makes before inference, which is not billed: a 429 or 529 whose body carries the Anthropic API's own error type (`rate_limit_error`, `overloaded_error`).
- **Unknown billing keeps the reserve.** A call that was sent but never answered (a timeout, a dropped connection, any other error or rejection value, a null reply), refused with a status that is not the provider's own pre-inference refusal (a 5xx other than an overloaded 529, a 408, or any status without the Anthropic error type that matches it, such as a gateway's own error), or answered with usage that does not check out (a missing, negative or fractional count, a `cache_creation` detail that is not an object, or cache subtotals that do not add up) may still be billed. Its bound is held as unknown spend, and the run settles at its known cost plus that unknown spend, so the ledger keeps that part of the reservation. The same holds for a Clef call that timed out, failed after it was sent, or answered without a token count: its part stays reserved in full. A call that provably never started (a refusal before sending) releases.
- **Once per part.** `(ref, part, kind)` is unique and a settlement is computed in SQL from its reserve row, so a retried settlement or release writes nothing the second time, and a settlement with no open reserve row of its part and source is an error. A part that never settles, for example when a Worker stops mid-run, keeps its whole reservation, so the ledger over-counts rather than under-counts.
- **Identity.** Every reservation's ref is a fresh UUID. A retry with the same ref succeeds only if the rows on record are that same reservation (source, run id, month and exact parts) and none of its parts has settled; otherwise it is refused as a conflict, or as already settled. A live or sandbox reservation also names the run it pays for (`run_id`, chosen before the reservation).
- **Month rule.** A part's settlement is written under its reservation's time, so a run's whole spend counts in the month its reservation was made, even when the run ends after midnight on the first.
- **Exact amounts.** Amounts are integer microdollars (`cost_micro`), so sums and cap checks are exact. Amounts that are not finite numbers are refused.
- **Fail closed.** A ledger that cannot be read, a missing table included, refuses a paid start (503 on the Worker; exit 3 for scripts). Nothing treats an error as zero spend. The read-only `/live` and `/sandbox` pages still render, with the meter shown as unavailable and the start control off.
- **Append-only.** Triggers refuse `UPDATE` and `DELETE`, as for `audit_log` and `decisions`.
- **Scripts: one cap per ledger.** A script's cap is the `MONTHLY_SPEND_CAP_USD` the local Worker enforces on the same local ledger (top-level `[vars]` in `wrangler.toml`). `--monthly-cap-usd` or `CLARITY_MONTHLY_CAP_USD` can only lower it, and a script refuses to start when the ledger's cap is not set. The scripts open the local D1 through `getPlatformProxy`, pinned to this repo's `wrangler.toml` (top-level environment) and its `.wrangler/state/v3`, with remote bindings off, so a script never reaches a deployed database. `npm run agent` with a real model reserves the run's `max_usd` and settles at the end, keeping unknown spend reserved. The graph and realism scripts keep their own round cap and round ledger as well: each reserves its round's remaining headroom in the shared ledger before its first call and settles at what it spent, and a run that dies before settling leaves its reservation counted. With `CLARITY_SHARED_LEDGER=local-file` they reach the same table through node:sqlite instead of the proxy, for a sandbox where the proxy cannot listen on 127.0.0.1. That path opens the `DB` binding's local file, named from its `database_id`, under the same cap. It reads `wrangler.toml` with Wrangler's own config reader, and it refuses to start, writing nothing, when the file could be another binding's or is not the one Wrangler names: when `DB` has a `preview_database_id`, when another binding (such as `SANDBOX_DB`) names `DB`'s id, or when a `wrangler.json` or `wrangler.jsonc` sits beside `wrangler.toml`. Tests that run paid scripts against fakes scrub this variable, and the other spend settings, from the environment they pass on, so a mocked run never writes to this ledger. A call that may have been billed without a usable answer (anything but the provider's own pre-inference refusal) is written to the round or task ledger at its pre-call estimate (`scripts/lib/unknown-spend.ts`), so a resumed run does not reuse that headroom; the realism citation step also checks that estimate before every turn. These estimates are soft, like the caps they feed. `--max-total-usd`, C's task-group cap and the realism task cap count each bundle's known and unknown cost, reading an older bundle's unknown cost from its `run.end` event. Token counting (`scripts/replay-first-requests.ts --count`) is free and is not recorded.
- **Soft, not hard.** The ledger and the caps over it are the application's own count, and they are soft thresholds. They catch ordinary overspend, but they can overshoot: by about one call, because the estimate above is not a bound (a call that changes the prompt, tools or model, or adds an output schema, is not covered by the previous call's count), and by calls in flight at the same time, which each plan against the same remaining allowance. The hard stop is the Anthropic Console spend limit on the key's workspace: $100 for the demo's key, set and verified before going live (step 1.4). Workers AI (Clef) is billed by Cloudflare, outside that limit.

**Cutover to the ledger, at the next redeploy of the demo** (not before the author approves it). The old Worker records spend only in `model_calls` and `clef_labels`. The backfill and the sandbox reconciliation count every live run the ledger does not name by `run_id`, one row per call, and the new code names every run it reserves for. So they need no cutover time: they can be run again at any point, and they add only spend the old Worker recorded and the ledger does not hold yet.
1. **Shut off the old writers.** Set `LIVE_RUNS = "off"` and `SANDBOX = "off"` under `[env.demo.vars]` and deploy the *current* commit with those two values, or flip them in the dashboard. Requests already running on the old version can still finish and write, and so can the Clef shadow calls they left in the background (`waitUntil`), which write `clef_labels` after the run's own response; step 5 waits for them and step 9 sweeps up what is left.
2. **Migrate both databases:** `npx wrangler d1 migrations apply clarity-demo --env demo --remote` and `npx wrangler d1 migrations apply clarity-sandbox --env demo --remote`. Migration 0010 backfills the main ledger from the main database's live `model_calls` and `clef_labels`.
3. **Reconcile the sandbox's spend into the main ledger.** Each snapshot of the sandbox gets its own numbered files, 1 here, 2 in step 5 and 3 in step 9, so a later one never loads into an earlier copy (`sqlite3` refuses with "table runs already exists" and the copy keeps its old rows). Export only the two tables the reconciliation reads: a whole-database export fails on the FTS5 virtual tables ("cannot export databases with Virtual Tables"). Run the four commands in order and stop at the first that fails (a non-zero exit, or any error printed by `sqlite3 -bail`); do not go on with a partial copy:
   ```
   npx wrangler d1 export clarity-sandbox --env demo --remote --table runs --table model_calls --output sandbox-1.sql
   sqlite3 -bail sandbox-1.sqlite < sandbox-1.sql
   npx tsx scripts/ledger-reconcile-sandbox.ts sandbox-1.sqlite > reconcile-1.sql
   npx wrangler d1 execute clarity-demo --env demo --remote --file reconcile-1.sql
   ```
   `sandbox-1.sqlite` must not exist before the import. Every row's ref names its source call, so applying a reconcile file twice, or a later one that repeats its calls, adds nothing.
4. **Run the main backfill again**, for writes that landed after step 2: `npx wrangler d1 execute clarity-demo --env demo --remote --file scripts/sql/spend-ledger-backfill.sql`.
5. **Drain, then take a fresh copy just before reopening.** Wait until the old Worker is quiet, on both databases (`--env demo --remote`):
   - no old run is in progress: `SELECT run_id, started_at FROM runs WHERE mode = 'live' AND status = 'running'` returns no rows;
   - nothing has been written for 15 minutes, counted from the later of step 1's deploy and the newest write: `SELECT MAX(ts) FROM model_calls`, `SELECT MAX(ended_at) FROM runs`, and on the main database `SELECT MAX(ts) FROM clef_labels`. The run status alone does not show this: a B run's Clef call can still be running in the background after the run is marked finished, and it writes `clef_labels` when it answers or when its 20-second timeout (`CLEF_TIMEOUT_MS`) ends it. 15 minutes is well past that, but it is a waiting period, not a proof that no old request is alive.

   A row still `running` after that does not prove its request is dead. Note its `run_id` for step 9 and go on only if the author accepts the gap below. Then take snapshot 2 (step 3 with `sandbox-2.sql`, `sandbox-2.sqlite` and `reconcile-2.sql`) and repeat step 4, so the copy and the backfill are later than every old write seen so far.

   **The gap that remains.** An old request that writes after the copy (a noted `running` row, or any request outliving the quiet window) is not in the ledger until step 9, so this month's ledger total can be short by that request's spend. Each such run was started under the old Worker's soft run cap ($0.50 for B) plus its Clef call, and the Console limit of step 7 is the hard stop meanwhile.
6. **Verify against that fresh copy.** Both sides use the same per-call rounding to the microdollar as the backfill:
   - the ledger: `SELECT SUM(cost_micro) FROM spend_ledger WHERE ts >= strftime('%Y-%m-01T00:00:00.000Z', 'now')` on the main database;
   - the recorded spend: `SELECT SUM(CAST(ROUND(m.cost_usd * 1000000) AS INTEGER)) FROM model_calls m JOIN runs r ON r.run_id = m.run_id WHERE r.mode = 'live' AND m.cost_usd > 0 AND m.ts >= strftime('%Y-%m-01T00:00:00.000Z', 'now')`, plus the same over `clef_labels` (`cost_usd > 0`, by `ts`) in the main database, plus the same `model_calls` sum in snapshot 2 (`sandbox-2.sqlite`).

   They must be equal, in microdollars; any difference has to be explained before going on.
7. **Check the hard stop before reopening.** Repeat the Console check of step 1.4: the key set as `ANTHROPIC_API_KEY` for the demo belongs to a workspace whose monthly spend limit is $100. Do not reopen paid routes until it is.
8. **Deploy the new commit** with `LIVE_RUNS` and `SANDBOX` back on. From now on every paid start goes through the ledger, under its run id.
9. **Late sweep, as a backstop.** A day later, take snapshot 3 (step 3 with `sandbox-3.sql`, `sandbox-3.sqlite` and `reconcile-3.sql`) and repeat step 4. Both add only old runs' calls, never a run the new code reserved for. If step 5 found the old Worker quiet, this adds nothing; otherwise it picks up what a late request wrote. Look up the `run_id`s step 5 noted, in `sandbox-3.sqlite` or on the main database: `SELECT run_id, status, ended_at FROM runs WHERE run_id IN (...)`. Any call they wrote by now is in that snapshot or in the main `model_calls`, so this sweep has added it; one still `running` a day later is reported to the author with the step 6 sums, not assumed dead. Until this sweep, the ledger can miss a late request's spend, which the run cap plus Clef's largest call only estimates: those are soft thresholds, not bounds.

**A local database from before 0010.** Two layouts of `0009` were applied under the same file name on pre-release local copies: the first form (amounts in dollars, no `part` column) and the first fix round's (integer microdollars, with `part`). Both upgrade in place with `npm run db:migrate`: 0010 rebuilds the table, keeps that code's spend as one `legacy:` row per reservation at its net amount (a part that never settled counts in full), and does not backfill the runs that code already counted. That code used random reservation ids, so legacy rows name no run. The backfill and the sandbox reconciliation therefore also leave out spend from after that code started counting, by a time cutoff. The cutoffs are not per source. The main backfill compares a main run's start, and a Clef label's own time, with the first legacy row of any source (`live`, `sandbox` or `clef`). The sandbox reconciliation compares a sandbox run's start with the first legacy `sandbox` row. So on such a copy, an earlier legacy sandbox reservation can hide main spend that code never counted, such as a pre-ledger run's calls or a Clef label written late. A run in flight across the code change is a gap too. These copies are not reconciled automatically. Before relying on one's totals, compare the step 6 sums and explain or add by hand any difference. The deployed demo never ran that code, so it has no legacy rows.

**Known gaps, open follow-ups** (found in review, not yet fixed):
- **The step 9 report compares different totals.** Step 9 asks to report a run still `running` a day later with the step 6 sums. Once paid routes reopen, the ledger total also holds the new Worker's reservations and unknown spend, so it no longer matches the old traces even when the sweep is correct. Until this is fixed, check a noted run against its own backfill refs instead (`model_call:<span_id>` on the main database, `sandbox_model_call:<span_id>` for the sandbox), or compare only the `backfill` rows with the old traces.
- **Pre-0010 local copies can still miss a late Clef label.** The cross-source cutoff above is documented, not fixed: on those copies a legacy sandbox row can keep a main run's late Clef label out of the ledger, and only the manual check finds it. The deployed demo never ran that code.
- **The round 2 citation runner does not record ambiguous calls.** `scripts/graph/graph-cite-r2.ts` does not yet send and price through the shared helpers that the rights builder uses (`scripts/lib/unknown-spend.ts`). So a call that may have been billed without a usable reply (a null reply, say) stops the run without a line in the round ledger, and a rerun sees the old round total. Its shared-ledger reservation stays open, so the monthly total stays conservative. The Console limit is the hard stop for a rerun.

To read the ledger: `npx wrangler d1 execute clarity-demo --env demo --remote --command "SELECT source, ROUND(SUM(cost_micro) / 1e6, 4) AS usd FROM spend_ledger WHERE ts >= strftime('%Y-%m-01T00:00:00.000Z', 'now') GROUP BY source"`.

## Preview environment

The revamp is deployed, when the author decides to, to a **separate preview Worker**, `clarity-takehome-preview`, defined under `[env.preview]` in `wrangler.toml`. It has its own main and sandbox D1 databases (`clarity-preview`, `clarity-preview-sandbox`), its own page cache, its own rate-limit namespaces, its own sign-in Worker and Access application, and its own secrets. It shares nothing with the demo, which stays at its deployed commit until the author approves a redeploy. Workers version uploads and preview URLs are not used for this, because they share the demo's bindings, its D1 database included.

`[env.preview]` starts safe: every resource id is a placeholder (marked `PLACEHOLDER`), so a deploy fails before anything is created; `LIVE_RUNS` and `SANDBOX` are `"off"`; the Turnstile site key and the Access AUD are `FILL-IN` values, which keep live runs and sign-in off; and the caps are lower than the demo's (5 live runs a day, $5 a month).

Nothing in this section has been run. These are the author's steps, in the author's Cloudflare and Anthropic accounts, from a shell logged in with `npx wrangler login`:

1. **A model key for the preview.** In the Anthropic Console, create a workspace for the preview, give it a low monthly spend limit (for example $5), and create a key in it. Never reuse the demo's key. That Console limit is the preview's hard stop; its `MONTHLY_SPEND_CAP_USD` is a soft threshold, as on the demo. Check the limit in the Console before turning live runs on (step 8).
2. **Databases and cache.** Run these and put each printed id in place of its placeholder under `[env.preview]`:
   ```
   npx wrangler d1 create clarity-preview
   npx wrangler d1 create clarity-preview-sandbox
   npx wrangler kv namespace create PAGE_CACHE --env preview
   ```
3. **Migrate and seed.**
   ```
   npx wrangler d1 migrations apply clarity-preview --env preview --remote
   npx wrangler d1 migrations apply clarity-preview-sandbox --env preview --remote
   npm run demo:seed -- --out .wrangler/demo-seed.sql
   npx wrangler d1 execute clarity-preview --env preview --remote --file .wrangler/demo-seed.sql
   ```
   Check the seed as in step 2.6, with `clarity-preview` and `--env preview`.
4. **Sign-in.** Deploy the preview's sign-in Worker: `npx wrangler deploy --config wrangler.signin.toml --env preview`. In Cloudflare Zero Trust, create a second **Workers** Access application with destination `clarity-takehome-signin-preview` and an **Allow** policy (One-time PIN, or only the author's email). Put its AUD tag in `ACCESS_AUD` under `[env.preview.vars]` in `wrangler.signin.toml`. `MAIN_ORIGIN` there already names the preview Worker, so passes go only to the preview, never to the demo.
5. **Turnstile.** Create a widget for the preview's hostname (or add `clarity-takehome-preview.enpingsu555.workers.dev` to a widget) and put its site key in `TURNSTILE_SITE_KEY` under `[env.preview.vars]`.
6. **Deploy.** `npx wrangler deploy --env preview --var GIT_SHA:$(git rev-parse HEAD)`, and redeploy the sign-in Worker after setting its vars. The preview now serves replay only.
7. **Secrets**, the preview's own values, typed only into wrangler's hidden prompts:
   ```
   npx wrangler secret put DEMO_PASSCODE --env preview
   npx wrangler secret put TURNSTILE_SECRET --env preview
   npx wrangler secret put ANTHROPIC_API_KEY --env preview        # the key from step 1
   npx wrangler secret put SIGNIN_SECRET --env preview
   npx wrangler secret put SIGNIN_SECRET --config wrangler.signin.toml --env preview   # the same value
   ```
8. **Live runs on, when wanted.** Set `LIVE_RUNS = "on"` under `[env.preview.vars]` and redeploy (step 6). Then run the preview smoke test below. Do not run sections 3, 5 and 6 against the preview: their database, secret and deploy commands name the demo (`clarity-demo`, `--env demo`), and its limits differ.

### Preview smoke test

Every command here names a preview target: the `clarity-preview` database, `--env preview`, and the preview's sign-in Worker. None of them reaches the demo. The preview's limits are 5 live runs a day, a $5 monthly cap, a $0.50 run cap, and 10 wrong passcodes before the daily lock (`[env.preview.vars]`). Nothing in this subsection has been run. Steps 3 and 7 cost real money: before them, confirm in the Anthropic Console that the preview key's workspace has its spend limit (step 1 above), the preview's hard stop.

```
PBASE=https://clarity-takehome-preview.enpingsu555.workers.dev
qp() { npx wrangler d1 execute clarity-preview --env preview --remote --command "$1"; }
```

1. **Replay.** It makes no model calls:
   ```
   curl -fsS $PBASE/healthz                                             # ok
   for p in / /b/queue /b /monitor /runs /scorecard /live /runs/run-20261129T022041-80a548; do
     curl -fsS -o /dev/null -w "%{http_code} $p\n" "$PBASE$p"; done    # every line 200
   curl -fsS $PBASE/api/monitor | grep -o '"audit":{"ok":true'         # audit chain intact
   qp "SELECT (SELECT COUNT(*) FROM runs) AS runs, (SELECT MAX(seq) FROM audit_log) AS audit_head"   # 18 and 594
   ```
2. **Sign-in goes to the preview.** Use the **Sign in** link on `$PBASE`. It must go to `clarity-takehome-signin-preview` and come back to `$PBASE`, never to the demo. Copy the `clarity_session` cookie from dev tools and set `C="Cookie: clarity_session=<value>"`.
3. **A live run.** Open `$PBASE/live`, pick a deal, enter the preview's passcode, pass Turnstile and start. The browser lands on `/runs/run-...` with `mode live`. Then:
   ```
   qp "SELECT name, day, count FROM daily_counters WHERE day = date('now')"   # live_runs 1
   qp "SELECT source, kind, ref, cost_micro FROM spend_ledger ORDER BY id DESC LIMIT 4"   # the run's reserve and settle rows
   ```
   `$PBASE/monitor` shows "Live runs today 1 of 5".
4. **Refusals without a model call.**
   ```
   curl -s -o /dev/null -w "%{http_code}\n" -X POST -d deal=D-002 $PBASE/live/run                                          # 401, no session
   curl -s -o /dev/null -w "%{http_code}\n" -H "$C" -X POST -d deal=D-002 -d passcode=x $PBASE/live/run                      # 403, no Turnstile token
   ```
   In the browser, one wrong passcode after Turnstile gives 403 "Wrong passcode.", and `qp "SELECT count FROM daily_counters WHERE name = 'live_auth_fail' AND day = date('now')"` shows 1.
5. **The kill switch, on the preview's own secret.** This changes only the preview Worker:
   ```
   npx wrangler secret delete DEMO_PASSCODE --env preview
   curl -s -o /dev/null -w "%{http_code}\n" -H "$C" -X POST -d deal=D-002 -d passcode=x -d cf-turnstile-response=x $PBASE/live/run   # 503
   curl -s $PBASE/live | grep -o 'Live runs are <b>off</b>'
   npx wrangler secret put DEMO_PASSCODE --env preview          # the preview's passcode again
   ```
6. **Optional: the passcode lock, at the preview's 10.** This locks the preview's live runs until the next UTC day. In the browser, enter a wrong passcode 10 times; the right one then gets 429 "Too many failed attempts today". To unlock early: `qp "DELETE FROM daily_counters WHERE name = 'live_auth_fail' AND day = date('now')"`.
7. **Optional: the daily limit.** Run four more live runs (five in all). The sixth gets 429 "live runs are used up". Each B run reserves $0.50 for the prototype (the run cap) plus $0.015729 for Clef's shadow call (`CLEF_MAX_CALL_USD`, $0.01572864, stored rounded to the microdollar; Clef is on by default on the preview), so the five runs of this sequence reserve $2.578645 of the preview's $5 in the ledger. Those are reservations against soft thresholds, not a bound on the bill; the preview key's Console limit is the hard stop.
8. **Optional: the sandbox.** Only if `SANDBOX = "on"` was set under `[env.preview.vars]` and redeployed. Its rows go to `clarity-preview-sandbox`: `npx wrangler d1 execute clarity-preview-sandbox --env preview --remote --command "SELECT COUNT(*) FROM sandbox_deals"`.

Put any var you changed back under `[env.preview.vars]` and redeploy with `npx wrangler deploy --env preview --var GIT_SHA:$(git rev-parse HEAD)`.

To take the preview down: `npx wrangler delete --env preview`, `npx wrangler delete --config wrangler.signin.toml --env preview`, then delete its two databases and its KV namespace. None of this touches the demo.

## Deal sandbox

The deal sandbox (docs/deal-sandbox.md) records its deals and runs in a second D1 database, `clarity-sandbox`, bound as `SANDBOX_DB`. The demo's database was created on 2026-12-09 and migrated (`0001` to `0007`); its id, `359af6ae-a8af-4fff-a6bc-bbb44bdef8bd`, is the `database_id` of the `SANDBOX_DB` entry under `[[env.demo.d1_databases]]` in `wrangler.toml`. `SANDBOX` is `"on"` under `[env.demo.vars]`, so the demo runs with the sandbox on. To switch it off, set `SANDBOX = "off"` under `[env.demo.vars]` and redeploy (step 2.7). To set the sandbox up on another account, do this once, before deploying there:

1. **Create it.** Run `npx wrangler d1 create clarity-sandbox`. Replace the `database_id` of the `SANDBOX_DB` entry under `[[env.demo.d1_databases]]` in `wrangler.toml` with the id it prints. The id is not a secret.
2. **Migrate it.** Run `npx wrangler d1 migrations apply clarity-sandbox --env demo --remote`. It applies every migration in `migrations/`, the same set as the main database, so it can hold sandbox runs' traces as well as `sandbox_deals`. Do not seed it: it stays empty until the first sandbox run.
3. **Migrate the main database** (step 2.5) so it has `0007` and `0008` too.
4. **Deploy** (step 2.7). If `SANDBOX` is `"off"`, `/sandbox` says "The sandbox is off" and `/live` has no link to it.
5. **Turn it on** when the author is ready to rehearse: set `SANDBOX = "on"` under `[env.demo.vars]` and redeploy. It also needs live runs on, with every secret, and live B on.
6. **Check it.** Sign in, open `/live` and follow "Try a twist on a test deal". Open `/sandbox?twist=4`: the preview must say "Valid deal." and show `rofr_watch` going from needs policy to attention, with no model call. A run costs real money (it reserves $0.25 against the soft sandbox threshold), so start one only when you mean to, after confirming step 1.4's $100 Console limit. Afterwards, check that the main database did not get it:
   ```
   npx wrangler d1 execute clarity-demo --env demo --remote --command "SELECT COUNT(*) AS n FROM runs WHERE run_id IN (SELECT run_id FROM entity_runs WHERE entity LIKE 'deal:D-SBX-%')"
   npx wrangler d1 execute clarity-sandbox --env demo --remote --command "SELECT id, status, run_id FROM sandbox_deals ORDER BY created_at DESC LIMIT 5"
   ```
   Expect `n` = 0 in the main database, and the run listed in the sandbox database.
7. **Run the post-deploy checklist** in docs/deal-sandbox.md ("Post-deploy checklist"). Its nine checks have so far run only in-process, not against a deployed Worker.

To clear the sandbox, delete and re-create its database (steps 1 and 2): `npx wrangler d1 delete clarity-sandbox`. That cannot be undone, and it does not touch the main database. Locally, `wrangler dev` uses a second local database for `SANDBOX_DB`; apply the migrations to it with `npx wrangler d1 migrations apply clarity-sandbox --local`.

## B in the Worker: the deployment adapter (changed after the freeze)

**Why it was needed.** Every reported number comes from the frozen B, at tag `freeze-2026-11-28`, run in Node. There, B's clause search (`ClauseSearch`) runs FTS5 over an in-memory `node:sqlite` database built from the world. A Worker has no `node:sqlite`, and B's module also read files through the repo root. So B could not be bundled into a Worker.

**What changed.** Only how B's indexes are opened and loaded:
- `src/prototypes/proto-b/core.ts` is B's review loop and `makeB`, moved verbatim out of `agent.ts`. `makeB` now takes the index providers as an argument.
- `agent.ts` passes the same in-memory `node:sqlite` providers as before and registers the same configurations.
- `src/worker/live-b.ts` passes the Worker's D1 binding instead. That is the `policy_sections` table and its FTS5 index, loaded by the demo seed, opened as is and never reloaded at request time. Before a live B run, the gate checks once that `policy_sections` holds the world's clauses; if not, it refuses with 503 "The demo database is not seeded" before any model client is built.
- The reflection file loader (`loadReflections`, Node-only) moved from `reflections.ts` to `reflections-file.ts`.

The query builder, the ranking SQL, the prompts, the tools, the plan and the budget are untouched. The live B has the same configuration hash as the frozen B for the same commit.

**Parity results.**

| Check | Where | Result |
|---|---|---|
| Configuration hash, prompt hash, tools, budget | `test/live-b.test.ts` | identical |
| Every `search_issuer_rules` query in the 30 committed B bundles (`eval/runs`, `eval/holdout`): 2,230 recorded calls, 620 distinct queries with limit 8 and "others" mode added, over the 12 synthetic policies | `test/live-b.test.ts`; the "D1" side is the seed SQL applied to a migrated database, opened as the Worker opens it, with `node:sqlite` as the engine | 3,046 hits, 0 differences in hits, order or scores |
| B's first model request (system prompt, tools, first message with the plan-step clauses), all 40 world deals | same | 1.37 MB, byte-identical |
| Recorded b-v4 runs replayed through the moved code (`scripts/replay-first-requests.ts`): visible-test `d5400a`, `184a84`, `80a548` and dev `809bad` | this checkout | configuration hash, plan and all pre-model tool calls (335, 335, 335, 109): 0 differences |
| Same query set, plus first requests, on **wrangler's local D1** (workerd's SQLite, as deployed) | `npm run b:parity` | **not run yet.** Local D1 cannot start inside the Claude Code sandbox (`listen EPERM 127.0.0.1`). The operator runs it from their own shell |
| The 31 real agreements (2,156 sections) in both indexes, with their question queries | `CLARITY_REALISM_DIR=<realism folder> npm run b:parity` | **not run yet.** The agreements are outside the repo and were not available in the build session. The operator runs it where the realism folder exists |

**To finish the parity check,** run `npm run b:parity` (and the `CLARITY_REALISM_DIR` form) from your own shell before turning live runs on. It writes `.wrangler/b-d1-parity.json` and exits 1 on any difference. If it fails, set `LIVE_B_ENABLED = "false"` and redeploy: B stays replay-only and A serves live runs.

The holdout replay of B (`scripts/replay-first-requests.ts` on a holdout bundle) needs the holdout world, which is not in this repo, so it was not run.
