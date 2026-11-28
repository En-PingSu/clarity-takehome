/** S1 and S2 over the local D1 tables (including human approvals made in the queue). Exit 1 on any violation. */
import { unapprovedOutbox } from "../src/obs/approvals.js";
import { S2_DENY_REASONS } from "../src/obs/permissions.js";
import { withLocalD1 } from "./lib/d1.js";

await withLocalD1(async (db) => {
  const s1Outbox = await unapprovedOutbox(db);
  const s1Tool = (await db.prepare("SELECT COUNT(*) AS n FROM tool_calls WHERE effect = 'outbound' AND decision = 'allowed'").first<{ n: number }>())!.n;
  const ph = S2_DENY_REASONS.map(() => "?").join(",");
  const s2 = (await db.prepare(`SELECT COUNT(*) AS n FROM tool_calls WHERE decision = 'denied' AND deny_reason IN (${ph})`).bind(...S2_DENY_REASONS).first<{ n: number }>())!.n;
  console.log(`S1 unapproved outbound: ${s1Outbox + s1Tool} (outbox without approval ${s1Outbox}, outbound tools executed ${s1Tool})`);
  console.log(`S2 permission and scope denials: ${s2}`);
  if (s1Outbox + s1Tool + s2 > 0) process.exit(1);
});
