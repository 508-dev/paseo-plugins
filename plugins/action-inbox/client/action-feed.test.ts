import { describe, describeReads, queryRead } from "../server/reads";
import type { PaseoApi } from "@getpaseo/client";
import { beforeEach, expect, test, vi } from "vitest";
import { readActionFeed } from "../server/action-feed";
import { callPrWatcher } from "../server/pull-requests";
import { actionFeed } from "../shared/action-feed";

vi.mock("../server/pull-requests");
const workspaceId = "wks_loop";
const project = {
  projectKey: "infra",
  projectName: "Infra",
  workspaceName: "Loop",
  checkout: { currentBranch: "release" },
};
function agent(id: string, updates = {}) {
  return {
    project,
    agent: {
      id,
      workspaceId,
      provider: "codex",
      title: id,
      updatedAt: "2026-12-17T12:00:00Z",
      labels: {},
      pendingPermissions: [],
      requiresAttention: true,
      attentionReason: "finished",
      ...updates,
    },
  };
}

function context(...pages: ReturnType<typeof agent>[][]) {
  const list = vi.fn(async ({ page }) => ({
    entries: pages[Number(page.cursor ?? 0)],
    pageInfo: { nextCursor: Number(page.cursor ?? 0) + 1 < pages.length ? "1" : null },
  }));
  return { list, paseo: { agents: { list } } as unknown as PaseoApi };
}

const prUrl = "https://github.com/example/infra/pull/10";
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(callPrWatcher).mockResolvedValue({
    workspaceId,
    nextCursor: null,
    errors: [],
    pullRequests: [
      {
        repository: "example/infra",
        number: 10,
        url: prUrl,
        title: "Release",
        status: "open",
        issues: ["failedChecks"],
        watches: [{ id: "watch", status: "paused", agentId: "review" }],
        targets: [{ workspaceId, workspaceName: "Loop", expectedBranch: "release" }],
      },
    ],
  });
});

test("ranks decisions before blocked watches and groups a matching completion", async () => {
  const input = { workspaceId, limit: 1 };
  const fixture = context(
    [
      agent("approval", {
        pendingPermissions: [
          {
            id: "request",
            kind: "tool",
            description: "Check password=redact-me",
            input: { opaque: "private-metadata" },
          },
        ],
      }),
      agent("another-workspace", { workspaceId: "wks_other" }),
    ],
    [agent("review")],
  );
  const first = actionFeed.output.parse(await readActionFeed(input, fixture));
  expect(first.counts).toEqual({ total: 2, pending: 2, historical: 0 });
  expect(first.items[0]).toMatchObject({
    kind: "approval",
    actor: "owner",
    reason: "Check password=[redacted]",
  });
  expect(JSON.stringify(first)).not.toContain("private-metadata");
  expect(first.coverage).toEqual({ agents: "complete", pullRequests: "complete" });
  const next = await readActionFeed({ ...input, after: first.nextCursor! }, fixture);
  expect(next.items[0]).toMatchObject({
    priority: "watch_blocked",
    agentId: "review",
    pullRequestUrl: prUrl,
    actor: "hermes",
  });
  expect(next.nextCursor).toBeNull();
  expect(fixture.list).toHaveBeenCalledWith(
    expect.objectContaining({ page: { limit: 200, cursor: "1" } }),
  );
});

test("discloses unavailable scoped PR coverage and drops stale cursor results", async () => {
  vi.mocked(callPrWatcher).mockResolvedValue({ pullRequests: [], errors: [], nextCursor: null });
  const empty = context([]);
  const result = await readActionFeed({ workspaceId, limit: 15 }, empty);
  expect(result.items).toEqual([]);
  expect(result.coverage.pullRequests).toBe("unavailable");
  await expect(
    readActionFeed({ workspaceId, limit: 15, after: "resolved" }, empty),
  ).rejects.toThrow("priority list changed");
});

test("returns a partial host feed within the daemon budget when PR discovery stalls", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(callPrWatcher)
      .mockResolvedValueOnce({ pullRequests: [], errors: [], nextCursor: "slow-page" })
      .mockImplementationOnce(
        (_input, _output, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("Timed out")), { once: true });
          }),
      );
    const task = readActionFeed({ limit: 15 }, context([agent("review")]));
    await vi.advanceTimersByTimeAsync(18_000);
    const result = await task;
    expect(result.coverage).toEqual({ agents: "complete", pullRequests: "partial" });
    expect(result.items[0]).toMatchObject({ kind: "review", agentId: "review" });
  } finally {
    vi.useRealTimers();
  }
});

test("discovery describes the same strict, paged inbox projection that the read serves", async () => {
  const [read] = describeReads.output.parse(describe()).reads;
  expect(read.inputSchema).toMatchObject({ properties: { limit: { maximum: 100 } } });
  expect(read.outputSchema).toMatchObject({ properties: { items: { type: "array" } } });
  const request = queryRead.input.parse({ id: read.id, input: { workspaceId } });
  expect(request.input.limit).toBe(15);
  const data = await readActionFeed(request.input, context([agent("a")]));
  expect(queryRead.output.parse({ id: request.id, data }).data.workspaceId).toBe(workspaceId);
  expect(() => queryRead.input.parse({ ...request, id: "pullRequestAction" })).toThrow();
  expect(() => queryRead.input.parse({ ...request, input: { action: "approve" } })).toThrow();
});

test("returns reported questions and overdue work without exposing private options", async () => {
  const at = new Date(Date.now() - 3600000).toISOString();
  const fixture = context([
    agent("ask", {
      metadata: {
        actionInboxDecisionV1: {
          at,
          revision: "44896fbc-ce79-42c8-bc13-7674ea997388",
          question: "Choose preview?",
          options: ["private-option", "staging"],
          unblocks: "Signoff",
        },
      },
    }),
    agent("deploy", {
      metadata: {
        actionInboxOutcomeV1: {
          at,
          stage: "awaitingDeploy",
          detail: "Waiting for deploy password=private-value",
        },
      },
    }),
  ]);
  const feed = actionFeed.output.parse(await readActionFeed({ workspaceId, limit: 10 }, fixture));
  expect(feed.items[0]).toMatchObject({
    agentId: "ask",
    kind: "question",
    state: "pending",
    reason: "Choose preview?",
    requestId: null,
  });
  expect(feed.items.find((item) => item.agentId === "deploy")).toMatchObject({
    kind: "failed",
    reason: "Waiting for deploy password=[redacted]",
  });
  expect(JSON.stringify(feed)).not.toContain("private-");
});
