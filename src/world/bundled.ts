/**
 * The world as bundled into the Worker (static JSON imports, no D1 reads needed).
 * Only data/world is imported here; the answer keys are never bundled.
 */
import manifest from "../../data/world/manifest.json";
import issuers from "../../data/world/issuers.json";
import policies from "../../data/world/policies.json";
import parties from "../../data/world/parties.json";
import staff from "../../data/world/staff.json";
import deals from "../../data/world/deals.json";
import checklist from "../../data/world/checklist.json";
import documents from "../../data/world/documents.json";
import messages from "../../data/world/messages.json";
import events from "../../data/world/events.json";
import rules from "../../data/world/rules.json";
import { PLAYBOOK } from "./playbook.js";
import type { WorldData } from "./types.js";
import { World } from "./world.js";

let cached: World | null = null;

export function bundledWorld(): World {
  if (!cached) {
    cached = new World({
      manifest, issuers, policies, parties, staff, deals, checklist, documents, messages, events, rules, playbook: PLAYBOOK,
    } as unknown as WorldData);
  }
  return cached;
}
