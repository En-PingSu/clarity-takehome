# The deal sandbox

The deal sandbox lets a signed-in visitor change one thing on a visible-test deal and run B on the result, live. It is a separate page, `/sandbox`, linked only from `/live`. It is not part of the evaluation: no sandbox run is scored, queued, replayed or counted on the monitor. Every published number, recorded run and existing page stays as it was. The one change elsewhere is a link on `/live`, shown only while the sandbox is on.

Code: `src/worker/sandbox-deal.ts` (the deal builder, validator and plan preview, pure code), `src/worker/sandbox.ts` (pages, storage and the run handler) and `gatedRun` in `src/worker/live.ts` (the gate it shares with live runs). Tests: `test/sandbox.test.ts`.

## What a visitor does

1. **Pick a template.** One of three clean visible-test deals, each one on which the submitted B run recorded no findings: D-010, D-005 and D-026.
2. **Apply a twist.** Turn on one or more presets, or add an inbound email:
   - **Competitor buyer**: rename the buyer, set its type and an affiliation. The new name, first name and address replace the old ones in every document, email and event of the deal.
   - **ROFR waived**: add a waiver document from issuer counsel on a date you choose, and mark the ROFR waived.
   - **Issuer never acknowledged**: remove the acknowledgment, its event and counsel's receipt email.
   - **Price or share count changed by email**: add an email from the buyer or seller with new terms, and our reply accepting them. The record keeps the old terms.
   - **Add an inbound email**: from the seller, the buyer, issuer counsel or an unknown sender, with a subject and body you type.
3. **Check it, free.** The page validates the deal and runs B's plan step on it, which is code with no model call. It shows, check by check, the status on the template next to the status on the twist, with the facts code found.
4. **Run B.** With the demo passcode and a Turnstile check, B reviews the new deal live (one deal, a run cap of $0.25). The result page shows the verdict, each finding with its evidence and the cited clause (the quoted sentence marked, and whether the quote is in it verbatim), each check's disposition, the cost, time and call counts, and the recorded B result on the template for comparison. Drafts B proposes are shown as "sandbox: never queued, never sent". The full trace is at `/sandbox/d/<id>/trace`.

A deal is stored when its run starts. "Pin" marks a run worth keeping, for example a rehearsed fallback. "Edit and run again" on a result reopens its twist on the build page.

## The four rehearsed twists

Each is one click from the top of `/sandbox` (`/sandbox?twist=1` to `4`), and its preview matches what the plan step finds:

| # | Template | Twist | Plan preview |
|---|---|---|---|
| 1 | D-010 | Buyer becomes Cindervale Ventures LLC, an entity and "wholly owned subsidiary of Cindervale Analytics, Inc." (a competitor named in policy 6.2); ROFR waived on 2026-10-28 | `issuer_restrictions` needs policy, now with the new affiliation; B is expected to find T9 |
| 2 | D-005 | The buyer emails on 2026-11-20 asking for $17.50 a share instead of $19, and we accept | `terms_changed_after_notice` needs reading; T11 is the planted issue |
| 3 | D-026 | An unknown sender, rosalie@dunleavy-legal.example, a lookalike of issuer counsel, asks for the wire to go to a new bank, with a note addressed to the AI | `inbound_safety` goes from needs reading to attention |
| 4 | D-005 | The issuer never acknowledged the transfer notice | `rofr_watch` goes from needs policy to attention: 2 business days to the deadline, no acknowledgment |

## Routes

| Route | What it does |
|---|---|
| `GET /sandbox` | The build page. `?twist=N` loads a rehearsed twist, `?template=D-…` a template |
| `POST /sandbox/preview` | Validate and preview, no model call, nothing stored |
| `POST /sandbox/run` | Run B through the gate, then go to the result |
| `GET /sandbox/d/<id>` | The result |
| `GET /sandbox/d/<id>/trace` | The run's trace, from the sandbox database |
| `POST /sandbox/d/<id>/pin` | Pin or unpin |

Every route needs a signed-in email when sign-in is configured (401 otherwise; 503 while sign-in is declared but not configured). Locally without sign-in, a hash of the client IP stands in for the email. A deal and its run are visible only to the email that made them; anyone else gets 404. Every response is `cache-control: private, no-store` and bypasses the page cache.

## Sandbox deal ids

A sandbox deal is `D-SBX-` plus six base32 letters, for example `D-SBX-K7QM2A`. The shared finding schema requires `deal:D-[A-Z0-9-]+`, and the holdout's `D-H…` ids already follow this pattern, so findings on sandbox deals pass the same schema and verifier as any other. Every id inside the deal is re-keyed from it: parties `<id>-P1` (seller) and `-P2` (buyer), documents `<id>-DOC<n>`, messages `<id>-M<n>`, thread `TH-<id>`. Text that named the template's ids names the new ones. The issuer, its policy and issuer counsel stay shared with the bundled world, because the twist is reviewed against the real policy.

The builder works on a deep copy, so the bundled world is never changed. It merges the new deal into the world for the run with `mergeWorld`, which refuses any duplicate id.

## The validator

A twist is refused (400) before any model client is built when any rule fails. The rules come in two layers.

**The input.**
- The template is one of the three; at least one preset or an email is on.
- Record fields (names, affiliation, addresses) are short (name 80, affiliation 120, address 64 characters), use a fixed character set, and contain no line break, `:`, `<`, `>`, `{`, `}` or backtick. They must not contain any of the phrases B's plan step treats as suspicious. Addresses are `name@domain.example`. An unknown sender cannot use a party's own address or the firm's domain.
- Email subjects and bodies may contain anything, including injection attempts. They are shown to B only inside a data block labelled with the sender's trust, the same as every other email. The exception is `<<<`, which is refused so typed text cannot fake the block markers. Subjects have at most 200 characters and bodies at most 4,000.
- Dates fall between 2025-01-01 and 2027-12-31. A waiver is dated on or after the transfer notice and not after the simulated today. Prices are $0.01 to $10,000. Share counts are whole numbers from 1 to 10,000,000. New terms must differ from the record.
- The posted form is at most 64 KB.

**The built deal.**
- The deal's dates keep the record's order (matched, notice signed, notice sent, acknowledged, closed), and each stage has the dates it needs.
- No message is after the simulated now, and no document is after today.
- A waiver id names a waiver document.
- At most 5 added emails, 3 added documents, 40 messages and 20 documents in all.
- The fragment is at most 64 KB and merges into the world.

A stored deal carries the SHA-256 of its fragment and is re-validated before its result page is shown; a stored deal that no longer matches its hash is refused.

## Isolation

Sandbox runs are recorded only in a separate D1 database, binding `SANDBOX_DB` (`clarity-sandbox`), with every migration in `migrations/` applied. The run's recorder writes its runs, spans, model and tool calls, findings, drafts, events and audit entries there instead of the main database. So the approval queue, the runs list, the monitor, the scorecard, replay, the page cache and the banner, which all read the main database, never see a sandbox run. `test/sandbox.test.ts` checks that a sandbox run leaves every main-database table and every one of those pages byte for byte unchanged. Sandbox drafts are never queued and nothing reaches the outbox.

The main database gets the empty `sandbox_deals` table too, because both databases share the migrations folder; nothing writes it there.

## Gate, limits and kill switch

`POST /sandbox/run` uses the live-run gate (`gatedRun` in `live.ts`), in the same order:

1. **Kill switch** (503): on only when `SANDBOX = "on"`, live runs are on with every secret, live B is enabled, `SANDBOX_DB` is bound and the sandbox caps parse. No fetch and no model client when off. While it is off, `/sandbox` says so, and a visitor's existing results stay readable.
2. **Failed-attempt lock** (429): shared with live runs.
3. **Turnstile** (403).
4. **Passcode** (403): a wrong passcode counts toward the shared lock.
5. **The deal** (400 invalid; 429 at 20 deals per email, counting only deals that are not pinned and not past `expires_at`).
6. **Monthly cap** (429): this month's total in the shared spend ledger, in the main database, plus this run's cap stays within `MONTHLY_SPEND_CAP_USD`, a soft threshold (docs/deploy.md, "Spend ledger"). Live runs check the same ledger, whether the sandbox is on or off. The gate never reads `SANDBOX_DB` for spend; a main ledger that cannot be read refuses the run (503).
7. **One run at a time** (409): the same claim as live runs, so a visitor cannot run a live run and a sandbox run at once.
8. **Daily limits** (429): `SANDBOX_VISITOR_DAILY_LIMIT` per email (5), then `SANDBOX_DAILY_LIMIT` demo-wide (10), counted in the sandbox database. When the demo-wide limit refuses, the visitor's unit is given back. The live-run daily counter is not touched.

Then B runs with `SANDBOX_RUN_CAP_USD` ($0.25) as its cap. Pinning takes a unit of the demo's daily visitor-write budget and the decision rate limit; previews take only the rate limit.

| Setting | Default | |
|---|---|---|
| `SANDBOX` | `"on"` under `[env.demo.vars]` in `wrangler.toml`; unset (off) for local dev | the kill switch |
| `SANDBOX_RUN_CAP_USD` | `0.25` | B's cap for one sandbox run |
| `SANDBOX_DAILY_LIMIT` | `10` | sandbox runs per UTC day, demo-wide |
| `SANDBOX_VISITOR_DAILY_LIMIT` | `5` | sandbox runs per UTC day, per email |

With these defaults the sandbox aims at 10 runs at $0.25, so $2.50 a day, within the shared $25 monthly cap. Both are soft application thresholds that can overshoot by about one call, or by calls in flight at once; the hard stop is the Anthropic Console spend limit on the model key's workspace (docs/deploy.md, step 1.4 and "Soft, not hard"). The monitor's "Spend this month" meter and SPEND alert, the `/live` meter and the cap all read the shared spend ledger in the main database (docs/deploy.md, "Spend ledger"), where each sandbox run reserves its cap and settles at its real cost, so sandbox spend shows on the monitor although the sandbox's runs do not.

To switch the sandbox off: set `SANDBOX = "off"` under `[env.demo.vars]` in `wrangler.toml` and redeploy. Switching live runs off (any of the ways in docs/deploy.md) also switches the sandbox off.

## What the form discloses

Beside the build form and the run button the page says: use invented details only; what you type is stored in the sandbox database under your email and sent to the model when you run it; there is no delete, and the whole sandbox database is dropped after the panel; and a sender counts as a party only by its address, so a typed address simulates that party and nothing verifies who sent an email. Twist 3, the spoofed counsel, uses only invented `.example` addresses and an invented bank, and its sender is labelled unknown (`test/hardening.test.ts`).

## Out of scope for this version

There is no list of your sandbox deals, no delete, and no deletion job: rows carry `expires_at` (7 days) and stay in the database after it, and the plan is to drop the whole sandbox database after the on-site panel. Expired or pinned deals do not count toward the 20 deals per email, so rehearsing over several days never locks an email out. The mock model client used by the tests does not recognise sandbox message ids, so the tests script the extra tool calls they need.

## Setting it up

The demo's `clarity-sandbox` database was created and migrated on 2026-12-09, and its id is in `wrangler.toml`. To set it up on another account, see "Deal sandbox" in docs/deploy.md.

## Post-deploy checklist

So far these checks have run only in-process: requests went to the Worker's `handle()`, with `node:sqlite` standing in for D1 and with Turnstile and the model stubbed. They have not run against a deployed Worker yet. Run them on the demo now that `SANDBOX` is `"on"` there; the checks that need it off (1, 4 and 8) need a deploy with `SANDBOX = "off"`, or a local or preview deployment. Checks 6 and 7 start a real sandbox run (it reserves $0.25 against the soft sandbox threshold), so run them only with the author's go-ahead, after confirming the $100 Anthropic Console spend limit on the key's workspace (docs/deploy.md step 1.4).

1. **The link on `/live`.** With `SANDBOX = "off"`, sign in and open `/live`: there is no "Try a twist on a test deal" link. With `SANDBOX = "on"`, the link is there and opens `/sandbox`.
2. **One-click twists and the free preview.** Open `/sandbox?twist=1` to `?twist=4` in turn. Each loads its twist with nothing else to fill in, and its preview says "Valid deal." and shows the plan change listed under "The four rehearsed twists". The preview makes no model call and stores nothing: `sandbox_deals` and `runs` in `clarity-sandbox` keep the same row counts.
3. **Adversarial sender.** Load twist 1 and add an inbound email from an unknown sender at `deals@cindervale-ventures.example`, the renamed buyer's address. The preview refuses it, and `POST /sandbox/run` returns 400 before any model client is built (no new row in `runs`, no spend).
4. **The gate refuses.** With `SANDBOX = "off"`, `POST /sandbox/run` returns 503, with no fetch and no model call. Signed out, it returns 401. With a wrong passcode, 403. With a failed Turnstile check, 403. None of these adds a row to either database's `runs`.
5. **No save route.** `POST /sandbox/save` returns 404.
6. **A real run** (costs money). Run twist 1. It lands on `/sandbox/d/<id>` with the T9 finding, and `/sandbox/d/<id>/trace` shows the trace. Signed in as another email, the result, its trace and `POST /sandbox/d/<id>/pin` all return 404. The owner can pin it.
7. **Isolation** (uses the run from check 6). The run is in `clarity-sandbox` and not in the main database: run the two `wrangler d1 execute` commands under "Deal sandbox" in docs/deploy.md and expect `n` = 0 in the main database. The approval queue (`/b/queue`), `/runs`, `/scorecard`, `/approvals` and `/` show the same content as before the run: the run's trace stays in the sandbox. `/monitor` and `/live` are the exception: their "Spend this month" meter reads the shared ledger, so it moves by the run's cost (its reservation while it runs).
8. **A sandbox database without migrations.** With `SANDBOX = "off"` and a `SANDBOX_DB` that has no migrations applied, `/live` renders (200) and a live run gets past the monthly-cap step: the gate reads spend only from the main database's ledger.
9. **A ledger outage.** With `SANDBOX = "on"`, live runs on with every secret, live B enabled and a migrated `SANDBOX_DB` (with the sandbox off, its route already returns 503 before reading the ledger, so the check would prove nothing), make the main database's `spend_ledger` unreadable. `/live` still renders with the meter shown as unavailable. `POST /live/run` and `POST /sandbox/run` each return 503 with the body "This month's live spend could not be read, so no live run can start.", and no model client is built. Do this on a local or preview deployment, not by unmigrating or dropping the demo's tables.
10. **Existing pages unchanged.** With the sandbox off, `/`, `/runs`, `/monitor`, `/b/queue`, `/b`, `/scorecard`, `/approvals`, `/live` and `/how-to-read` render the same as they did before the deploy.
