/**
 * The CI check for committed generated files (scripts/lib/generated-check.ts), run against a real git
 * repository in a temp folder with a stand-in generator that writes into the folder it is given. Each
 * failing case is one a plain `git diff --exit-code` passes: a generated file that was never
 * committed (also when .gitignore hides it), a renamed output that leaves the old tracked file behind,
 * and (as a control) a stale tracked file. A failing generator must leave the checkout untouched.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkGeneratedTree, manifestCoverage } from "../scripts/lib/generated-check.js";

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

/** A repo whose out/ holds the committed files given, and a generator that writes `writes` under the folder it is handed. */
function repoWith(committed: Record<string, string>, writes: Record<string, string>, extra: Record<string, string> = {}) {
  const repo = mkdtempSync(join(tmpdir(), "gen-check-"));
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "commit.gpgsign", "false");
  mkdirSync(join(repo, "out"), { recursive: true });
  writeFileSync(join(repo, "keep.txt"), "x\n");
  for (const [p, c] of Object.entries({ ...committed, ...extra })) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), c);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const generate = (root: string) => {
    for (const [p, c] of Object.entries(writes)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), c);
    }
  };
  return { repo, generate };
}

describe("checkGeneratedTree", () => {
  it("passes when the generator writes exactly the committed files, and never writes into the checkout", () => {
    const files = { "out/a.html": "A\n", "out/b.json": "{}\n" };
    const { repo, generate } = repoWith(files, { ...files, "out/sub/c.md": "C\n" }, { "out/sub/c.md": "C\n" });
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([]);
    expect(git(repo, "status", "--porcelain", "--ignored")).toBe("");
  });

  it("fails on a stale tracked file", () => {
    const { repo, generate } = repoWith({ "out/a.html": "old\n" }, { "out/a.html": "new\n" });
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([{ path: "out/a.html", problem: "regenerates differently" }]);
    expect(readFileSync(join(repo, "out/a.html"), "utf8")).toBe("old\n");
  });

  it("fails on a stale committed file even when an unstaged or staged edit makes the working copy right", () => {
    const { repo, generate } = repoWith({ "out/a.html": "old\n" }, { "out/a.html": "new\n" });
    writeFileSync(join(repo, "out/a.html"), "new\n");
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([{ path: "out/a.html", problem: "regenerates differently" }]);
    git(repo, "add", "out/a.html");
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([{ path: "out/a.html", problem: "regenerates differently" }]);
  });

  it("fails on a generated file that was never committed", () => {
    const { repo, generate } = repoWith({ "out/a.html": "A\n" }, { "out/a.html": "A\n", "out/b.html": "B\n" });
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([{ path: "out/b.html", problem: "generated but not committed" }]);
  });

  it("fails on a generated file that .gitignore hides", () => {
    const { repo, generate } = repoWith({ "out/a.html": "A\n" }, { "out/a.html": "A\n", "out/b.html": "B\n" }, { ".gitignore": "out/b.html\n" });
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([{ path: "out/b.html", problem: "generated but not committed" }]);
  });

  it("fails on a renamed output that leaves the old tracked file behind", () => {
    const { repo, generate } = repoWith({ "out/old.html": "A\n" }, { "out/renamed.html": "A\n" });
    expect(checkGeneratedTree({ repo, dir: "out", generate })).toEqual([
      { path: "out/old.html", problem: "not regenerated" },
      { path: "out/renamed.html", problem: "generated but not committed" },
    ]);
  });

  it("leaves the checkout untouched when the generator fails", () => {
    const { repo } = repoWith({ "out/a.html": "A\n" }, {});
    expect(() => checkGeneratedTree({ repo, dir: "out", generate: () => { throw new Error("run bundles do not match the manifest"); } })).toThrow(/do not match/);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo, "out/a.html"), "utf8")).toBe("A\n");
  });
});

describe("manifestCoverage", () => {
  it("names tracked files the manifest leaves out and listed files that are not tracked", () => {
    const tracked = ["h/MANIFEST.json", "h/a.json", "h/b.json"];
    expect(manifestCoverage(tracked, ["h/a.json", "h/b.json"], "h/MANIFEST.json")).toEqual({ unlisted: [], untracked: [] });
    expect(manifestCoverage(tracked, ["h/a.json", "h/c.json"], "h/MANIFEST.json")).toEqual({ unlisted: ["h/b.json"], untracked: ["h/c.json"] });
  });
});
