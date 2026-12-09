import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { commit } from "../shared/comparison";

const run = promisify(execFile);

async function git(cwd: string, args: string[]) {
  const result = await run("git", ["--no-optional-locks", ...args], {
    cwd,
    timeout: 5000,
    maxBuffer: 512 * 1024,
  });
  return result.stdout;
}

export async function readSnapshot(cwd: string) {
  const head = () => git(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const before = await head();
  const status = await git(cwd, [
    "status",
    "--porcelain=v1",
    "--untracked-files=normal",
    "--ignore-submodules=none",
  ]);
  if ((await head()) !== before) throw new Error("HEAD changed during the snapshot. Try again.");
  return { head: commit.parse(before.trim()), clean: status.length === 0 };
}

export async function readDiff(cwd: string, base: string) {
  const verifiedBase = commit.parse(base);
  const [tracked, untracked] = await Promise.all([
    git(cwd, [
      "--no-pager",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--stat",
      verifiedBase,
      "--",
    ]),
    git(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  const limit = 12_000;
  return {
    tracked: tracked.slice(0, limit),
    untracked: untracked.slice(0, limit),
    truncated: tracked.length > limit || untracked.length > limit,
  };
}
