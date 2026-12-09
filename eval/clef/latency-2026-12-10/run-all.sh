#!/bin/sh
# Clef latency measurement: visible-test only, frozen 2026-11-29 prompts, 3 passes, Workers AI spend capped at $1.80.
# Needs a working `npx wrangler` login on the account in wrangler.toml and permission to bind 127.0.0.1:8792.
# Takes about 25 minutes (two 5-minute idle gaps between passes). Writes results.jsonl, analysis.json and run.log here.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=${1:?usage: run-all.sh REPO_ROOT [EXPERIMENT_RESULTS.json]}
experiment=${2:-}
cd "$here"
node prepare.mjs "$repo" requests.json
node run-latency.mjs --passes 3 --gap-seconds 300 --port 8792 --cap-usd 1.8 --out results.jsonl 2>&1 | tee run.log
node analyze.mjs "$repo" results.jsonl analysis.json $experiment > analysis-summary.json
echo "finished: $here/analysis.json"
