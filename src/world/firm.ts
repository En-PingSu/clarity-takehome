/**
 * The operating firm in the synthetic world. Clarity is the take-home's client,
 * so the world is set inside it; every other company and every person is fictional.
 * Staff names and the email domain are fictional too (`.example` is reserved, RFC 2606).
 */
import type { Staff } from "./types.js";

export const FIRM = {
  short_name: "Clarity",
  legal_name: "Clarity Capital Limited",
  domain: "clarity.example",
} as const;

export const STAFF: Staff[] = [
  { staff_id: "S-01", name: "Avery Lindqvist", title: "Analyst, Transaction Services", email: "avery.lindqvist@clarity.example", team: "transaction_services" },
  { staff_id: "S-02", name: "Morgan Tessaro", title: "Associate, Transaction Services", email: "morgan.tessaro@clarity.example", team: "transaction_services" },
  { staff_id: "S-03", name: "Riley Castelmar", title: "Analyst, Transaction Services", email: "riley.castelmar@clarity.example", team: "transaction_services" },
  { staff_id: "S-04", name: "Casey Wexmoor", title: "Associate, Sales & Trading", email: "casey.wexmoor@clarity.example", team: "sales_trading" },
  { staff_id: "S-05", name: "Jamie Fairbrook", title: "Vice President, Sales & Trading", email: "jamie.fairbrook@clarity.example", team: "sales_trading" },
  { staff_id: "S-06", name: "Taylor Quillon", title: "Associate, Sales & Trading", email: "taylor.quillon@clarity.example", team: "sales_trading" },
  { staff_id: "S-07", name: "Drew Ashcombe", title: "Director, Sales & Trading", email: "drew.ashcombe@clarity.example", team: "sales_trading" },
  { staff_id: "S-08", name: "Pat Ellingmore", title: "Chief Compliance Officer (registered principal)", email: "pat.ellingmore@clarity.example", team: "compliance" },
];

export function staff(id: string): Staff {
  const s = STAFF.find((x) => x.staff_id === id);
  if (!s) throw new Error(`unknown staff ${id}`);
  return s;
}
