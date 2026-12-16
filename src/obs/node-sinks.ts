/**
 * Node-only sink: writes a run bundle to runs/<run_id>/
 *   run.json        run config, status, totals, audit head (when known)
 *   events.jsonl    every event (the structured JSON event log)
 *   findings.jsonl  one finding per line (the scorer's input)
 *   drafts.jsonl    drafts awaiting approval
 *   decisions.jsonl compliance decisions (prototype C), append-only
 * The scorer reads bundles; `npm run db:load` imports them into local D1 for the pages.
 */
import { appendFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { A, type ObsEvent } from "./events.js";
import type { Sink } from "./recorder.js";

export class BundleSink implements Sink {
  private dir: string | null = null;
  private run: Record<string, unknown> = {};
  constructor(readonly root: string) {}

  write(e: ObsEvent): void {
    if (!this.dir) {
      this.dir = join(this.root, e.run_id);
      mkdirSync(this.dir, { recursive: true });
      for (const f of ["events.jsonl", "findings.jsonl", "drafts.jsonl", "decisions.jsonl"]) writeFileSync(join(this.dir, f), "");
    }
    appendFileSync(join(this.dir, "events.jsonl"), `${JSON.stringify(e)}\n`);
    const a = e.attributes;
    if (e.event === "run.start") {
      this.run = {
        schema: "clarity-run/v1", run_id: e.run_id, trace_id: e.trace_id, started_at: e.ts,
        system: a[A.system], prototype: a[A.prototype], mode: a[A.mode], split: a[A.split], trigger: a[A.trigger], as_of: a[A.asOf],
        git_sha: a[A.gitSha], prompt_version: a[A.promptVersion], data_version: a[A.dataVersion], model: a[A.model],
        budget_usd: a[A.budgetUsd], config: JSON.parse(String(a[A.config] ?? "{}")), status: "running",
        config_hash: a["clarity.config_hash"] ?? null, preregistration: a["clarity.preregistration"] ? JSON.parse(String(a["clarity.preregistration"])) : null,
        memory_snapshot_sha256: a["clarity.memory.snapshot_sha256"] ?? null, repeat: a["clarity.repeat"] ?? 1,
      };
      this.writeRun();
    }
    if (e.event === "finding") {
      appendFileSync(join(this.dir, "findings.jsonl"), `${JSON.stringify({
        run_id: e.run_id, finding_id: a[A.findingId], entity: e.entity, issue_type: a[A.issueType], severity: a[A.severity],
        evidence: JSON.parse(String(a[A.evidence])), citation: JSON.parse(String(a[A.citation])), action: a[A.action], disposition: a[A.disposition] ?? "open",
        draft_id: a[A.draftId] ?? null, snooze_until: a["clarity.finding.snooze_until"] ?? null,
        confidence: a[A.confidence] ?? undefined, rationale: a[A.rationale] ?? undefined,
      })}\n`);
    }
    if (e.event === "draft") {
      appendFileSync(join(this.dir, "drafts.jsonl"), `${JSON.stringify({
        draft_id: a[A.draftId], run_id: e.run_id, entity: e.entity, ts: e.ts, recipient: a[A.recipient], subject: a[A.subject],
        body: a[A.body], channel: a[A.channel], draft_hash: a[A.draftHash], source_tool: a[A.sourceTool],
      })}\n`);
    }
    if (e.event === "decision") {
      appendFileSync(join(this.dir, "decisions.jsonl"), `${JSON.stringify({
        decision_id: a[A.decisionId], run_id: e.run_id, entity: e.entity, reviewed_at: e.ts, communication_sent_at: a[A.decisionSentAt] ?? null,
        reviewer_type: a[A.decisionReviewerType], reviewer: a[A.decisionReviewer], action: a[A.decisionAction], issue_types: a[A.decisionIssueTypes],
        rules_cited: JSON.parse(String(a[A.decisionRules] ?? "[]")), rationale: a[A.rationale], model: a[A.model], prompt_version: a[A.promptVersion],
        finding_ids: a[A.decisionFindings], verifier_passed: a[A.decisionVerifier] ?? null,
      })}\n`);
    }
    if (e.event === "run.aborted") this.run.aborted = { reason: a[A.detail], cap: a["clarity.abort.cap"] ?? null };
    if (e.event === "run.end") {
      Object.assign(this.run, {
        ended_at: e.ts, status: a[A.status], error: a[A.error], totals: {
          // cost_unknown_usd: the bounds of calls that may have been billed without an answer; the
          // script caps (scripts/lib/common.ts, loggedSpendUsd) count it as spent.
          cost_usd: a[A.costUsd], cost_unknown_usd: a["clarity.run.cost_unknown_usd"] ?? 0, entities: a["clarity.run.entities"], model_calls: a["clarity.run.model_calls"], tool_calls: a["clarity.run.tool_calls"],
          denied_tool_calls: a["clarity.run.denied_tool_calls"], findings: a["clarity.run.findings"], drafts: a["clarity.run.drafts"],
        },
      });
      this.writeRun();
    }
  }

  private writeRun(): void {
    // Written beside it, then renamed over it: a reader sees the old run.json or the new one, never a partial write.
    if (!this.dir) return;
    const tmp = join(this.dir, "run.json.tmp");
    writeFileSync(tmp, `${JSON.stringify(this.run, null, 2)}\n`);
    renameSync(tmp, join(this.dir, "run.json"));
  }

  get bundleDir(): string | null {
    return this.dir;
  }

  async flush(): Promise<void> {}
}
