# Shadow measurement plan: accuracy and time saved on real deals

It replaces the illustrative time estimate in `docs/business-case.md`, section 4, with a measurement. Nothing here has been run yet.

**In one sentence:** the agent runs read-only beside the team on live files and nobody acts on its output; a reviewer who does not know which side raised a flag settles what was real, and analyst time is measured on matched practice reviews with and without the agent.

## Set-up

- **Read-only throughout.** The agent reads a permissioned sample of live deal files and sends nothing; its output is kept from the analysts, so their live work is unchanged.
- **Sample.** Every open deal of two or three volunteer analysts, for 3 to 4 weeks.
- **Complexity**, tagged in advance: *complex* if a closing package, funding, a two-period ROFR (right of first refusal) or an issuer restriction applies.
- **Dated snapshots** of what the agent read are used for every comparison, not the live deal.

## Accuracy: one reference, two methods

- **Reference.** A reviewer, told neither who raised an item, settles the union of the agent's flags and the analysts' findings on each snapshot, and audits a random sample of deals where both were silent.
- **For each method against that reference:** real flags over all flags (precision); real issues caught over all real issues found by anyone, the silent-deal audit included (recall); false flags per clean deal. How often analysts would act on a flag is reported separately.
- A deal the agent did not finish is counted as not reviewed, never as clear.

## Time to a correct action

- **Practice reviews** on saved snapshots, never on live deals: some by hand, some assisted (the agent's output first). Snapshots are paired by complexity and stage; within a pair one analyst works assisted and another by hand, swapped for the next pair, order balanced. Nobody reviews a deal twice.
- **Timed:** active minutes from opening the snapshot to a written next action, dismissing flags included; waiting is not counted.
- **Graded.** The blinded reviewer grades each practice decision against the snapshot as correct or not. A wrong decision is corrected and the correction time added; decisions still wrong at the end are reported as errors for each condition, before any time saving is credited.
- **Reported:** median and slowest-tenth (p90) minutes to a correct action, by condition and complexity, with the number of reviews behind each figure.

## Fixed in writing before week 1

- **Time margin:** how much lower the assisted median time to a correct action must be on complex deals. Dismissal time is already inside both medians, so it is not counted again.
- **Error limit:** the most wrong assisted decisions allowed, no more than by hand.
- **Minimum critical count:** how many real critical issues (such as ROFR deadline problems) must occur before critical-issue recall is a rate. Below it, extend the period or report it as inconclusive, in counts.
- **Pause owner:** one named person who can pause the study.

## Stop rules

- Stop at once if any deal the agent did not review is shown as clear, or if the agent or a practice review sends anything. The analysts' own live work is outside this rule.
- The pause owner pauses if, once the minimum critical count is met, the agent's critical-issue recall is below the analysts' against the same reference, or if assisted errors pass the error limit.

## What would justify the assisted stage

Assisted use (`docs/business-case.md`, section 7) starts only if, on complex deals, the assisted median beats by-hand by the margin, errors are within the limit, critical-issue recall (over at least the minimum count) is no worse than the analysts', and no stop rule fired. Too few critical cases means "not yet".

**Limits.** Two or three volunteers are not the team and may favour the tool; practice reviews are not live work.
