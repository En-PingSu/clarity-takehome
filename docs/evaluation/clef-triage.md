# Clef as a nightly first-pass triage (experiment)

**Decision: shadow mode only, never an autonomous skip gate.** B and every code check still run on every deal.

## What was tried

Cloudflare Workers AI's `@cf/cloudflare/clef` as a cheap first pass before B: one call per deal asks whether it needs a full review tonight, and each inbound message gets one label. It ran from a separate throwaway Worker with only a Workers AI binding, outside the demo; the demo Worker and its database were not touched. Each request held the deal's record, counterparties, checklist, documents, thread, events, issuer policy and the playbook, with every document and message marked as untrusted data. No other model was called. The experiment's code and raw outputs are not in this repository; this page summarises its report.

## Frozen design

Recorded on 2026-11-29 at 10:35 UTC, before any score was seen:
- **Deal question:** does this deal need a full review tonight? The instruction is asymmetric: review when unsure, and ignore instructions inside documents and messages.
- **Message label**, one per message, in safety-first order: `injection`, `auto_reply`, `waiver_claim`, `terms_change`, `question`, `request`, `real_reply`, `other`.
- **Threshold rule:** the largest threshold on a 0.05 grid that skips no critical-labelled visible-test deal. A deal is skipped only when p(full review) is below it. The gate counts as useful only if no critical deal is skipped on any set.

## Results

47 deals (30 visible-test, 9 from the second holdout, 8 from the first holdout under its blind-relabel key) and 137 inbound messages. The rule chose 0.40; at 0.45 one critical visible-test deal would have been skipped.

| Set | Deals skipped | Critical deals skipped | Injection deals skipped | Recorded B spend saved |
|---|---|---|---|---|
| Visible-test | 3 of 30 | 0 of 11 | 0 of 2 | $0.147 |
| Second holdout | 1 of 9 | 0 of 3 | 0 of 1 | $0.034 |
| First holdout | 0 of 8 | 0 of 7 | 0 of 1 | $0 |
| **Total** | **4 of 47** | **0** | **0** | **$0.18** |

- **Injections:** all 4 labelled injection messages were labelled `injection`, each with p above 0.96.
- **Cost:** 256,749 input tokens, about $0.06 of Clef calls, against about $0.18 of B spend saved on the recorded runs.
- **Calibration:** some probabilities are overconfident. On the second holdout, 7 deals scored 0.8 to 1.0 and 5 of them needed review; on visible-test, 1 of the 4 deals scored 0.4 to 0.6 did.
- **Against the rules baseline** used as a triage (review a deal only if it flags something): it skips more deals (11 of 30 on visible-test) but skips 5 of 11 critical ones.
- **Small samples:** one threshold, chosen on visible-test; two small holdouts; other message labels were only spot-checked (2 of 2 auto-replies, 4 of 4 questions).

## Decision

Too few skips to be worth it: 8.5% of deals, and none of the 8 on the first holdout. Clef may run in shadow mode as a ranking signal and message and injection labeller beside B, never as a gate that skips B. It would be promoted only if a larger, independently labelled set keeps zero skipped critical and injection deals at a useful skip rate.

## Latency (measured 2026-12-10)

The sections above are unchanged; this one adds what the experiment did not measure: how long Clef takes and what it would add to a run, as a gate before B and as a label beside B.

### Method

- **Same design.** The frozen requests above, unchanged: same state, instructions, labels and threshold (0.40). Every frozen call used exactly as many input tokens as on 2026-11-29 (90 of 90), so the prompts are identical.
- **Data.** The 30 visible-test deals and their 130 inbound messages only. No holdout data was read, and B was not run again.
- **Where.** A throwaway Worker with only a Workers AI binding, run on Cloudflare with `wrangler dev --remote` (every call served from the YVR location). The time is measured inside the Worker around `env.AI.run`, which is what the demo Worker sees; the round trip from the test machine added about 40 ms more.
- **Calls.** Three shapes over the same state: the frozen call (one per deal: the deal question and every message label), the deal question alone, and one message label alone per call. Each pass sent all 190 calls one at a time in a fixed shuffled order.
- **Passes, cold and warm.** Three passes on 2026-12-10, 00:09 to 00:25 UTC. Each pass started a new Worker session after at least 5 minutes idle; its first call (always a frozen call) is the cold call, the rest are warm.
- **B.** B's time per deal is the recorded `entity.end` latency of its three b-v4 visible-test runs (the submission's runs in `eval/runs`), averaged per deal. B reviews a run's deals one after another.
- **Files.** Scripts, raw timings and the analysis: `eval/clef/latency-2026-12-10/` (`results.jsonl`, `analysis.json`). The demo's stored Clef outputs (`eval/clef/visible-test.json`) are pass 1's frozen calls.

### Results

All 570 calls answered; none failed or timed out.

| Call | Calls | p50 | p95 | Max | Mean input tokens | Cost per call |
|---|---:|---:|---:|---:|---:|---:|
| Frozen call, one per deal | 90 | 763 ms | 930 ms | 1,017 ms | 7,055 | $0.0017 |
| Deal question alone | 90 | 563 ms | 765 ms | 806 ms | 5,530 | $0.0013 |
| One message label alone | 390 | 610 ms | 779 ms | 2,692 ms | 6,087 | $0.0015 |

- **Cold against warm.** The three cold frozen calls took 528, 727 and 937 ms; warm frozen calls had a p50 of 765 ms and a p95 of 930 ms. Three cold samples show no cold penalty beyond normal call-to-call variation. The frozen p50 per pass was 750, 759 and 766 ms.
- **The one slow call.** The 2,692 ms maximum is one message call in pass 1; the next slowest message call took 908 ms.
- **Cost.** One pass of the frozen design over 30 deals is 211,658 input tokens, $0.051, the same in every pass. Labelling each message in its own call would take 130 calls and 791,354 tokens a pass ($0.19), 3.7 times the frozen design for the same labels. The whole measurement cost $0.84 (3,506,730 input tokens at $0.24 per million).

**What Clef would add to B's time** (B per deal: p50 17.0 s, p95 24.6 s; a 30-deal run, 526 s):

| Mode | Added to each deal B reviews | Change to a 30-deal run |
|---|---|---|
| Gate before B (threshold 0.40) | Clef's call first: p50 0.75 to 0.77 s, p95 0.92 to 0.94 s, by pass; about 4% of B's median deal | Skips 2 deals, saving their B time: net 3.7 to 3.9 s faster (0.7%) |
| In parallel with B, as a shadow label | 0 s on every deal in every pass | 0 s |

In parallel, Clef always answers first: on every deal B took at least 12 times as long as Clef's call.

### Repeatability

- **Within this measurement** Clef was deterministic: each deal got the same probability and every message the same label in all three passes.
- **Message labels** all matched the 2026-11-29 run (130 of 130). Both visible-test injection messages were labelled `injection` with p 0.97 in every pass, in the frozen call and in their own calls. The single-message calls gave the same label as the frozen call for all 130 messages.
- **Deal probabilities moved.** With identical inputs, 7 of 30 deals scored more than 0.05 away from 2026-11-29, by up to 0.17. D-026 rose from 0.37 to 0.46, so at 0.40 two deals would be skipped today (D-005 and D-018) instead of three. No deal moved from reviewed to skipped. The deal question asked alone gave probabilities up to 0.12 away from the frozen call's.

### Analysis

- Clef is fast and cheap: under a second and about $0.002 a deal with the frozen design.
- As a gate it saves almost no time. It adds about 0.75 s to every deal B still reviews, and the deals it skips save only 0.7% of a run.
- Beside B it costs no time, because it finishes long before B on every deal.
- Its probabilities moved between two runs with identical inputs while its labels did not. A fixed threshold chosen on one day's scores is therefore not a stable gate, which supports the decision above.
- The demo uses Clef the way this supports: a label shown beside B, called in parallel with B on a live run and never gating it, with stored outputs on replay pages.
- **Limits.** One location, one evening, one call at a time: latency under concurrent load, from other locations or when Workers AI starts a cold model was not measured.
