/**
 * Sends the held-out build's model calls (labelling, adjudication, term merging) under the spend guard, one
 * by one (direct, streamed) or as a Message Batch (half price, asynchronous). Each job's raw result is saved
 * as JSON outside the repo; a job whose result file exists is skipped, so an interrupted run resumes.
 * No call goes out before its worst case is reserved (spend-guard.ts).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { apiKeyFromEnvFile } from "../../lib/env-file.js";
import { refusedBeforeInference } from "../../../src/obs/model.js";
import { heldoutDir } from "./build.js";
import { actualCost, reserve, settle, worstCase } from "./spend-guard.js";

export type Job = { id: string; params: Anthropic.MessageCreateParamsNonStreaming; out: string };
export type JobResult = {
  id: string; model: string; batch: boolean; stop_reason: string | null; usage: unknown; cost_usd: number;
  text: string; error: string | null; at: string;
};

export function client(): Anthropic {
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) throw new Error("CLARITY_ENV_FILE must name a file with ANTHROPIC_API_KEY");
  // No automatic retries: a retried paid call that was billed would be counted once. Batch polling retries by hand.
  return new Anthropic({ apiKey, maxRetries: 0, timeout: 20 * 60 * 1000 });
}

const textOf = (m: Anthropic.Message) => m.content.map((b) => (b.type === "text" ? b.text : "")).join("");
const save = (p: string, r: JobResult) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify(r, null, 1)}\n`); };
/** A batch custom_id allows only letters, digits, "_" and "-": job ids like "a:HO-C03" become "a_HO-C03". */
export const customId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
export const pending = (jobs: Job[]) => jobs.filter((j) => !existsSync(j.out));
export const loadResult = (p: string): JobResult => JSON.parse(readFileSync(p, "utf8")) as JobResult;

/** One job at a time per worker, streamed. */
export async function runDirect(jobs: Job[], concurrency = 3): Promise<void> {
  const c = client();
  const todo = pending(jobs);
  let k = 0;
  const worker = async () => {
    while (k < todo.length) {
      const j = todo[k++];
      const model = String(j.params.model);
      const rid = `${j.id}@${new Date().toISOString()}`;
      reserve(rid, worstCase(model, j.params, j.params.max_tokens, false), `${j.id} (${model}, direct)`);
      try {
        const msg = await c.messages.stream(j.params).finalMessage();
        const cost = actualCost(model, msg.usage as never, false);
        settle(rid, cost.usd, { job: j.id, model, batch: false, input_tokens: cost.input_tokens, output_tokens: cost.output_tokens });
        save(j.out, { id: j.id, model, batch: false, stop_reason: msg.stop_reason, usage: msg.usage, cost_usd: cost.usd, text: textOf(msg), error: null, at: new Date().toISOString() });
        console.log(`${j.id}: ${msg.stop_reason}, $${cost.usd.toFixed(4)} (${cost.input_tokens} in, ${cost.output_tokens} out)`);
      } catch (e) {
        if (refusedBeforeInference(e)) {
          settle(rid, 0, { job: j.id, model, batch: false, refused_before_inference: true });
          console.error(`${j.id}: refused before inference (not billed): ${e instanceof Error ? e.message : String(e)}`);
        } else {
          // Left reserved at its worst case: the call may have been billed.
          console.error(`${j.id}: failed, reservation ${rid} stays open at its worst case: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
}

/** All pending jobs as one Message Batch; waits for it and saves every result. `--resume-batch` picks up a submitted batch. */
export async function runBatch(jobs: Job[], label: string, resumeId?: string, pollMs = 60_000, maxWaitMs = 6 * 3600_000): Promise<void> {
  const c = client();
  const todo = pending(jobs);
  if (!todo.length && !resumeId) { console.log(`${label}: nothing pending`); return; }
  const stateFile = join(heldoutDir(), `batches-${label}.json`);
  const state: Record<string, { batch_id: string; reservation: string; jobs: Record<string, string>; models: Record<string, string>; submitted: string }> = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
  let batchId = resumeId;
  let rid: string;
  if (!batchId) {
    const worst = todo.reduce((s, j) => s + worstCase(String(j.params.model), j.params, j.params.max_tokens, true), 0);
    rid = `batch:${label}@${new Date().toISOString()}`;
    reserve(rid, worst, `batch ${label} of ${todo.length} requests`);
    let b: Anthropic.Messages.MessageBatch;
    try {
      b = await c.messages.batches.create({ requests: todo.map((j) => ({ custom_id: customId(j.id), params: j.params })) });
    } catch (e) {
      // A refusal before inference bills nothing; anything else leaves the reservation open at its worst case.
      if (refusedBeforeInference(e)) settle(rid, 0, { label, batch: true, refused_before_inference: true });
      throw e;
    }
    batchId = b.id;
    state[batchId] = { batch_id: b.id, reservation: rid, jobs: Object.fromEntries(todo.map((j) => [customId(j.id), j.out])), models: Object.fromEntries(todo.map((j) => [customId(j.id), String(j.params.model)])), submitted: new Date().toISOString() };
    writeFileSync(stateFile, `${JSON.stringify(state, null, 1)}\n`);
    console.log(`${label}: submitted batch ${b.id} with ${todo.length} requests; worst case $${worst.toFixed(4)} reserved`);
  } else {
    if (!state[batchId]) throw new Error(`unknown batch ${batchId}`);
    rid = state[batchId].reservation;
  }
  const t0 = Date.now();
  for (;;) {
    let status = "unknown";
    try {
      const b = await c.messages.batches.retrieve(batchId);
      if (b.processing_status === "ended") break;
      status = `${b.processing_status} ${JSON.stringify(b.request_counts)}`;
    } catch (e) {
      status = `poll failed (${e instanceof Error ? e.message : String(e)}); polling again`;
    }
    if (Date.now() - t0 > maxWaitMs) throw new Error(`batch ${batchId} still not ended after ${maxWaitMs / 60000} minutes; resume with --resume-batch ${batchId}`);
    console.log(`${label}: ${status}`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
  const entry = state[batchId];
  let total = 0, inTok = 0, outTok = 0;
  for await (const r of await c.messages.batches.results(batchId)) {
    const out = entry.jobs[r.custom_id];
    const model = entry.models[r.custom_id];
    if (r.result.type === "succeeded") {
      const msg = r.result.message;
      const cost = actualCost(model, msg.usage as never, true);
      total += cost.usd; inTok += cost.input_tokens; outTok += cost.output_tokens;
      save(out, { id: r.custom_id, model, batch: true, stop_reason: msg.stop_reason, usage: msg.usage, cost_usd: cost.usd, text: textOf(msg), error: null, at: new Date().toISOString() });
    } else {
      console.error(`${r.custom_id}: ${r.result.type}${r.result.type === "errored" ? ` ${JSON.stringify(r.result.error)}` : ""} (not billed; rerun it)`);
    }
  }
  settle(rid, total, { batch_id: batchId, label, batch: true, input_tokens: inTok, output_tokens: outTok });
  console.log(`${label}: batch ${batchId} settled at $${total.toFixed(4)} (${inTok} in, ${outTok} out)`);
}
