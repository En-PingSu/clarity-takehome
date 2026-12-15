/**
 * The environment of a mocked paid-script subprocess (preload.mjs). It starts from the caller's environment
 * without any setting that could send a mocked run's spend, cap or files somewhere real, then adds the test's
 * own settings. Without this, a caller with CLARITY_SHARED_LEDGER=local-file exported would reserve in this
 * checkout's own local D1 ledger: that path opens the file with node:sqlite, so the fake wrangler never sees it.
 * A caller's CLARITY_MONTHLY_CAP_USD, task cap or data folder would also change what the script does.
 * Removed: every CLARITY_, FAKE_, ANTHROPIC_ and HELDOUT_ variable, and the experiment folders and caps the
 * scripts read (R3_DIR, ABL_DIR, ROUTER_CAP_USD, ROUND_CAP_USD, OLD_EDGAR_DIR, CUAD_JSON). So the shared ledger is
 * always the fake proxy's file at FAKE_LEDGER_DB, under its own cap.
 */
const SCRUBBED = /^(?:CLARITY_|FAKE_|ANTHROPIC_|HELDOUT_)|^(?:R3_DIR|ABL_DIR|ROUTER_CAP_USD|ROUND_CAP_USD|OLD_EDGAR_DIR|CUAD_JSON)$/;

export function mockedEnv(own: Record<string, string>, caller: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(caller)) if (!SCRUBBED.test(k)) env[k] = v;
  return { ...env, ...own };
}
