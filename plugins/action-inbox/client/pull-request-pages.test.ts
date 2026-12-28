import { expect, it } from "vitest";
import type { InboxPullRequest } from "../shared/pull-requests";
import {
  collectPullRequestPages,
  replacePullRequestPage,
  type PullRequestPages,
} from "../shared/pull-request-pages";

function pr(number: number, workspaceId: string): InboxPullRequest {
  return {
    number,
    repository: "example/app",
    url: `https://github.com/example/app/pull/${number}`,
    title: `PR ${number}`,
    status: "open",
    issues: ["failedChecks"],
    watches: [],
    targets: [{ workspaceId, workspaceName: workspaceId, expectedBranch: workspaceId }],
  };
}

it("replaces the cached load-more page while keeping contributions from other pages", () => {
  const rootOnly = pr(1, "root");
  const rootShared = pr(2, "root");
  const cachedShared = pr(2, "cached");
  const cachedOnly = pr(3, "cached");
  const refreshedOnly = pr(4, "fresh");
  let pages: PullRequestPages = replacePullRequestPage(new Map(), undefined, {
    pullRequests: [rootOnly, rootShared],
    errors: ["root error"],
    nextCursor: "page-two",
  });
  pages = replacePullRequestPage(pages, "page-two", {
    pullRequests: [cachedShared, cachedOnly],
    errors: ["cached error"],
    nextCursor: "cached-next",
  });
  expect(collectPullRequestPages(pages).rows).toEqual([
    rootOnly,
    { ...rootShared, targets: [...rootShared.targets, ...cachedShared.targets] },
    cachedOnly,
  ]);

  pages = replacePullRequestPage(pages, "page-two", {
    pullRequests: [refreshedOnly],
    errors: [],
    nextCursor: null,
  });
  expect(collectPullRequestPages(pages)).toEqual({
    rows: [rootOnly, rootShared, refreshedOnly],
    skipped: ["root error"],
    cursor: null,
  });
});

import { createHostPrFeed } from "./host-pr-feed";
import { inlineResumeWatch, actionRows, prKey } from "../shared/next-actions";
import type { InboxCard } from "../shared/inbox-model";
import { vi } from "vitest";

it("loads connected hosts independently and discards replies after disconnect", async () => {
  const page = { pullRequests: [pr(1, "work")], errors: [], nextCursor: null };
  let release!: (value: typeof page) => void;
  const list = vi.fn(async (id: string) => {
    if (id === "slow")
      return new Promise<typeof page>((resolve) => {
        release = resolve;
      });
    if (id === "missing") throw new Error("Missing PR Watcher");
    return page;
  });
  const feed = createHostPrFeed(list);
  feed.setHosts(["slow", "online", "missing"]);
  await vi.waitFor(() => expect(feed.snapshot().get("online")?.pages.size).toBe(1));
  expect(feed.snapshot().get("missing")?.error).toBe("Missing PR Watcher");
  feed.setHosts(["online", "missing"]);
  release(page);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(feed.snapshot().has("slow")).toBe(false);
  expect(list).toHaveBeenCalledTimes(3);
});

it("prioritizes decisions and pairs only a unique completion on the exact host, workspace and branch", () => {
  const pull = { ...pr(3, "work"), hostId: "c", hostLabel: "Build" };
  const remote = { ...pull, hostId: "b" };
  const review: InboxCard = {
    key: "done",
    kind: "review",
    hostId: "c",
    hostLabel: "Build",
    agentId: "agent",
    agentTitle: "Review",
    workspaceId: "work",
    workspaceName: "work",
    branch: "work",
    projectName: "app",
    projectKey: "app",
    isSubagent: false,
    updatedAt: "now",
    agentUpdatedAt: "now",
    activeTurnId: undefined,
    error: null,
    permission: null,
  };
  const question = { ...review, kind: "question" as const, hostId: "b", key: "question" };
  expect(actionRows([review, question], [remote, pull])).toEqual([
    { key: "question", agent: question },
    { key: prKey(remote), pr: remote },
    { key: prKey(pull), pr: pull, completion: review },
  ]);
  expect(actionRows([{ ...review, branch: "old" }], [pull])).toHaveLength(2);
  expect(actionRows([review, { ...review, key: "other" }], [pull])).toHaveLength(3);
  expect(actionRows([review], [pull, { ...pull, url: pull.url + "2" }])).toHaveLength(3);
});

import { completeFixScan } from "../shared/pull-request-pages";

it("requires complete verified target enumeration before bypassing the picker", () => {
  const page = { pullRequests: [pr(1, "a")], errors: [], nextCursor: null, directFix: true };
  for (const partial of [
    { nextCursor: "more" },
    { errors: ["skipped"] },
    { stale: true },
    { directFix: undefined },
  ]) {
    expect(completeFixScan(new Map([[undefined, { ...page, ...partial }]]))).toBe(false);
  }
  const pages = replacePullRequestPage(new Map(), undefined, { ...page, nextCursor: "more" });
  expect(completeFixScan(replacePullRequestPage(pages, "wrong", page))).toBe(false);
  expect(completeFixScan(replacePullRequestPage(pages, "more", page))).toBe(true);
});

it("offers one-tap resume only for a single supported paused watch on a non-closed PR", () => {
  const watch = {
    id: "w",
    agentId: "agent",
    status: "paused" as const,
    canResume: true,
    lastError: "cap",
  };
  const row = { ...pr(1, "work"), targets: [], watches: [watch] };
  expect(inlineResumeWatch(row)).toBe(watch);
  expect(inlineResumeWatch({ ...row, status: "closed" })).toBeUndefined();
  expect(
    inlineResumeWatch({ ...row, watches: [watch, { ...watch, id: "other" }] }),
  ).toBeUndefined();
  for (const other of [
    { ...watch, canResume: undefined },
    { ...watch, status: "uncertain" as const },
    { ...watch, status: "watching" as const },
  ]) {
    expect(inlineResumeWatch({ ...row, watches: [other] })).toBeUndefined();
  }
});
