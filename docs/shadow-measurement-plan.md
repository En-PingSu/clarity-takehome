# Shadow measurement plan: accuracy and time saved on real deals

This plan turns the business case's open claim, analyst time saved (`docs/business-case.md`, section 4), into a measurement. It replaces the illustrative estimate there (about 65 to 80 minutes by hand against 10 to 15 minutes reviewing, for five synthetic deals, with nobody timed) with numbers from the team's own work. Nothing here has been run yet.

**In one sentence:** the agent runs read-only beside the team on live files and nobody acts on its output; a reviewer who does not know which side raised a flag settles what was real, and analyst time is measured on matched practice reviews with and without the agent.

## The questions

1. **Accuracy.** On real open deals, how many of the agent's flags are real, and how many real issues does it catch, compared with the analysts on the same deals?
2. **Time.** How many minutes of active work does an analyst need to reach a correct next action with the agent's output, compared with without it?

## Live deals stay independent for the whole shadow period

- The agent reads a permissioned sample of live deal files. It sends nothing and writes to no system of record. Its output is kept away from the analysts for the whole shadow period, so their live decisions are unchanged and can serve as a comparison.
- **Sample.** Every open deal of two or three volunteer analysts, for three to four weeks.
- **Complexity tag**, set before the agent runs: *complex* if any of a closing package, funding, a two-period ROFR (right of first refusal) or an issuer restriction in play; otherwise *simple*. If both could apply, the deal is complex.
- **Dated snapshots.** Each day the agent runs, the deal record, documents, thread and policy it read are saved as a dated snapshot. Every later comparison uses the snapshot, not the live deal, which keeps changing.

## Accuracy: one reference, two methods

- **The reference.** A reviewer who is told neither who raised an item settles the union of the agent's flags and the analysts' findings on each snapshot: real issue or not. The reviewer also audits a random sample of deals where both were silent, to estimate issues both missed.
- **Reported for each method against the same reference:**
  - flags that were real, divided by all flags raised (precision);
  - real issues caught, divided by all real issues found by anyone, including the silent-deal audit (recall);
  - false flags per clean deal.
- The share of agent flags an analyst would have acted on is reported separately, and never used as precision.
- Every deal the agent did not finish reviewing is counted and shown as not reviewed, never as clear.

## Time: matched practice reviews

- Live work is not timed. Instead each analyst does separate **practice reviews** on saved snapshots: some by hand (record, thread, documents and policy, as today), some assisted (the agent's verdict, findings, quotes and draft first, then whatever else they need).
- **Matching.** Snapshots are paired by complexity and stage. Within a pair, one analyst gets the assisted version and another the by-hand version, swapped for the next pair. The order of assisted and by-hand reviews is balanced across the day. No analyst reviews the same deal twice.
- **What is timed:** active minutes from opening the snapshot to a written next action, including any time spent dismissing false flags, counted once. Waiting time is not work: the approval log's decision time starts when a draft is created, so it measures waiting, not work (`docs/evaluation/review-loop.md`).
- No practice review sends anything. Real follow-ups the analysts send in their live work are counted separately, as context.
- **Reported:** median and slowest-tenth (p90) minutes per deal in each condition, by complexity, with the number of reviews behind each figure.

## Decided before week 1, in writing

- **The time margin** that counts as a saving on complex deals, for example the assisted median at least a set number of minutes below the by-hand median.
- **The minimum number of real critical issues** (for example ROFR deadline problems) before recall on critical issues is reported as a rate. Below it, the shadow period is extended or the result is reported as inconclusive, as counts only.
- **The pause owner:** one named person who can pause the study.

## Stop rules

- Stop at once if any deal the agent did not review is shown as clear, or if anything is sent.
- The pause owner pauses and reviews if, once the minimum critical-case count is met, recall on critical issues is below the analysts' recall against the same reference, or if dismissing false flags takes more time than the assisted condition saves.

## What would justify the assisted stage

Assisted use (`docs/business-case.md`, section 7) starts only if, on complex deals, the assisted median beats the by-hand median by at least the agreed margin; recall on critical issues, over at least the minimum count, is no worse than the analysts' own against the same reference; and no stop rule fired. If the critical count was not reached, the answer is "not yet", not "yes".

## Limits

Two or three volunteer analysts are not the team, and volunteers may favour the tool. Practice reviews on snapshots are not live work. A few weeks will hold few critical ROFR cases, so the rarest issue types will rest on counts, not rates.
