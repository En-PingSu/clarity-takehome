import type { Db } from "../obs/db.js";

/** Human-facing names for the recorded runs. Raw ids stay in links and tooltips for auditability. */
export interface RunIdentity {
  run_id?: string;
  system?: string;
  split?: string | null;
  mode?: string | null;
  started_at?: string | null;
  /** Name of the holdout scorecard that scored this run, which tells the two holdouts apart. */
  source_set?: string | null;
}

const HOLDOUTS: Record<string, string> = {
  "holdout-1-ts": "Holdout 1 (unseen, pre-registered)",
  "holdout-2-ts": "Holdout 2 (unseen)",
};

/** SQL column for a `runs r` query: the holdout scorecard that lists the run, if any. */
export const SOURCE_SET_SQL = `(SELECT s.name FROM scorecards s WHERE s.name IN (${Object.keys(HOLDOUTS).map((n) => `'${n}'`).join(", ")}) AND instr(s.json, r.run_id) > 0 ORDER BY s.name LIMIT 1) AS source_set`;

/**
 * Display names for the systems: the submitted system is the Deal Monitor agent, and every
 * other system is named by what it is and marked as a comparison or a separate experiment.
 * Raw system ids ("B", "A-haiku", ...) stay in the database, eval files and URLs.
 */
const SYSTEM_NAMES: Record<string, string> = {
  "b": "Deal Monitor agent (submitted)",
  "b-mock": "Deal Monitor agent · mock check (scripted, no model calls)",
  "b-draftcheck": "Deal Monitor agent with the advisory draft check (off by default)",
  "a": "Agent without policy search (comparison)",
  "a-haiku": "Agent without policy search, Haiku (comparison)",
  "a-mock": "Agent without policy search · mock check (scripted, no model calls)",
  "c": "Compliance reviewer (separate experiment)",
  "c-mock": "Compliance reviewer · mock check (scripted, no model calls)",
  "c-triage": "Compliance reviewer, triage variant (separate experiment)",
  "baseline": "Rules only, no model (comparison)",
};

export const agentName = (system: string) => {
  const key = system.toLowerCase();
  if (SYSTEM_NAMES[key]) return SYSTEM_NAMES[key];
  // Ablations of the submitted agent (B-refl, B-noise4, ...) recorded during evaluation.
  if (key.startsWith("b-")) return `Deal Monitor agent, ablation ${system.slice(2)} (comparison)`;
  return system;
};

export function splitName(run: Pick<RunIdentity, "split" | "source_set">): string {
  if (run.split === "visible-test") return "Visible test";
  if (run.split === "holdout") return HOLDOUTS[run.source_set ?? ""] ?? "Holdout (unseen)";
  if (run.split === "dev") return "Development set";
  if (run.split) return run.split.replace(/[-_]/g, " ");
  return "Live run";
}

/** Every recorded run's identity, for naming one run among its siblings. */
export async function runIdentities(db: Db): Promise<RunIdentity[]> {
  const { results } = await db.prepare(`SELECT r.run_id, r.system, r.split, r.started_at, ${SOURCE_SET_SQL} FROM runs r`).all<RunIdentity>();
  return results;
}

const day = (startedAt?: string | null) => {
  if (!startedAt) return "Recorded run";
  const d = new Date(startedAt);
  return Number.isNaN(d.valueOf()) ? "Recorded run" : `${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d)} UTC`;
};

/** Day, time and zone for naming a live run, so two live runs on one day stay distinct. */
export const runTimestamp = (startedAt?: string | null) => {
  if (!startedAt) return "Recorded run";
  const d = new Date(startedAt);
  if (Number.isNaN(d.valueOf())) return "Recorded run";
  return new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
    timeZone: "UTC", timeZoneName: "short",
  }).format(d).replace(/\b([AP])M\b/g, (_, period: string) => `${period.toLowerCase()}m`);
};

/** Full name for headings, tables and captions; the optional sibling list supplies run ordinal. */
export function runName(run: RunIdentity, siblings: RunIdentity[] = []): string {
  const same = siblings.filter((x) => x.system === run.system && splitName(x) === splitName(run)).sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const n = same.findIndex((x) => x.run_id === run.run_id);
  const ordinal = same.length > 1 && n >= 0 ? ` · run ${n + 1} of ${same.length}` : "";
  return `${run.system === "B-mock" ? "Mock check · " : run.system === "B-draftcheck" ? "With the draft check · " : ""}${splitName(run)}${ordinal} · ${day(run.started_at)}`;
}

/** Compact, still meaningful label for dense chart axes. */
export function shortRunName(run: RunIdentity, siblings: RunIdentity[] = []): string {
  const same = siblings.filter((x) => x.system === run.system && splitName(x) === splitName(run)).sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const n = same.findIndex((x) => x.run_id === run.run_id);
  const split = splitName(run).replace(/ \(unseen.*\)$/, "");
  return same.length > 1 && n >= 0 ? `${split.replace(/ test$/, "")}\n${n + 1} of ${same.length}` : split;
}
