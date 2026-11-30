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
