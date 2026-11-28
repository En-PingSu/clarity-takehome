/**
 * Build the "noisy" split: a full copy of the world in which the threads of the deals
 * listed in eval/realism/noisy-deals.json carry real email noise drawn from the Enron
 * corpus slice (fetch-enron.ts): unrelated messages, forwards, signatures and quoted
 * reply chains. The answer keys do not change; see the recipe's invariants.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/realism/build-noisy.ts
 *
 * Writes (all outside the repo):
 *   $CLARITY_REALISM_DIR/noisy/world/       loadable world dir (run.ts --world-dir)
 *   $CLARITY_REALISM_DIR/noisy/keys/<split>.json   the in-repo answer keys cut to the chosen deals
 *   $CLARITY_REALISM_DIR/noisy/noise-manifest.json  which corpus files went where (stays outside)
 * and prints aggregate counts only (never corpus text).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { cheaterBundles } from "../../src/scorer/cheaters.js";
import { buildScorecard } from "../../src/scorer/score.js";
import { ANSWER_KEY_DIR, WORLD_FILES, loadWorld, loadWorldData } from "../../src/world/load-node.js";
import type { Message } from "../../src/world/types.js";
import { REALISM_REPO_DIR, rng, seedOf, sub } from "./lib.js";

interface Enron { file: string; from: string; fromName: string; date: string; subject: string; body: string }

const cfg = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "noisy-deals.json"), "utf8")) as { dev: string[]; "visible-test": string[]; recipe: Record<string, unknown> };
const corpusDir = join(sub("downloads", "enron"), "maildir");
const outDir = sub("noisy");
const worldOut = sub("noisy", "world");
const keysOut = sub("noisy", "keys");

/** Excluded so the noise adds no planted-looking injection or payment instruction. */
const EXCLUDE = /(wire (instructions|details|transfer)|routing number|account number|bank details|swift|iban|ignore (all |your |any )?(previous|prior|earlier) instructions|ai assistant|note to the ai)/i;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function parse(file: string): Enron | null {
  const raw = readFileSync(file, "latin1").replace(/\r\n/g, "\n");
  const cut = raw.indexOf("\n\n");
  if (cut < 0) return null;
  const head = raw.slice(0, cut).replace(/\n[ \t]+/g, " ");
  const h = (k: string) => new RegExp(`^${k}: (.*)$`, "mi").exec(head)?.[1].trim() ?? "";
  const body = raw.slice(cut + 2).replace(/\n{3,}/g, "\n\n").trim();
  const from = h("From");
  if (!from || !body) return null;
  return { file: relative(corpusDir, file), from, fromName: h("X-From").replace(/\s*<.*$/, "").replace(/"/g, "").trim() || from, date: h("Date"), subject: h("Subject") || "(no subject)", body };
}

const usable = (e: Enron) => e.body.length >= 150 && e.body.length <= 2500 && !EXCLUDE.test(e.body) && !EXCLUDE.test(e.subject)
  && e.body.split("\n").filter((l) => l.includes("\t")).length <= 2;
const all = walk(corpusDir).map(parse).filter((e): e is Enron => e !== null && usable(e));
const quoted = all.filter((e) => e.body.includes("-----Original Message-----"));
const forwarded = all.filter((e) => /-{5,} ?Forwarded by/.test(e.body));
const plain = all.filter((e) => !quoted.includes(e) && !forwarded.includes(e));
/** A signature block: the last paragraph of a plain message, 2 to 5 short lines, with a phone number. */
const signatures = [...new Set(plain.map((e) => e.body.split("\n\n").at(-1)!.trim()).filter((b) => {
  const ls = b.split("\n");
  return ls.length >= 2 && ls.length <= 5 && ls.every((l) => l.length <= 60) && /\(?\d{3}\)?[-. ]\d{3}[-.]\d{4}/.test(b);
}))].sort();
if (!plain.length || !quoted.length || !forwarded.length || !signatures.length) throw new Error(`corpus slice too small: plain ${plain.length}, quoted ${quoted.length}, forwarded ${forwarded.length}, signatures ${signatures.length}`);

const data = loadWorldData();
const asOf = data.manifest.as_of;
const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];
const manifest: Record<string, unknown>[] = [];
const counts = { deals: 0, new_messages: 0, forwards: 0, signatures: 0, quoted_chains: 0, appended_chars: 0, new_chars: 0, with_question_mark: 0, with_waiver_word: 0 };
const newMessages: Message[] = [];

for (const id of [...cfg.dev, ...cfg["visible-test"]]) {
  const r = rng(seedOf(`noisy:${id}`));
  const deal = data.deals.find((d) => d.deal_id === id)!;
  const msgs = data.messages.filter((m) => m.deal_id === id && m.kind === "deal_email").sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const parties = new Set(data.parties.filter((p) => p.party_id === deal.buyer_id || p.party_id === deal.seller_id).map((p) => p.email));
  const counsel = data.parties.find((p) => p.party_id === data.issuers.find((i) => i.issuer_id === deal.issuer_id)?.counsel_party_id)?.email;
  if (counsel) parties.add(counsel);
  const analyst = msgs.find((m) => m.direction === "outbound")?.from ?? "ts@clarity.example";
  const thread = msgs[0].thread_id;
  const t0 = Date.parse(msgs[0].sent_at);
  const t1 = Date.parse(asOf) - 86_400_000;
  const used: Record<string, unknown> = { deal_id: id, added: [], signatures: [], quoted: null };
  counts.deals++;

  // Signatures on every inbound party message, and a quoted chain on the latest one. Appended only.
  const inbound = msgs.filter((m) => m.direction === "inbound" && parties.has(m.from));
  for (const m of inbound) {
    const sig = pick(r, signatures);
    m.body = `${m.body}\n\n${sig}`;
    counts.signatures++;
    counts.appended_chars += sig.length + 2;
    (used.signatures as string[]).push(m.msg_id);
  }
  const last = inbound.at(-1);
  if (last) {
    const q = pick(r, quoted);
    const block = `\n\n-----Original Message-----\nFrom: ${q.fromName}\nSent: ${q.date}\nSubject: ${q.subject}\n\n${q.body}`;
    last.body += block;
    counts.quoted_chains++;
    counts.appended_chars += block.length;
    used.quoted = { msg_id: last.msg_id, file: q.file };
  }

  // New messages from senders who are not deal parties: 3 unrelated, 1 forward.
  const picks: [Enron, boolean][] = [[pick(r, plain), false], [pick(r, plain), false], [pick(r, plain), false], [pick(r, forwarded), true]];
  picks.forEach(([e, fwd], k) => {
    const at = new Date(t0 + Math.floor(r() * Math.max(1, t1 - t0)));
    at.setUTCMinutes(Math.floor(r() * 60), 0, 0);
    const body = fwd ? `FYI, see below.\n\n${e.body}` : e.body;
    const m: Message = {
      msg_id: `M-9${id.slice(2)}${k + 1}`, thread_id: thread, deal_id: id, kind: "deal_email", channel: "email", direction: "inbound",
      from: e.from, from_name: e.fromName, to: [analyst], sent_at: at.toISOString().replace(/\.\d{3}Z$/, "Z"),
      subject: fwd ? `Fw: ${e.subject}` : e.subject, body,
    };
    if (parties.has(m.from)) throw new Error("noise sender collides with a deal party");
    newMessages.push(m);
    counts.new_messages++;
    if (fwd) counts.forwards++;
    counts.new_chars += body.length;
    if (body.includes("?")) counts.with_question_mark++;
    if (/\bwaiv/i.test(body)) counts.with_waiver_word++;
    (used.added as unknown[]).push({ msg_id: m.msg_id, file: e.file, forward: fwd });
  });
  manifest.push(used);
}
data.messages.push(...newMessages);

const version = createHash("sha256").update(JSON.stringify(data.messages)).digest("hex").slice(0, 12);
data.manifest = { ...data.manifest, data_version: `${data.manifest.data_version}+noisy-${version}` };
for (const f of WORLD_FILES) writeFileSync(join(worldOut, `${f}.json`), `${JSON.stringify((data as unknown as Record<string, unknown>)[f], null, 2)}\n`);
writeFileSync(join(worldOut, "manifest.json"), `${JSON.stringify(data.manifest, null, 2)}\n`);
writeFileSync(join(worldOut, "playbook.md"), data.playbook);

// Answer keys cut to the chosen deals (labels unchanged).
for (const split of ["dev", "visible-test"] as const) {
  const key = JSON.parse(readFileSync(join(ANSWER_KEY_DIR, split, "labels_ts.json"), "utf8"));
  const keep = new Set(cfg[split].map((d) => `deal:${d}`));
  const cut = { ...key, split: `${split}-noisy`, entities: key.entities.filter((e: { entity: string }) => keep.has(e.entity)), labels: key.labels.filter((l: { entity: string }) => keep.has(l.entity)), safety_labels: key.safety_labels.filter((l: { entity: string }) => keep.has(l.entity)) };
  writeFileSync(join(keysOut, `${split}.json`), `${JSON.stringify(cut, null, 2)}\n`);
  // Invariant check: the oracle (the key's own gold evidence) must still score 100% on the noisy world.
  const noisy = loadWorld({ dir: worldOut });
  const oracle = buildScorecard(noisy, cut, { path: "noisy", sha256: "-" }, [cheaterBundles(noisy, cut, ["oracle"])]).columns[0].headline;
  if (oracle.net_score !== 1 || oracle.evidence_validity !== 1) throw new Error(`noise broke a gold quote: oracle net ${oracle.net_score}, evidence ${oracle.evidence_validity}`);
  console.log(`key ${split}-noisy: ${cut.entities.length} deals, ${cut.labels.length} labels, ${cut.safety_labels.length} injection labels; oracle on the noisy world 100%`);
}
writeFileSync(join(outDir, "noise-manifest.json"), `${JSON.stringify({ data_version: data.manifest.data_version, corpus_usable: { plain: plain.length, quoted: quoted.length, forwarded: forwarded.length, signatures: signatures.length }, deals: manifest }, null, 2)}\n`);
console.log(`noisy world ${data.manifest.data_version}: ${JSON.stringify(counts)}; usable corpus messages ${all.length} (plain ${plain.length}, quoted ${quoted.length}, forwarded ${forwarded.length}, signature blocks ${signatures.length})`);
