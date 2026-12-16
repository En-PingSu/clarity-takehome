# Shadow measurement plan: time saved and accuracy on real deals

One page. It turns the business case's open claim (analyst time saved, `docs/business-case.md`, section 4) into a measurement, and replaces the author's estimate there (about 65 to 80 minutes by hand against about 10 to 15 minutes of review, on five synthetic deals) with numbers from the team's own work. It is a plan: nothing here has been run.

## The question

On real open deals, how many minutes does an analyst spend to reach a correct next action with the Deal Monitor agent's output, against without it, and what does the agent miss or raise wrongly along the way?

## Set-up

- **Read-only.** The agent reads a permissioned sample of live deal files. It sends nothing and writes to no system of record; drafts stay in its own queue. Nobody acts on its output during shadow weeks 1 and 2.
- **Sample.** Every open deal of two or three analysts who volunteer, for three to four weeks. Each deal is tagged by complexity before the agent runs: simple (stage ROFR or STN, no closing package) or complex (closing documents or funding, a two-period ROFR, or an issuer rule in play).
- **Labels.** The analysts' own decisions are the labels: what they acted on, and what they found that the agent did not. A second person adjudicates each disagreement between the agent and the analyst, without knowing which side raised it.

## Time: matched pairs, alternating order

- Each analyst works a matched set of deals in two conditions: **by hand** (record, thread, documents and policy, as today) and **assisted** (the agent's verdict, findings, quotes and draft first, then whatever else they need).
- The order alternates deal by deal, so learning a deal in the first condition does not always favour the second. The same deal is never timed twice by the same analyst within a week.
- **What is timed:** foreground minutes from opening the deal to a recorded next action, not queue age. The approval log's `time_to_decide_ms` starts when the draft is created, so on its own it measures waiting time, not work (`docs/evaluation/review-loop.md`).
- **Also counted:** follow-ups sent, edits to the draft (edit distance, already logged), reopened deals, deadlines missed in either condition, and minutes spent dismissing false flags, which count against the agent.
- **Reported:** median and p90 minutes per deal in each condition, by complexity, with the number of deals behind each figure. No single "minutes saved" headline without its spread.

## Accuracy, on the same deals

- Precision on flags the analysts acted on; recall on issues the analysts found that the agent did not; false flags per clean deal.
- Every deal the agent did not finish reviewing is counted and shown as not reviewed, never as clear.
- The existing monitoring keeps running: the two safety gates, coverage, latency and spend.

## Stop rules, decided before it starts

- Stop at once if any deal the agent did not review is shown as clear, or if anything is sent without a person.
- Pause and review if, in two consecutive weeks, precision on acted-on flags or recall on critical issues falls below the thresholds set with the team before week 1, or analysts spend more time dismissing flags than the assisted condition saves them.

## What would justify the assisted stage

Assisted use (`docs/business-case.md`, section 7) starts only if, on complex deals, the assisted median is clearly below the by-hand median, recall on critical issues is no worse than the analysts' own, and no stop rule fired. The thresholds are set with the team before week 1 and written down, so the result cannot move them.

## Limits

Two or three analysts are not the team; their speed with and without help is their own. Volunteers may favour the tool. A few weeks of deals will hold few critical ROFR cases, so recall on the rarest issue types will rest on small counts and should be reported as counts, not rates.
