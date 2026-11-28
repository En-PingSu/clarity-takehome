/** Recompute the audit hash chain in local D1; exit 1 and name the first broken link if it fails. */
import { verifyAudit } from "../src/obs/audit.js";
import { withLocalD1 } from "./lib/d1.js";

const r = await withLocalD1(verifyAudit);
if (r.ok) console.log(`audit chain ok: ${r.count} rows, head seq ${r.head_seq} hash ${r.head_hash}`);
else {
  console.error(`audit chain BROKEN at seq ${r.first_bad!.seq}: ${r.first_bad!.reason} (last good seq ${r.head_seq})`);
  process.exit(1);
}
