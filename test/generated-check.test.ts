/**
 * The CI check for committed generated files (scripts/lib/generated-check.ts), run against a real git
 * repository in a temp folder with a stand-in generator. Each failing case is one a plain
 * `git diff --exit-code` passes: a generated file that was never committed, a renamed output that
 * leaves the old tracked file behind, and (as a control) a stale tracked file.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkGeneratedTree, manifestCoverage } from "../scripts/lib/generated-check.js";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

/** A repo whose out/ holds the committed files given, and a generator that writes `writes`. */
function repoWith(committed: Record<string, string>, writes: Record<string, string>) {
  const repo = mkdtempSync(join(tmpdir(), "gen-check-"));
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "commit.gpgsign", "false");
  mkdirSync(join(repo, "out"), { recursive: true });
  writeFileSync(join(repo, "keep.txt"), "x\n");
  for (const [p, c] of Object.entries(committed)) writeFileSync(join(repo, p), c);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const generate = () => { for (const [p, c] of Object.entries(writes)) writeFileSync(join(repo, p), c); };
  return { repo, generate };
}

describe("checkGeneratedTree", () => {
  it("passes when the generator writes exactly the committed files", () => {
    const files = { "out/a.html": "A\n", "out/b.json": "{}\n" };
    const { repo, generate } = repoWith(files, files);
    expect(checkGeneratedTree({ repo, dirs: ["out"], generate })).toEqual([]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("fails on a stale tracked file", () => {
    const { repo, generate } = repoWith({ "out/a.html": "old\n" }, { "out/a.html": "new\n" });
    expect(checkGeneratedTree({ repo, dirs: ["out"], generate })).toEqual([{ path: "out/a.html", problem: "regenerates differently" }]);
  });

  it("fails on a generated file that was never committed", () => {
    const { repo, generate } = repoWith({ "out/a.html": "A\n" }, { "out/a.html": "A\n", "out/b.html": "B\n" });
    expect(checkGeneratedTree({ repo, dirs: ["out"], generate })).toEqual([{ path: "out/b.html", problem: "generated but not committed" }]);
  });

  it("fails on a renamed output that leaves the old tracked file behind", () => {
    const { repo, generate } = repoWith({ "out/old.html": "A\n" }, { "out/renamed.html": "A\n" });
    const problems = checkGeneratedTree({ repo, dirs: ["out"], generate });
    expect(problems).toContainEqual({ path: "out/old.html", problem: "not regenerated" });
    expect(problems).toContainEqual({ path: "out/renamed.html", problem: "generated but not committed" });
  });

  it("refuses to start on a folder with local changes, and touches nothing", () => {
    const { repo, generate } = repoWith({ "out/a.html": "A\n" }, { "out/a.html": "A\n" });
    writeFileSync(join(repo, "out/a.html"), "edited\n");
    expect(() => checkGeneratedTree({ repo, dirs: ["out"], generate })).toThrow(/commit or discard local changes/);
    expect(git(repo, "status", "--porcelain")).toBe(" M out/a.html\n");
  });
});

describe("manifestCoverage", () => {
  it("names tracked files the manifest leaves out and listed files that are not tracked", () => {
    const tracked = ["h/MANIFEST.json", "h/a.json", "h/b.json"];
    expect(manifestCoverage(tracked, ["h/a.json", "h/b.json"], "h/MANIFEST.json")).toEqual({ unlisted: [], untracked: [] });
    expect(manifestCoverage(tracked, ["h/a.json", "h/c.json"], "h/MANIFEST.json")).toEqual({ unlisted: ["h/b.json"], untracked: ["h/c.json"] });
  });
});
