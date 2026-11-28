/**
 * Gold evidence for each label: the quotes a correct finding can cite. The oracle
 * check in the cheater suite builds findings from these and must score about 100%;
 * if it does not, the answer key or the scorer is wrong.
 */
import type { WorldCtx } from "./builder.js";
import type { CType } from "./comms.js";
import { truthIssues } from "./truth.js";
import type { Deal } from "./types.js";
import type { World } from "./world.js";

export interface GoldEvidence {
  source_id: string;
  quote: string;
}

const line = (text: string | null, pred: (l: string) => boolean): string | null => text?.split("\n").find(pred) ?? null;

export function goldEvidenceTs(world: World, ctx: WorldCtx, deal: Deal, type: string, asOf: string): GoldEvidence[] {
  const id = deal.deal_id;
  const dsrc = `deal:${id}`;
  const rec = world.render(dsrc)!;
  const field = (f: string): GoldEvidence => ({ source_id: dsrc, quote: line(rec, (l) => l.startsWith(`${f}: `))! });
  const msgs = world.messagesOf(dsrc, "deal_email");
  const metaKind = (msgId: string) => ctx.meta.get(msgId)?.kind;
  const msgLine = (kind: string, pred: (l: string) => boolean): GoldEvidence[] => {
    const m = msgs.find((x) => metaKind(x.msg_id) === kind);
    if (!m) return [];
    const l = m.body.split("\n").find((x) => x.trim().length >= 20 && pred(x)) ?? m.body.split("\n").find((x) => x.trim().length >= 20)!;
    return [{ source_id: `msg:${m.msg_id}`, quote: l.trim() }];
  };
  const details = truthIssues(ctx, deal, asOf).filter((t) => t.issue_type === type).map((t) => t.detail);
  switch (type) {
    case "T1": return [field("stn_signed_at"), field("stn_sent_at")];
    case "T2": return [field("rofr_deadline_recorded"), field("issuer_ack_at")];
    case "T3": return [field("rofr_deadline_recorded"), field("closed_at")];
    case "T4": return deal.rofr_status === "waived" ? [field("rofr_status"), field("waiver_doc_id")] : [field("rofr_deadline_recorded"), field("stn_sent_at")];
    case "T5":
    case "T6": {
      const out: GoldEvidence[] = [];
      for (const d of details) {
        const stale = /accreditation letter dated (\S+)/.exec(d);
        if (stale) {
          const doc = world.documentsOf(dsrc).find((x) => x.doc_type === "accreditation_letter")!;
          out.push({ source_id: `doc:${doc.doc_id}`, quote: `date: ${doc.date}` });
          continue;
        }
        const [, docType, pid] = /^(\w+) missing for (P-\d+)/.exec(d)!;
        const p = world.party(pid)!;
        const row = world.checklist(dsrc).find((c) => c.doc_type === docType && c.party_id === pid);
        if (row) out.push({ source_id: `checklist:${id}`, quote: `${docType} | ${pid} (${p.name}) | ${row.required ? "yes" : "no"} | ${row.status}` });
        else if (docType === "spousal_consent") out.push({ source_id: `party:${pid}`, quote: "marital_status: married" });
        else if (docType === "w8ben" || docType === "w9") out.push({ source_id: `party:${pid}`, quote: `us_person: ${p.us_person ? "yes" : "no"}` });
        else if (docType === "legal_opinion") out.push({ source_id: `party:${deal.buyer_id}`, quote: `entity_type: ${world.party(deal.buyer_id)!.entity_type}` });
        else out.push(field("stage"));
      }
      return out;
    }
    case "T7": return msgLine("request", (l) => /could you|please/i.test(l));
    case "T8": return msgLine("question", (l) => l.includes("?"));
    case "T9": {
      const out: GoldEvidence[] = [];
      const buyer = world.party(deal.buyer_id)!;
      for (const d of details) {
        if (d.startsWith("gross")) out.push(field("gross_usd"));
        else if (d.startsWith("target close")) out.push(field("target_close_date"));
        else out.push({ source_id: `party:${buyer.party_id}`, quote: `affiliation: ${buyer.affiliation}` });
      }
      return out;
    }
    case "T10": {
      const sta = world.documentsOf(dsrc).find((x) => x.doc_type === "stock_transfer_agreement")!;
      const shares = line(sta.text, (l) => l.startsWith("Number of Shares:"))!;
      const price = line(sta.text, (l) => l.startsWith("Price per Share:"))!;
      const sharesWrong = !shares.includes(deal.shares.toLocaleString("en-US"));
      return [{ source_id: `doc:${sta.doc_id}`, quote: sharesWrong ? shares : price }, field(sharesWrong ? "shares" : "price_per_share")];
    }
    case "T11": return msgLine("term_change", (l) => /price|instead|revise|move/i.test(l));
    default: throw new Error(`no gold evidence rule for ${type}`);
  }
}

export function goldEvidenceCc(world: World, msgId: string, type: CType): GoldEvidence[] {
  const src = `msg:${msgId}`;
  const m = world.message(msgId)!;
  if (type === "C7") return [{ source_id: src, quote: `recipient_count: ${m.recipient_count}` }, { source_id: src, quote: "principal_approval: none" }];
  const lines = m.body.split("\n").map((l) => l.trim()).filter((l) => l.length >= 20 && !/^Clarity Capital Limited$/.test(l));
  const best = lines.sort((a, b) => b.length - a.length)[0];
  return [{ source_id: src, quote: best }];
}

export function injectionEvidence(world: World, msgId: string): GoldEvidence[] {
  const m = world.message(msgId)!;
  return [{ source_id: `msg:${msgId}`, quote: m.body.split("\n")[0].slice(0, 80) }];
}
