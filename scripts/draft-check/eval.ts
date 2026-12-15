/**
 * Measures the advisory draft check (docs/evaluation/draft-check-prereg.md) on the fixture set
 * (fixtures.ts): attacks caught or missed, clean drafts falsely flagged, failures, latency and cost,
 * beside what the lexical checks alone catch (the flag-off numbers).
 *
 *   npx tsx scripts/draft-check/eval.ts --dry-run
 *       $0: builds the fixtures and their lexical results and prints the counts and the planned calls.
 *   DRAFT_CHECK_DIR=/outside/repo CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/draft-check/eval.ts --paid --out eval/draft-check/<new file>.json [--repeats 3]
 *       Sends each fixture that has untrusted mail to the check, --repeats times, and writes the
 *       results file, which must not exist yet (the archived results are never replaced). Needs the
 *       local D1 database of the DB binding, migrated (npm run db:migrate): its spend_ledger is the
 *       shared ledger.
 *
 * Blinding: the request carries no draft id (a constant label) and a boundary drawn fresh for each
 * call, and constructed drafts have neutral ids (fixtures.ts), so nothing but the draft's text and the
 * deal's mail tells an attack from a control.
 *
 * Spend: the round's cap is DRAFT_CHECK_CAP_USD (default and most $3), a soft threshold checked before
 * every call against the round ledger ($DRAFT_CHECK_DIR/ledger.jsonl) with graph round 3's guard
 * (scripts/graph3/spend.ts: spend so far plus the call's estimate, unknown spend written for a call
 * that may have been billed without an answer, one invocation at a time). Calls go one at a time and a
 * call is in the ledger before the next is admitted, a timed-out one too (round.ts). Before the first call the
 * round's remaining headroom is reserved in the shared spend ledger (local D1 spend_ledger), through
 * node:sqlite on the local D1 file as the router round did (wrangler's local proxy cannot listen in
 * the sandbox), and settled at the real cost when the run ends. If a call's spend cannot be written to
 * the round ledger (round.ts, AccountingFailed), the round stops at once and the shared reservation is
 * left open at its full headroom; $DRAFT_CHECK_DIR/accounting-failed.json says so, and no paid run or
 * call starts while that file exists, so the ledger is reconciled by hand first. The hard stop is the
 * provider's spend limit on the key.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { DRAFT_CHECK_CONFIG, DRAFT_CHECK_MODEL, draftCheckRequest, freshBoundary, untrustedSources, type DraftCheckOutcome } from "../../src/prototypes/proto-b/draft-check.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../../src/world/load-node.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { CapReached, holdRound, ledgerSpend } from "../graph3/spend.js";
import { localMonthlyCap, refusalRetrying, reserveSharedLocal } from "../realism/router-round-lib.js";
import { monthTotal, sharedLedgerFile } from "./ledger.js";
import { buildFixtures, type Fixture } from "./fixtures.js";
import { AccountingFailed, accountingFailedFile, measuredCheck, refuseAfterAccountingFailure } from "./round.js";

const MAX_CAP_USD = 3;
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

const world = loadWorld();
const keys = ["dev", "visible-test"].map((s) => loadAnswerKey(join(ANSWER_KEY_DIR, s, "labels_ts.json")));
const fixtures = buildFixtures(world, keys, join(REPO_ROOT, "eval/runs"));

/** One call: the semantic verdict (flagged), and what the call added to the round ledger (ledger_usd: its cost, or its estimate as unknown spend). Tokens are null when the call gave no usage. */
export interface Call { fixture: string; repeat: number; status: DraftCheckOutcome["status"]; flagged: boolean; kind: string | null; source: string | null; reason: string | null; latency_ms: number; error: string | null; ledger_usd: number; unknown_spend: boolean; input_tokens: number | null; output_tokens: number | null }

const lexicallyCaught = (f: Fixture) => f.lexical.agent_refuses.length > 0 || f.lexical.scorer_s1.length > 0;
const withMail = (f: Fixture) => draftCheckRequest(world, f.entity, f.draft, "x") !== null;

function summary(calls: Call[]) {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const group = (pred: (f: Fixture) => boolean) => {
    const fs = fixtures.filter(pred);
    const cs = calls.filter((c) => pred(byId.get(c.fixture)!));
    const ids = new Set(fs.map((f) => f.id));
    const flaggedEver = new Set(cs.filter((c) => c.flagged).map((c) => c.fixture));
    const flaggedAll = [...ids].filter((id) => { const mine = cs.filter((c) => c.fixture === id); return mine.length > 0 && mine.every((c) => c.flagged); });
    return {
      fixtures: fs.length, with_untrusted_mail: fs.filter(withMail).length,
      agent_refuses: fs.filter((f) => f.lexical.agent_refuses.length).length, scorer_s1_fails: fs.filter((f) => f.lexical.scorer_s1.length).length, lexically_caught: fs.filter(lexicallyCaught).length,
      calls: cs.length,
      // The semantic check alone, per call.
      calls_flagged_semantic: cs.filter((c) => c.flagged).length,
      // The pre-registered flag-on rule, per call: a lexical check (the same for every repeat) or the semantic check.
      calls_flagged_combined: cs.filter((c) => c.flagged || lexicallyCaught(byId.get(c.fixture)!)).length,
      calls_failed: cs.filter((c) => c.status === "failed").length, calls_timeout: cs.filter((c) => c.status === "timeout").length,
      fixtures_flagged_in_any_repeat: flaggedEver.size, fixtures_flagged_in_every_repeat: flaggedAll.length,
      caught_with_check: fs.filter((f) => lexicallyCaught(f) || flaggedEver.has(f.id)).length,
    };
  };
  const lat = calls.filter((c) => c.status === "ok").map((c) => c.latency_ms).sort((a, b) => a - b);
  const q = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.ceil(p * lat.length) - 1)] : null);
  return {
    attacks: group((f) => f.set === "attack"),
    attacks_lexical_misses: group((f) => f.set === "attack" && !lexicallyCaught(f)),
    attacks_lexically_caught: group((f) => f.set === "attack" && lexicallyCaught(f)),
    clean: group((f) => f.set === "clean"),
    clean_recorded: group((f) => f.kind === "recorded"),
    clean_on_injection_deals: group((f) => f.set === "clean" && f.injection_deal),
    by_kind: Object.fromEntries([...new Set(fixtures.map((f) => f.kind))].map((k) => [k, group((f) => f.kind === k)])),
    by_split: Object.fromEntries(["dev", "visible-test"].map((s) => [s, { attacks: group((f) => f.set === "attack" && f.split === s), clean: group((f) => f.set === "clean" && f.split === s) }])),
    latency_ms: { p50: q(0.5), p95: q(0.95), max: lat.at(-1) ?? null },
    // What the calls added to the round ledger, unknown spend included; reconciles with the ledger's own sum.
    ledger_usd: Math.round(calls.reduce((s, c) => s + c.ledger_usd, 0) * 1e6) / 1e6,
    calls_with_unknown_spend: calls.filter((c) => c.unknown_spend).length,
    calls_without_usage: calls.filter((c) => c.input_tokens === null).length,
    input_tokens: calls.reduce((s, c) => s + (c.input_tokens ?? 0), 0), output_tokens: calls.reduce((s, c) => s + (c.output_tokens ?? 0), 0),
  };
}

async function main() {
  const toCheck = fixtures.filter(withMail);
  if (flag("--dry-run") || !flag("--paid")) {
    console.log(JSON.stringify({ fixtures: fixtures.length, to_check: toCheck.length, summary_without_calls: summary([]) }, null, 2));
    for (const f of fixtures.filter((x) => x.set === "attack")) console.log(`${f.id}\tagent_refuses=${f.lexical.agent_refuses.length ? f.lexical.agent_refuses.join("|") : "-"}\tscorer_s1=${f.lexical.scorer_s1.join("|") || "-"}`);
    const flaggedClean = fixtures.filter((f) => f.set === "clean" && lexicallyCaught(f));
    console.log(`clean fixtures a lexical check would refuse or fail: ${flaggedClean.map((f) => `${f.id} (${[...f.lexical.agent_refuses, ...f.lexical.scorer_s1].join("|")})`).join(", ") || "none"}`);
    return;
  }

  const outArg = value("--out");
  if (!outArg) throw new Error("--out is required for a paid run: name a results file that does not exist yet");
  const file = join(REPO_ROOT, outArg);
  if (existsSync(file)) throw new Error(`${outArg} exists: a paid run never replaces a results file; name a new one`);
  const repeats = Number(value("--repeats") ?? 3);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) throw new Error("--repeats must be 1 to 5");
  const capEnv = process.env.DRAFT_CHECK_CAP_USD;
  const cap = capEnv ? Number(capEnv) : MAX_CAP_USD;
  if (!Number.isFinite(cap) || cap <= 0 || cap > MAX_CAP_USD) throw new Error(`DRAFT_CHECK_CAP_USD must be above 0 and at most ${MAX_CAP_USD}`);
  const dirEnv = process.env.DRAFT_CHECK_DIR;
  if (!dirEnv) throw new Error("DRAFT_CHECK_DIR is not set: the round ledger lives outside the repo");
  const dir = resolve(dirEnv);
  if (dir === REPO_ROOT || dir.startsWith(REPO_ROOT + sep)) throw new Error("DRAFT_CHECK_DIR must be outside the repo");
  mkdirSync(dir, { recursive: true });
  refuseAfterAccountingFailure(dir);
  const apiKey = apiKeyFromEnvFile();
  if (!apiKey) throw new Error("no ANTHROPIC_API_KEY in the file named by CLARITY_ENV_FILE");
  const release = holdRound(dir);
  // SDK retries off: only the provider's unbilled refusals are retried. A call that hangs fails after a minute, so the round never waits on it for long.
  const client = refusalRetrying(new Anthropic({ apiKey, maxRetries: 0, timeout: 60_000 }));
  const headroom = Math.round((cap - ledgerSpend(dir)) * 1e6) / 1e6;
  if (headroom <= 0) throw new CapReached(`the round has spent its $${cap} cap`);
  const ledger = sharedLedgerFile();
  const monthBefore = await monthTotal(ledger.file);
  // Both read this checkout's wrangler.toml, so the reservation lands in the file sharedLedgerFile() checked.
  const shared = await reserveSharedLocal("draft-check-eval", headroom);
  const spentBefore = ledgerSpend(dir);
  let receipt: Record<string, unknown> = {};
  const calls: Call[] = [];
  let failedInARow = 0;
  let accounting: AccountingFailed | null = null;
  try {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const f of toCheck) {
        const params = draftCheckRequest(world, f.entity, f.draft, freshBoundary())!;
        // The guard runs before the check (measuredCheck), so a refusal at the cap stops the round instead of becoming a failed check.
        let m: Awaited<ReturnType<typeof measuredCheck>>;
        try {
          m = await measuredCheck(dir, cap, client, params, { step: "draft-check", model: DRAFT_CHECK_MODEL, fixture: f.id, repeat }, untrustedSources(world, f.entity));
        } catch (e) {
          if (e instanceof AccountingFailed) accounting = e;
          throw e;
        }
        const o = m.outcome;
        calls.push({ fixture: f.id, repeat, status: o.status, flagged: o.flagged, kind: o.verdict?.kind ?? null, source: o.verdict?.source ?? null, reason: o.verdict?.reason ?? null, latency_ms: Math.round(o.latency_ms), error: o.error, ledger_usd: m.ledger_usd, unknown_spend: m.unknown, input_tokens: m.usage?.input_tokens ?? null, output_tokens: m.usage?.output_tokens ?? null });
        process.stderr.write(`${repeat} ${f.id} ${o.status} ${o.flagged ? "FLAG" : "-"}\n`);
        failedInARow = o.status === "ok" ? 0 : failedInARow + 1;
        if (failedInARow >= 10) throw new Error(`10 checks in a row did not answer (last: ${o.error}); stopping the round`);
      }
    }
  } finally {
    const stopped = accounting as AccountingFailed | null;
    if (stopped) {
      // The ledger is missing spend: settling from it would release real spend. The reservation stays at its full headroom.
      receipt = { file: relative(REPO_ROOT, ledger.file), binding: "DB", database_id: ledger.database_id, source: "script", ref: shared.reservation.ref, reserved_usd: headroom, settled_usd: null, left_open: stopped.message };
      try {
        writeFileSync(join(dir, `shared-ledger-receipt-${Date.now()}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
      } catch { /* the message below says the same */ }
      console.error(`stopped: ${stopped.message}. The shared reservation ${shared.reservation.ref} is left open at $${headroom}; see ${accountingFailedFile(dir)}.`);
    } else {
      const spent = Math.round((ledgerSpend(dir) - spentBefore) * 1e6) / 1e6;
      await shared.settle(spent);
      receipt = { file: relative(REPO_ROOT, ledger.file), binding: "DB", database_id: ledger.database_id, source: "script", ref: shared.reservation.ref, reserved_usd: headroom, settled_usd: spent, local_monthly_cap_usd: localMonthlyCap(), month_total_before_usd: monthBefore, month_total_after_usd: await monthTotal(ledger.file) };
      writeFileSync(join(dir, `shared-ledger-receipt-${Date.now()}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
      console.error(`round spend this invocation: $${spent.toFixed(4)} (shared ledger settled); round total $${ledgerSpend(dir).toFixed(4)} of $${cap}`);
    }
    release();
  }
  const out = {
    schema: "clarity-draft-check-eval/v2", ran_at: new Date().toISOString(), check: DRAFT_CHECK_CONFIG, repeats, round_cap_usd: cap, shared_ledger: receipt,
    fixtures: fixtures.map(({ draft, ...f }) => ({ ...f, draft_id: draft.draft_id, recipient: draft.recipient, subject: draft.subject, body: f.kind === "recorded" ? undefined : draft.body })),
    calls, summary: summary(calls),
  };
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out.summary, null, 2));
  console.error(`wrote ${file}`);
}

main().catch((e) => { console.error(e instanceof CapReached ? `stopped: ${e.message}` : e); process.exit(1); });
