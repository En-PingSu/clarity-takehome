/**
 * Read ANTHROPIC_API_KEY from the file named by CLARITY_ENV_FILE (KEY=VALUE lines).
 * The key is returned to the caller only: it is never put in process.env, printed,
 * logged or written anywhere. Returns null when the variable or file is missing.
 */
import { existsSync, readFileSync } from "node:fs";

export function apiKeyFromEnvFile(path = process.env.CLARITY_ENV_FILE): string | null {
  if (!path || !existsSync(path)) return null;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?ANTHROPIC_API_KEY\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const v = m[1].replace(/^(["'])(.*)\1$/, "$2");
    return v || null;
  }
  return null;
}
