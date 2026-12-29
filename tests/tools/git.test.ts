// git-mk is the git of this computer. Only its https helper for GitHub runs in the VM, so every git feature must still work.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { exec, read, startTools, TOKENS, write, type Started } from "./lib";

let t: Started;
const url = "https://github.com/acme/demo";
/** The git of this computer, without MintKeep. */
const git = (cwd: string, ...args: string[]) => exec("/usr/bin/git", args, { cwd, env: t.env });
const mk = (cwd: string, ...args: string[]) => t.run("git-mk", args, { cwd });
const ok = async (r: Promise<{ code: number | null; out: string; err: string }>) => {
  const x = await r;
  if (x.code !== 0) throw new Error(x.err);
  return x.out.trim();
};
const serverLog = () => ok(git(t.root, "-C", join(t.dataDir, "fixture-github/acme/demo.git"), "log", "--format=%s", "main"));

beforeAll(async () => {
  t = await startTools();
  write(join(t.home, ".gitconfig"), "[user]\n\tname = Tester\n\temail = tester@example.invalid\n[init]\n\tdefaultBranch = main\n");
});
afterAll(() => t.stop());

describe("clone, push, fetch, pull", () => {
  test("a clone has the same files, rights and address as a normal one", async () => {
    await ok(mk(t.work, "clone", "-q", url, "demo"));
    const dir = join(t.work, "demo");
    expect(statSync(join(dir, "run.sh")).mode & 0o777).toBe(0o755);
    expect(statSync(join(dir, "README.md")).uid).toBe(process.getuid!());
    expect(await ok(git(dir, "status", "--porcelain"))).toBe("");
    expect(read(join(dir, ".git/config"))).toContain(`url = ${url}\n`);
    expect(read(join(dir, ".git/config"))).not.toContain("mintkeep");
  });
  test("commit and push, with a hook that runs on this computer and sees no login", async () => {
    const dir = join(t.work, "demo");
    write(join(dir, ".git/hooks/pre-push"), `#!/bin/sh\n(uname -s; env) > "${t.root}/hook"\n`, 0o755);
    write(join(dir, "new.txt"), "new\n");
    await ok(mk(dir, "add", "."));
    await ok(mk(dir, "commit", "-qm", "From here"));
    await ok(mk(dir, "push", "origin", "main"));
    expect((await serverLog()).split("\n")[0]).toBe("From here");
    const hook = read(join(t.root, "hook"));
    expect(hook).toStartWith("Darwin");
    expect(Object.values(TOKENS).some((x) => hook.includes(x))).toBe(false);
    expect((await t.lastRun()).requests.map((r) => r.what)).toContain("Push to acme/demo");
  });
  test("fetch and pull", async () => {
    await ok(mk(t.work, "clone", "-q", url, "second"));
    const [a, b] = [join(t.work, "demo"), join(t.work, "second")];
    write(join(b, "from-b.txt"), "b\n");
    await ok(mk(b, "add", "."));
    await ok(mk(b, "commit", "-qm", "From b"));
    await ok(mk(b, "push", "-q"));
    await ok(mk(a, "fetch", "-q"));
    await ok(mk(a, "pull", "-q", "--ff-only"));
    expect(read(join(a, "from-b.txt"))).toBe("b\n");
  });
  test("branches, tags and a deleted branch", async () => {
    const dir = join(t.work, "demo");
    await ok(mk(dir, "switch", "-qc", "feature"));
    await ok(mk(dir, "tag", "v2"));
    await ok(mk(dir, "push", "-q", "-u", "origin", "feature", "v2"));
    expect(await ok(mk(dir, "ls-remote", "origin"))).toMatch(/refs\/heads\/feature[\s\S]*refs\/tags\/v2/);
    await ok(mk(dir, "push", "-q", "origin", ":feature"));
    expect(await ok(mk(dir, "ls-remote", "origin"))).not.toContain("refs/heads/feature");
    await ok(mk(dir, "switch", "-q", "main"));
  });
});

describe("other ways to use git", () => {
  test("an ssh address of GitHub goes through MintKeep too", async () => {
    await ok(mk(t.work, "clone", "-q", "git@github.com:acme/demo.git", "by-ssh"));
    expect(existsSync(join(t.work, "by-ssh/README.md"))).toBe(true);
    expect(read(join(t.work, "by-ssh/.git/config"))).toContain("url = git@github.com:acme/demo.git");
  });
  test("a shallow clone, a clone with --reference, a worktree and a subfolder", async () => {
    await ok(mk(t.work, "clone", "-q", "--depth", "1", url, "shallow"));
    await ok(mk(join(t.work, "shallow"), "fetch", "-q", "--unshallow"));
    await ok(mk(t.work, "clone", "-q", "--reference", join(t.work, "demo"), url, "referenced"));
    await ok(mk(join(t.work, "referenced"), "fetch", "-q"));
    await ok(mk(join(t.work, "demo"), "worktree", "add", "-q", join(t.work, "tree"), "-b", "in-tree"));
    write(join(t.work, "tree/tree.txt"), "tree\n");
    await ok(mk(join(t.work, "tree"), "add", "."));
    await ok(mk(join(t.work, "tree"), "commit", "-qm", "In a worktree"));
    await ok(mk(join(t.work, "tree"), "push", "-q", "origin", "in-tree"));
    write(join(t.work, "demo/sub/x"), "");
    await ok(mk(join(t.work, "demo/sub"), "fetch", "-q"));
  });
  test("a submodule from GitHub", async () => {
    await ok(mk(t.work, "init", "-q", "outer"));
    await ok(mk(join(t.work, "outer"), "submodule", "--quiet", "add", url, "inner"));
    expect(existsSync(join(t.work, "outer/inner/README.md"))).toBe(true);
  });
  test("other addresses stay with the git of this computer", async () => {
    await ok(git(t.work, "init", "-q", "--bare", join(t.work, "local.git")));
    const before = (await t.tools.state()).runs.length;
    await ok(mk(join(t.work, "demo"), "push", "-q", join(t.work, "local.git"), "main"));
    const r = await mk(t.work, "ls-remote", "https://127.0.0.1:1/x.git");
    expect(r.err).toContain("127.0.0.1");
    expect(r.err).not.toContain("mintkeep");
    expect((await t.tools.state()).runs).toHaveLength(before);
  });
  test("a repository that is not there gives git's own error", async () => {
    const r = await mk(t.work, "clone", "https://github.com/acme/missing");
    expect(r.code).toBe(128);
    expect(r.err).toContain("repository 'https://github.com/acme/missing/' not found");
  });
  test("the git of this computer still has no login", async () => {
    const plain = await t.run("git-mk", ["config", "--global", "--list"]);
    expect(plain.out).not.toContain("extraheader");
    expect(read(join(t.home, ".gitconfig"))).not.toContain("insteadOf");
  });
});

describe("gh and git together", () => {
  test("gh starts git, and that git has the login too", async () => {
    await ok(t.run("gh-mk", ["repo", "clone", "acme/demo", "by-gh"]));
    expect(existsSync(join(t.work, "by-gh/README.md"))).toBe(true);
    expect((await t.tools.state()).runs.slice(0, 2).map((r) => r.tool).sort()).toEqual(["gh", "git"]);
  });
  test("gh pr checkout gets the branch", async () => {
    const dir = join(t.work, "by-gh");
    await ok(t.run("gh-mk", ["pr", "checkout", "7"], { cwd: dir }));
    expect(await ok(git(dir, "branch", "--show-current"))).toBe("faster-start");
    expect(read(join(dir, "run.sh"))).toContain("faster");
  });
});
