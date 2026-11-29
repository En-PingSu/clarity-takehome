/** Human-facing names for the recorded runs. Raw ids stay in links and tooltips for auditability. */
export interface RunIdentity {
  run_id?: string;
  system?: string;
  split?: string | null;
  started_at?: string | null;
}

export const agentName = (system: string) => {
  switch (system) {
    case "B": return "B · Deal monitor (submitted)";
    case "B-mock": return "B · Deal monitor (saved-result comparison)";
    case "A": return "A · Comparison (no policy search)";
    case "C": return "C · Compliance reviewer (fallback)";
    case "baseline": return "Rules baseline";
    default: return system;
  }
};

export function splitName(run: Pick<RunIdentity, "split" | "started_at">): string {
  if (run.split === "visible-test") return "Visible test";
  if (run.split === "holdout") return String(run.started_at ?? "") < "2026-11-29T05" ? "Holdout 1 (unseen, pre-registered)" : "Holdout 2 (unseen)";
  if (run.split === "dev") return "Development set";
  if (run.split) return run.split.replace(/[-_]/g, " ");
  return "Live run";
}

const day = (startedAt?: string | null) => {
  if (!startedAt) return "Recorded run";
  const d = new Date(startedAt);
  return Number.isNaN(d.valueOf()) ? "Recorded run" : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d);
};

/** Full name for headings, tables and captions; the optional sibling list supplies run ordinal. */
export function runName(run: RunIdentity, siblings: RunIdentity[] = []): string {
  const same = siblings.filter((x) => x.system === run.system && x.split === run.split).sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const n = same.findIndex((x) => x.run_id === run.run_id);
  const ordinal = same.length > 1 && n >= 0 ? ` · run ${n + 1} of ${same.length}` : "";
  return `${splitName(run)}${ordinal} · ${day(run.started_at)}`;
}

/** Compact, still meaningful label for dense chart axes. */
export function shortRunName(run: RunIdentity, siblings: RunIdentity[] = []): string {
  const same = siblings.filter((x) => x.system === run.system && x.split === run.split).sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const n = same.findIndex((x) => x.run_id === run.run_id);
  const split = splitName(run).replace(" (unseen, pre-registered)", " 1").replace(" (unseen)", " 2");
  return same.length > 1 && n >= 0 ? `${split} ${n + 1}/${same.length}` : split;
}
