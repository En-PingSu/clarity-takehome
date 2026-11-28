/**
 * Fetch a small slice of the Enron email corpus (CMU, May 2015 release) for use as
 * thread noise only. It streams the tarball, keeps the first --max messages (at most
 * --per-user from each mailbox) and stops reading, so the 423 MB archive is never
 * stored. Output: $CLARITY_REALISM_DIR/downloads/enron/maildir/<user>/<folder>/<n>.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/realism/fetch-enron.ts --max 2400 --per-user 300
 *
 * These are real people's emails. They stay outside the repo and are never quoted
 * in docs, tests or commits; only their count and the derived noise statistics are.
 */
import { createGunzip } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import { parseArgs } from "../lib/common.js";
import { sub } from "./lib.js";

export const ENRON_URL = "https://www.cs.cmu.edu/~enron/enron_mail_20150507.tar.gz";

const { flags } = parseArgs();
const max = Number(flags.max ?? 2400);
const perUser = Number(flags["per-user"] ?? 300);
const out = sub("downloads", "enron");

const res = await fetch(ENRON_URL, { headers: { "user-agent": "clarity-takehome-research" } });
if (!res.ok || !res.body) throw new Error(`enron fetch failed: HTTP ${res.status}`);
const gz = Readable.fromWeb(res.body as never).pipe(createGunzip());

let buf = Buffer.alloc(0);
let kept = 0;
const perUserCount = new Map<string, number>();
let longName: string | null = null;
let done = false;

const octal = (b: Buffer) => parseInt(b.toString("latin1").replace(/\0.*$/s, "").trim() || "0", 8);

/** Minimal ustar reader: regular files only; GNU long names supported. */
function* entries(): Generator<{ name: string; type: string; data: Buffer }> {
  while (buf.length >= 512) {
    const h = buf.subarray(0, 512);
    if (h.every((x: number) => x === 0)) { buf = buf.subarray(512); continue; }
    const size = octal(h.subarray(124, 136));
    const padded = Math.ceil(size / 512) * 512;
    if (buf.length < 512 + padded) return;
    const type = String.fromCharCode(h[156] || 48);
    const prefix = h.subarray(345, 500).toString("latin1").replace(/\0.*$/s, "");
    const base = h.subarray(0, 100).toString("latin1").replace(/\0.*$/s, "");
    const data = buf.subarray(512, 512 + size);
    buf = buf.subarray(512 + padded);
    yield { name: prefix ? `${prefix}/${base}` : base, type, data: Buffer.from(data) };
  }
}

for await (const chunk of gz) {
  buf = Buffer.concat([buf, chunk as Buffer]);
  for (const e of entries()) {
    if (e.type === "L") { longName = e.data.toString("latin1").replace(/\0.*$/s, ""); continue; }
    const name = longName ?? e.name;
    longName = null;
    if (e.type !== "0") continue;
    const parts = normalize(name).split("/").filter(Boolean);
    // maildir/<user>/<folder...>/<n>.  Refuse anything that is not plainly inside maildir.
    if (parts[0] !== "maildir" || parts.length < 4 || parts.includes("..")) continue;
    const user = parts[1];
    const n = perUserCount.get(user) ?? 0;
    if (n >= perUser) continue;
    perUserCount.set(user, n + 1);
    const dest = join(out, ...parts);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, e.data);
    if (++kept >= max) { done = true; break; }
  }
  if (done) break;
}
gz.destroy();
writeFileSync(join(out, "SOURCE.txt"), `Enron email corpus, CMU release of 2015-05-07 (${ENRON_URL}).\nFirst ${kept} regular files in archive order, at most ${perUser} per mailbox, from ${perUserCount.size} mailboxes.\nFetched ${new Date().toISOString()}. Noise only: never quote or commit.\n`);
console.log(`enron: kept ${kept} messages from ${perUserCount.size} mailboxes -> ${out}`);
process.exit(0);
