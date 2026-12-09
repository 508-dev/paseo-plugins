import assert from "node:assert/strict";
import test from "node:test";
import { launchComparison } from "./launch";
import type { ComparisonResult } from "../shared/comparison";

const base = "a".repeat(40);

test("creates distinct worktrees at the same commit before starting identical tasks", async () => {
  const seen = new Set<string>();
  const prompts: [string, string, string][] = [];
  const results: ComparisonResult[] = [];
  await launchComparison(
    {
      async snapshot(id) {
        seen.add(id);
        return { head: base, clean: true };
      },
      async createWorkspace(label, commit) {
        assert.equal(commit, base);
        return { id: label, directory: `/work/${label}` };
      },
      async createAgent(id, provider, prompt) {
        assert.deepEqual(seen, new Set(["source", "A", "B"]));
        prompts.push([id, provider, prompt]);
        return `agent-${id}`;
      },
    },
    "source",
    ["codex/model-a", "claude/model-b"],
    "Build it",
    (value) => results.push(value),
  );
  assert.deepEqual(prompts.sort(), [
    ["A", "codex/model-a", "Build it"],
    ["B", "claude/model-b", "Build it"],
  ]);
  assert.deepEqual(
    results.at(-1)?.attempts.map((attempt) => attempt.agentId),
    ["agent-A", "agent-B"],
  );
});

test("retains created worktrees and starts neither agent when a checkout differs from the base", async () => {
  let agents = 0;
  let result: ComparisonResult | undefined;
  await launchComparison(
    {
      async snapshot(id) {
        return { head: id === "B" ? "b".repeat(40) : base, clean: true };
      },
      async createWorkspace(label) {
        return { id: label, directory: `/work/${label}` };
      },
      async createAgent() {
        agents++;
        return "unexpected";
      },
    },
    "source",
    ["a/model", "b/model"],
    "Task",
    (value) => {
      result = value;
    },
  );
  assert.equal(agents, 0);
  assert.deepEqual(
    result?.attempts.map((attempt) => attempt.workspaceId),
    ["A", "B"],
  );
  assert.match(result?.attempts[1].error ?? "", /wrong commit/);
});

test("keeps the successful attempt available if the other agent fails to launch", async () => {
  let result: ComparisonResult | undefined;
  await launchComparison(
    {
      async snapshot() {
        return { head: base, clean: true };
      },
      async createWorkspace(label) {
        return { id: label, directory: `/work/${label}` };
      },
      async createAgent(id) {
        if (id === "B") throw new Error("Provider unavailable");
        return "agent-A";
      },
    },
    "source",
    ["a/model", "b/model"],
    "Task",
    (value) => {
      result = value;
    },
  );
  assert.equal(result?.attempts[0].agentId, "agent-A");
  assert.equal(result?.attempts[1].error, "Provider unavailable");
});

test("rejects a dirty source before creating either worktree", async () => {
  await assert.rejects(
    launchComparison(
      {
        async snapshot() {
          return { head: base, clean: false };
        },
        async createWorkspace() {
          throw new Error("unexpected worktree");
        },
        async createAgent() {
          throw new Error("unexpected agent");
        },
      },
      "source",
      ["a/model", "b/model"],
      "Task",
      () => {},
    ),
    /Commit or stash/,
  );
});
