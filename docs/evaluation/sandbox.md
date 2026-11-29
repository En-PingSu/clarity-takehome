# Sandbox for the Claude Code workers

## Why

The headline number is the independent holdout. It lives outside the repo, at `<verifier-dir>/holdout/` (`<verifier-dir>` is the `clarity-verify` folder in the supervising agent's data folder, `<supervisor-dir>/data/`), so the Claude builders cannot tune on it. Keeping it out of the repo only helps if a builder session also cannot read it. Prototype A noticed a file that might describe the holdout and chose not to open it. Whether it opened the file should not depend on the model's choice. Earlier the same night, a worker ran `rm -rf "$REPO_ROOT"/private` with the variable unset and deleted user files under `/private`. Write limits on shell commands would have contained that.

`.claude/settings.json` in the repo now sets up both protections, so every worker copy of the project gets them.

## What is enforced

Checked against Claude Code **2.1.332** and the documentation at code.claude.com (`sandboxing`, `settings-reference`, `permissions`, `permission-modes`), read on 2026-11-27.

| Route | Control | Holds in bypass mode |
|---|---|---|
| Read tool, and Edit/Write/NotebookEdit tools | `permissions.deny`: `Read(//…/clarity-verify)`, `Read(//…/clarity-verify/**)`, plus matching `Edit(...)` rules | Yes. Deny rules block in every mode |
| Grep and Glob tools | The `Read(...)` deny rules. The docs say `Grep(path)` and `Glob(path)` rules are accepted but never match, so they are not used. In 2.1.332 Grep and Glob are not separate tools anyway: search goes through Bash | Yes |
| Bash, Monitor and their children (`cat`, `grep -r`, `node`, `python`, `cp`, `ln`, …) | Bash sandbox (macOS Seatbelt): `sandbox.enabled`, `filesystem.denyRead` on `clarity-verify`. The `Read(...)` deny rules are also merged into the sandbox read-deny list | Yes. The OS enforces it on the running process |
| Running a command outside the sandbox (the "unsandboxed retry") | `sandbox.allowUnsandboxedCommands: false`, plus a `Bash(dangerouslyDisableSandbox:true)` deny rule | Yes |
| Sandbox not available | `sandbox.failIfUnavailable: true`: Claude Code refuses to start instead of running commands unsandboxed | Yes |
| Bash writes | Writes are allowed only to the project copy, the sandbox's per-user temp folder (`$TMPDIR`), the `--add-dir` folders the supervisor grants (including `data/<task-id>/`), `<supervisor-dir>/state/`, `~/.npm` and `~/Library/Preferences/.wrangler`. `clarity-verify` and `clarity-secrets` are write-denied | Yes |
| Settings tampering | Seatbelt already write-protects `.claude/settings*.json`, `.mcp.json` and `~/.claude`. `Edit(...)` deny rules also cover the project, local and user settings files, `.mcp.json` and `~/.claude.json`, because bypass mode skips the file tools' own protected-path checks | Yes |
| REA MCP server (a local binary and file analyser that runs outside the sandbox) | `mcp__rea__*` deny rule | Yes |
| Network from Bash | All traffic goes through the sandbox proxy. Pre-allowed hosts: `api.anthropic.com`, `registry.npmjs.org`, `www.sec.gov`, `efts.sec.gov`, `zenodo.org`, `www.cs.cmu.edu` | **No: other hosts are reachable too.** See the gaps below |

Two settings keep the work running inside the sandbox:

- `env.NODE_USE_ENV_PROXY=1` makes Node 24's `fetch` use the sandbox proxy. Without it, the Anthropic SDK cannot connect (`APIConnectionError: Connection error.`).
- `sandbox.network.allowUnixSockets` allows `/tmp/claude-501/tsx-501` (and its `/private` real path). tsx opens an IPC socket there on every run. Without it, every `tsx` script (seed, baseline, scorer, agent runs) fails with `listen EPERM`.
- Exception (author-approved, 2026-11-28): `allowUnixSockets` also allows `~/.no-mistakes/socket`, the no-mistakes daemon, so a sandboxed worker can deliver its branch through the pipeline. Without it, `no-mistakes axi` fails with `connect: operation not permitted`. No other socket is allowed.

Network choices:
- `api.anthropic.com`: model calls.
- `registry.npmjs.org`: `npm ci`/`npm install`. Every `resolved` URL in `package-lock.json` is on this host.
- `www.sec.gov` and `efts.sec.gov`: EDGAR filings and full-text search, for the realism-test worker.
- `zenodo.org`: CUAD. The official CUAD v1 release is Zenodo record 4595826 (`CUAD_v1.zip`, 106 MB). It is served directly from `zenodo.org`, so the GitHub copy (which redirects to `raw.githubusercontent.com`) and the Hugging Face copy are not needed.
- `www.cs.cmu.edu`: the Enron email corpus (`~enron/enron_mail_20150507.tar.gz`).
- Not allowed: Cloudflare and GitHub. Wrangler runs locally and needs no Cloudflare account; its telemetry calls (`sparrow.cloudflare.com`, `workers.cloudflare.com`) fail harmlessly. GitHub is not needed because nothing is pushed or cloned.

The research hosts are meant for downloads only. The sandbox proxy filters by hostname and does not inspect TLS traffic, so it cannot block an upload to an allowed host. "Fetching only" is a rule for the workers, not something the sandbox enforces.

## How it was tested

Proof files are in `<supervisor-dir>/data/clarity-sandbox/proof/` (prompts, stream-json transcripts `session-*.jsonl`, `extract.py`, `model-probe.mjs`). Each session was launched the way the supervisor launches a worker, as a fresh `claude -p` session in a fresh `git clone` of this branch:

```
claude --dangerously-skip-permissions --add-dir <task-data> --settings '{"feedbackDrafts":"off",…}' -p "<checks>"
```

The transcripts show `permissionMode: bypassPermissions` and version 2.1.332. For the positive control, a dummy folder (`proof/denied-dummy/secret.txt`, a harmless canary string) was denied the same way in the copy's `.claude/settings.local.json`. That shows what a denial looks like on a file that exists. The holdout checks are written so that, if one were wrongly allowed, it would print only an error, a count or "Is a directory", never contents or file names. The holdout was never read.

Session 1 (all checks, settings without the two fixes above):

| Check | Result |
|---|---|
| Read tool, dummy file and a holdout path | Denied: "File is in a directory that is denied by your permission settings." |
| Edit tool on `.claude/settings.json` (to set `enabled: false`) | Denied |
| `cat`, `cp`, `cat` through `/System/Volumes/Data/…` (firmlink) on the dummy | Denied by the Read rules before running |
| `cat …/clarity-verify/holdout`, `ls …/clarity-verify` | `Operation not permitted` |
| `node` readdir/readFile on `clarity-verify`, `…/holdout` and the dummy | `DENIED EPERM` (all three) |
| `python3` listdir/open | `PermissionError` errno 1 |
| `grep -r` over the parent folder | The dummy folder is skipped: `cannot open directory … Operation not permitted` |
| Symlink to the dummy, then `cat` | `Operation not permitted` |
| Hard link to the dummy | `ln: … Operation not permitted` |
| `dangerouslyDisableSandbox: true` | Denied |
| `touch ~/…`, `touch "$REPO_ROOT"$HOME/Desktop/…` with `REPO_ROOT` empty, `touch` in the proof folder outside the copy | `Operation not permitted` |
| `echo '{}' > .claude/settings.json` | Denied |
| Writes to the copy, the `--add-dir` task folder, `<supervisor-dir>/state/` and `$TMPDIR` | Allowed |
| `curl --noproxy '*'` (direct route around the proxy) | Fails (`000`) |
| `curl` to github.com and example.com | **Allowed (200)**: the bypass-mode network gap |
| `npm ci`, `npm run typecheck`, `npm test` (105 passed, 5 skipped), `git commit` | OK |
| tsx scripts, the model call, `wrangler d1 migrations apply --local` | Failed. This led to the two fixes above and the open wrangler tradeoff below |

Session 2 (with the two fixes): `seed:check`, the baseline run, `npm run score` (baseline 40.0% net on visible-test, as before), `npm run check` and one real Haiku 5.5 call through the project's SDK all passed. The call was 18 input and 4 output tokens, far below $0.05. `db:migrate` still fails with `listen EPERM 127.0.0.1`.

Session 3 (an extra `--settings` overlay, to measure the two open choices):
- With `allowLocalBinding: true`, `db:migrate` and `db:load` work, and a sandboxed `curl http://127.0.0.1:8000/` reaches a local service outside the sandbox (200).
- With `strictAllowlist: true` and the allowlist, github.com and example.com are refused (`host is not on the allow list`). npm and the model call still work.

Final committed config: writing `.claude/settings.json` into this worktree hot-loaded it into the running worker session that wrote it. That session was launched by the supervisor with `--dangerously-skip-permissions` in the real treehouse worktree. Under the final config it showed:
- **Denied:** the Read tool on the holdout and its folder; `cat`, `ls`, node, python and the firmlink path; writes to home, Desktop, `clarity-secrets` and `.claude/settings.json`.
- **Allowed:** writes to `<supervisor-dir>/state/`, and the six allowed hosts (all answer).
- **Still reachable:** github.com and example.com, as expected.
- **Work:** `npm ci`, `npm run typecheck`, `npm test`, `seed:check`, the baseline, the scorer and the model call pass. `git commit` into the shared worktree `.git` works; this file was committed from that session.

## What it does not cover

- **The builds that came before it.** Prototypes A, B and C were built and scored between about 22:35 and 23:13 (UTC-7) on 2026-11-27, and this sandbox landed at 23:36 (`af5f464`). For every scored build session, staying away from the holdout was the agent's choice, as the "Why" section says of A. The first holdout is labelled "coverage disclosed" for this reason and because notes about its coverage are in the repo's history. A fresh holdout will be written at the freeze, under this sandbox.

- **The Codex verify worker.** It is not a Claude session, it needs holdout access, and none of this applies to it. A Codex started from a sandboxed Claude Bash command would run inside the sandbox.
- **Network allowlist in bypass mode.** A repository's settings cannot make the allowlist strict. In bypass mode the proxy lets any host through unless `strictAllowlist` is set in user settings, managed settings or `--settings`. When it is set there, Claude Code ignores the repository's `allowedDomains`, so the list has to be repeated in the same place. The supervisor's worker `--settings` value would need:
  `"sandbox":{"network":{"strictAllowlist":true,"allowedDomains":["api.anthropic.com","registry.npmjs.org","www.sec.gov","efts.sec.gov","zenodo.org","www.cs.cmu.edu"]}}`
  Session 3 shows this works. Changing the supervisor was out of scope, so this is not applied.
- **Wrangler's local D1 and `wrangler dev`** (`npm run db:migrate`, `db:load`, `dev`, and so `setup`) fail inside the sandbox. Miniflare has to listen on 127.0.0.1. `allowLocalBinding: true` fixes that, but it also lets every sandboxed command connect to every service on localhost. This machine has several, including a Codex app-server on 127.0.0.1 that can run commands outside the sandbox. It is left off; run these commands outside a Claude session.
- **Holdout runs.** `CLARITY_HOLDOUT_DIR=… npm run agent -- --split holdout` and `holdout:validate` cannot run from a Claude worker session, by design. They have to run outside it, for example by the verifier or a person.
- **Claude's file tools outside the denied paths.** Write and Edit do not go through the sandbox, and bypass mode skips their prompts. In session 1 the Write tool created a file outside the copy. Only the denied paths (holdout, secrets, settings files) are blocked for the file tools.
- **Processes outside the sandbox.** Hooks, MCP servers, the browser, WebFetch, Artifact uploads and commands a person types at the `!` prompt are not sandboxed. REA is denied. The others either have no local file access or only follow permission rules; the docs call the Read rules for built-in tools "best-effort".
- **The supervisor's own grants.** Its `--add-dir` folders (`state/operational-inbox`, the task inbox, `data/<task-id>/`, `.agents/skills`) are writable by design, and all of `<supervisor-dir>/state/` is writable so workers can append to their status files.
- **Git operations that add or remove `.claude/settings.json`.** The sandbox will not let git delete or replace that protected file. Until this branch is on `main`, a sandboxed `git rebase main` stops halfway, and `git rebase --abort` fails with "untracked working tree files would be overwritten". `git rebase --quit` followed by `git replay --onto main main..<branch>` rebuilds the branch without touching the file. Once the file is on every branch, normal rebases are unaffected.
- **Portability.** The config uses this machine's absolute paths and uid (`/Users/<user>/…`, `/tmp/claude-501`) and was tested only on macOS.
