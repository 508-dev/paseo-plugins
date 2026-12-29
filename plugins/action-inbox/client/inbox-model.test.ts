import { askKey, progressKey, archiveFinished, reply, reports, overdue } from "../shared/oversight";
import { report } from "../server/report";
import { groupsFor, snooze, resting, quietReady, limitFailure, outcomes } from "./oversight";
import { buildQueue, highlights, decisions, readSteps } from "./queue";
import { createLoopStore } from "./loop-store";
import type { PaseoAgent, PaseoAgentHandle } from "@getpaseo/client";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { describe, expect, it, vi } from "vitest";
import { automaticBriefing, inboxPreferences } from "../shared/preferences";
import {
  approvalPreviewDetail,
  canReceivePrFix,
  isMainFixCandidate,
  matchesFixRetry,
  cardsForAgent,
  directActions,
  filterCards,
  InboxResponseError,
  isUnread,
  markRead,
  questionPreview,
  respondToCard,
  sortCards,
  type InboxCard,
  type Permission,
} from "../shared/inbox-model";
import { createInboxStore } from "./inbox-store";
import { createProgressStore, latestProgress, progressFromPage } from "./inbox-progress";
import { createApprovalStore } from "./inbox-approvals";

const location = {
  hostId: "host-a",
  hostLabel: "Laptop",
  projectName: "Paseo",
  projectKey: "paseo",
};

it("keeps the workspace display name and agent title independently", () => {
  const failed = agent({ status: "error", title: "Review the migration" });
  const [card] = cardsForAgent(failed, { ...location, workspaceName: "  Release prep  " });
  expect(card).toMatchObject({ workspaceName: "Release prep", agentTitle: "Review the migration" });
  expect(cardsForAgent(failed, location)[0].workspaceName).toBeNull();
  expect(cardsForAgent(failed, { ...location, workspaceName: " " })[0].workspaceName).toBeNull();
});

describe("latest progress previews", () => {
  const assistant = (text: string, turnId?: string) => ({
    turnId,
    item: { type: "assistant_message" as const, text },
  });
  const prompt = { item: { type: "user_message" as const, text: "Try again" } };

  it("omits list-prefixed fenced code and keeps ordinary list prose", () => {
    expect(latestProgress([assistant("- ```sh\nnpm test\n  ```\nTests passed.")])).toBe(
      "Tests passed.",
    );
    expect(latestProgress([assistant("1. ~~~sh\nnpm test\n   ~~~\n2. Tests passed.")])).toBe(
      "Tests passed.",
    );
    expect(latestProgress([assistant("- Updated the migration\nand verified the upgrade.")])).toBe(
      "Updated the migration and verified the upgrade.",
    );
  });

  it("retries unverified timeline pages and caches only a matching revision", async () => {
    const store = createProgressStore();
    const updatedAt = "2026-11-20T08:00:00Z";
    const entries = [assistant("Preview confirmed.")];
    const read = vi
      .fn()
      .mockResolvedValueOnce({ agent: { updatedAt: "2026-11-20T08:01:00Z" }, entries, error: null })
      .mockResolvedValueOnce({ agent: null, entries, error: null })
      .mockResolvedValueOnce({ agent: { updatedAt }, entries, error: null });
    const settled = vi.fn();
    store.subscribe("revision", async () => progressFromPage(await read(), updatedAt), settled);
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    expect(store.get("revision")).toBeNull();
    store.retryFailed();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(2));
    expect(store.get("revision")).toBeNull();
    store.retryFailed();
    await vi.waitFor(() => expect(store.get("revision")).toBe("Preview confirmed."));
    store.retryFailed();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("takes the first substantive sentence of the newest useful message", () => {
    expect(
      latestProgress([
        prompt,
        assistant("I started the migration.", "new"),
        assistant(
          "## Update\nDone. **Migrated** [workspaces](https://example.com). Next, add tests.",
          "new",
        ),
        assistant("Sure.", "new"),
      ]),
    ).toBe("Migrated workspaces.");
  });

  it("omits stale previews across prompts and turn IDs, including a silent active turn", () => {
    const older = assistant("Previous run passed.", "old");
    expect(latestProgress([older, prompt])).toBeNull();
    expect(latestProgress([older, assistant("Done.", "new")])).toBeNull();
    expect(latestProgress([older], "new")).toBeNull();
    expect(latestProgress([older, assistant("Current work is blocked.", "new")], "new")).toBe(
      "Current work is blocked.",
    );
  });

  it.each([
    ["移行が完了しました。次にテストを追加します。", "移行が完了しました。"],
    ["测试通过！接下来发布。", "测试通过！"],
    ["測試通過了嗎？接下來會確認。", "測試通過了嗎？"],
    ["Updated to v1.2. Next, run tests.", "Updated to v1.2."],
  ])("selects the first sentence from %s", (message, expected) => {
    expect(latestProgress([assistant(message)])).toBe(expected);
  });

  it("joins wrapped sentences while keeping separate paragraphs, headings, and code blocks apart", () => {
    expect(
      latestProgress([
        assistant(
          "The migration is complete\nexcept for the production database.\n\nFollow-up is scheduled.",
        ),
      ]),
    ).toBe("The migration is complete except for the production database.");
    expect(
      latestProgress([assistant("Release notes\n-------------\n**Summary**\nTests passed.")]),
    ).toBe("Tests passed.");
    for (const separator of ["\n\n", "\n## Details\n", "\n```ts\nsecretCode()\n```\n"]) {
      expect(latestProgress([assistant(`A separate paragraph${separator}starts here.`)])).toBe(
        "A separate paragraph",
      );
    }
  });

  it("skips code and caps the excerpt at 120 characters without splitting emoji", () => {
    const text = "🚀".repeat(150);
    const excerpt = latestProgress([assistant(`\`\`\`sh\nnpm run test\n\`\`\`\n${text}`)]);
    expect(excerpt).toBe(`${"🚀".repeat(119)}…`);
  });

  it("shares in-flight loads and cached excerpts for an unchanged agent revision", async () => {
    const store = createProgressStore();
    const load = vi.fn(async () => "Updated tests.");
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribe = store.subscribe("same revision", load, first);
    store.subscribe("same revision", load, second);
    unsubscribe();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(store.get("same revision")).toBe("Updated tests.");
    expect(store.get("new revision")).toBeNull();
  });

  it("limits parallel reads and drops queued work for unmounted rows", async () => {
    const store = createProgressStore();
    const resolves: ((value: string | null) => void)[] = [];
    const load = vi.fn(() => new Promise<string | null>((resolve) => resolves.push(resolve)));
    const noop = () => {};
    for (let index = 0; index < 4; index += 1) store.subscribe(String(index), load, noop);
    const dropped = store.subscribe("dropped", load, noop);
    const retained = vi.fn(async () => null);
    store.subscribe("retained", retained, noop);
    dropped();
    expect(load).toHaveBeenCalledTimes(4);
    expect(retained).not.toHaveBeenCalled();
    resolves[0](null);
    await Promise.resolve();
    expect(retained).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(4);
    resolves.slice(1).forEach((resolve) => resolve(null));
  });

  it("retries failed reads on refresh without reloading a successful empty preview", async () => {
    const store = createProgressStore();
    const failed = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce("Recovered preview.");
    const empty = vi.fn(async () => null);
    store.subscribe("failed", failed, () => {});
    store.subscribe("empty", empty, () => {});
    await Promise.resolve();
    expect(store.get("failed")).toBeNull();
    expect(failed).toHaveBeenCalledOnce();
    store.retryFailed();
    store.retryFailed();
    await Promise.resolve();
    expect(store.get("failed")).toBe("Recovered preview.");
    expect(failed).toHaveBeenCalledTimes(2);
    expect(empty).toHaveBeenCalledOnce();
  });

  it("retries a failed revision when a row returns", async () => {
    const store = createProgressStore();
    const load = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("Recovered preview.");
    const unsubscribe = store.subscribe("revision", load, () => {});
    await Promise.resolve();
    unsubscribe();
    store.retryFailed();
    expect(load).toHaveBeenCalledOnce();
    store.subscribe("revision", load, () => {});
    await Promise.resolve();
    expect(store.get("revision")).toBe("Recovered preview.");
  });
});

describe("approval state across row remounts", () => {
  it("blocks duplicate submissions and retains a failure for a replacement row", async () => {
    const store = createApprovalStore();
    let reject!: (error: Error) => void;
    const respond = vi.fn(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
    const operation = store.run("card-a", "accept", respond);
    store.prune(new Set());
    expect(store.getSnapshot().get("card-a")?.pending).toBe("accept");
    await store.run("card-a", "reject", respond);
    expect(respond).toHaveBeenCalledOnce();
    reject(new Error("Request changed"));
    await operation;
    store.prune(new Set(["card-a"]));
    expect(store.getSnapshot().get("card-a")).toEqual({
      pending: null,
      error: { detail: "Request changed" },
    });
    await store.run("card-a", "accept", async () => {
      throw new InboxResponseError("changedRequest", "Request changed");
    });
    expect(store.getSnapshot().get("card-a")).toEqual({
      pending: null,
      error: { key: "changedRequest" },
    });
    await store.run("card-a", "accept", async () => {});
    expect(store.getSnapshot().has("card-a")).toBe(false);
  });
});

function agent(overrides: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id: "agent-a",
    provider: "codex",
    title: "Fix the app",
    workspaceId: "workspace-a",
    status: "idle",
    updatedAt: "2026-11-10T12:00:00Z",
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    ...overrides,
  } as PaseoAgent;
}

function permission(overrides: Partial<Permission> = {}): Permission {
  return {
    id: "request-a",
    provider: "codex",
    name: "run_command",
    kind: "tool",
    title: "Run tests",
    input: { command: "npm test" },
    ...overrides,
  } as Permission;
}

describe("PR fix recipient eligibility", () => {
  const running = { id: "agent-a", hostId: "host-a", status: "running", attentionReason: null };

  it("blocks a running agent with a pending question even without an attention reason", () => {
    const cards = cardsForAgent(
      agent({ status: "running", pendingPermissions: [permission({ kind: "question" })] }),
      location,
    );
    expect(canReceivePrFix(running, cards)).toBe(false);
    expect(canReceivePrFix({ ...running, id: "agent-b" }, cards)).toBe(true);
    expect(canReceivePrFix({ ...running, hostId: "host-b" }, cards)).toBe(true);
    expect(canReceivePrFix(running, [])).toBe(true);
  });

  it("limits direct fixes to the PR host and workspace and excludes delegated agents", () => {
    const main = {
      ...running,
      status: "idle",
      workspaceId: "work",
      parentAgentId: null,
      labels: {},
    };
    const pr = { hostId: "host-a", targets: [{ workspaceId: "work" }] };
    expect(isMainFixCandidate(main, pr, [])).toBe(true);
    for (const changes of [
      { hostId: "other" },
      { workspaceId: "other" },
      { parentAgentId: "parent" },
      { labels: { [PARENT_AGENT_ID_LABEL]: "parent" } },
      { attentionReason: "permission" },
    ]) {
      expect(isMainFixCandidate({ ...main, ...changes }, pr, [])).toBe(false);
    }
  });

  it("keeps the status and permission attention checks", () => {
    expect(canReceivePrFix({ ...running, status: "idle" }, [])).toBe(true);
    expect(canReceivePrFix({ ...running, status: "error" }, [])).toBe(false);
    expect(canReceivePrFix({ ...running, attentionReason: "permission" }, [])).toBe(false);
  });
});

describe("cross-host inbox classification", () => {
  it("shows individual questions and approvals before a generic attention item", () => {
    const cards = cardsForAgent(
      agent({
        requiresAttention: true,
        attentionReason: "permission",
        pendingPermissions: [permission(), permission({ id: "request-b", kind: "question" })],
      }),
      location,
    );
    expect(cards.map((card) => card.kind)).toEqual(["approval", "question"]);
    expect(cards.map((card) => card.key)).toEqual([
      "host-a:agent-a:request-a",
      "host-a:agent-a:request-b",
    ]);
  });

  it("includes completed and failed agents, but excludes archived and background work", () => {
    expect(
      cardsForAgent(agent({ requiresAttention: true, attentionReason: "finished" }), location)[0]
        ?.kind,
    ).toBe("review");
    expect(cardsForAgent(agent({ status: "error" }), location)[0]?.kind).toBe("failed");
    expect(
      cardsForAgent(agent({ requiresAttention: true, attentionReason: "permission" }), location)[0]
        ?.kind,
    ).toBe("attention");
    expect(cardsForAgent(agent({ archivedAt: "2026-11-10T12:01:00Z" }), location)).toEqual([]);
    expect(cardsForAgent(agent({ background: true }), location)).toEqual([]);
  });

  it("sorts decisions before failures and completed work", () => {
    const review = cardsForAgent(
      agent({ requiresAttention: true, attentionReason: "finished" }),
      location,
    );
    const failed = cardsForAgent(agent({ status: "error" }), location);
    const question = cardsForAgent(
      agent({ pendingPermissions: [permission({ kind: "question" })] }),
      location,
    );
    expect(sortCards([...review, ...failed, ...question]).map((card) => card.kind)).toEqual([
      "question",
      "failed",
      "review",
    ]);
  });
});

describe("direct permission actions", () => {
  it("rejects a request whose content changed after the user reviewed it", async () => {
    const original = permission();
    const card = cardsForAgent(agent({ pendingPermissions: [original] }), location)[0];
    const respondToPermission = vi.fn();
    await expect(
      respondToCard(
        card,
        directActions(original)[1],
        () =>
          ({
            refresh: async () => ({
              agent: agent({
                pendingPermissions: [permission({ input: { command: "different command" } })],
              }),
              project: null,
            }),
            respondToPermission,
          }) as Pick<PaseoAgentHandle, "refresh" | "respondToPermission">,
      ),
    ).rejects.toThrow("request changed");
    expect(respondToPermission).not.toHaveBeenCalled();
  });
  it("offers the same default tool decisions as Paseo's agent view", () => {
    expect(directActions(permission()).map(({ id, behavior }) => ({ id, behavior }))).toEqual([
      { id: "reject", behavior: "deny" },
      { id: "accept", behavior: "allow" },
    ]);
  });

  it("uses provider actions and keeps questions or lengthy requests in the native agent view", () => {
    expect(
      directActions(
        permission({ actions: [{ id: "once", label: "Allow once", behavior: "allow" }] }),
      ),
    ).toEqual([{ id: "once", label: "Allow once", behavior: "allow", variant: undefined }]);
    expect(directActions(permission({ kind: "question" }))).toEqual([]);
    expect(
      directActions(permission({ detail: { text: "x".repeat(5000) } as Permission["detail"] })),
    ).toEqual([]);
  });

  it("checks that a request is still pending before responding", async () => {
    const card = cardsForAgent(
      agent({ pendingPermissions: [permission()] }),
      location,
    )[0] as InboxCard;
    const respondToPermission = vi.fn(async () => {});
    const refresh = vi.fn(async () => ({
      agent: agent({ pendingPermissions: [] }),
      project: null,
    }));
    const getAgent = () =>
      ({ refresh, respondToPermission }) as Pick<
        PaseoAgentHandle,
        "refresh" | "respondToPermission"
      >;
    await expect(respondToCard(card, directActions(permission())[1], getAgent)).rejects.toThrow(
      "no longer pending",
    );
    expect(respondToPermission).not.toHaveBeenCalled();
  });

  it("sends the selected backend action after a fresh permission check", async () => {
    const request = permission({
      actions: [{ id: "once", label: "Allow once", behavior: "allow" }],
    });
    const card = cardsForAgent(agent({ pendingPermissions: [request] }), location)[0] as InboxCard;
    const respondToPermission = vi.fn(async () => {});
    const getAgent = () =>
      ({
        refresh: async () => ({ agent: agent({ pendingPermissions: [request] }), project: null }),
        respondToPermission,
      }) as Pick<PaseoAgentHandle, "refresh" | "respondToPermission">;
    await respondToCard(card, directActions(request)[0], getAgent);
    expect(respondToPermission).toHaveBeenCalledWith({
      requestId: "request-a",
      response: { behavior: "allow", selectedActionId: "once" },
    });
  });
});

describe("inbox read state and filters", () => {
  it("prioritizes on open unless this device or an earlier preview opted out", () => {
    const enabled = (values: unknown) => automaticBriefing(inboxPreferences.schema.parse(values));
    expect(enabled({})).toBe(true);
    expect(enabled({ autoBriefing: false })).toBe(false);
    expect(enabled({ briefingScopes: { one: true, two: false } })).toBe(false);
    expect(enabled({ autoBriefing: true, briefingScopes: {} })).toBe(true);
  });

  it("defaults to hiding failures for existing preferences and preserves read markers", () => {
    const readTokens = { "existing-card": "existing-token" };
    expect(inboxPreferences.schema.parse({ readTokens })).toEqual({
      readTokens,
      briefingScopes: {},
      showFailures: false,
      showSubagents: false,
    });
    expect(inboxPreferences.schema.parse({ readTokens, showFailures: true })).toEqual({
      readTokens,
      briefingScopes: {},
      showFailures: true,
      showSubagents: false,
    });
    expect(inboxPreferences.schema.parse({ readTokens, showSubagents: true }).showSubagents).toBe(
      true,
    );
  });

  it("hides delegated agents by default and keeps their unread state until shown", () => {
    const labels = { [PARENT_AGENT_ID_LABEL]: "agent-a" };
    const [parent] = cardsForAgent(
      agent({ pendingPermissions: [permission({ kind: "question" })] }),
      location,
    );
    const [child] = cardsForAgent(
      agent({ id: "child", labels, pendingPermissions: [permission()] }),
      location,
    );
    const [failedChild] = cardsForAgent(
      agent({ id: "failed-child", labels, status: "error" }),
      location,
    );
    const cards = [parent, child, failedChild];
    const visible = filterCards(cards, {}, {});
    expect(visible).toEqual([parent]);
    const read = markRead({}, visible);
    expect(filterCards(cards, { showFailures: true, unreadOnly: true }, read)).toEqual([]);
    expect(filterCards(cards, { showSubagents: true, unreadOnly: true }, read)).toEqual([child]);
    expect(
      filterCards(cards, { showSubagents: true, showFailures: true, unreadOnly: true }, read),
    ).toEqual([child, failedChild]);
  });

  it("keeps an approval read across refreshes and saved-state reloads, but marks changed content unread", () => {
    const original = cardsForAgent(agent({ pendingPermissions: [permission()] }), location)[0];
    expect(isUnread(original, {})).toBe(true);
    const saved = JSON.parse(JSON.stringify(markRead({}, [original])));
    const refreshed = { ...original, updatedAt: "2026-11-10T13:00:00Z" };
    expect(isUnread(refreshed, saved)).toBe(false);
    const changed = {
      ...refreshed,
      permission: permission({ input: { command: "npm run build" } }),
    };
    expect(isUnread(changed, saved)).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("npm test");
  });

  it("treats a later completion as unread without removing a read item from the inbox", () => {
    const card = cardsForAgent(
      agent({
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: "2026-11-10T12:00:00Z",
      }),
      location,
    )[0];
    const saved = markRead({}, [card]);
    expect(
      filterCards([card], { hostId: null, projectKey: null, unreadOnly: false }, saved),
    ).toHaveLength(1);
    expect(
      filterCards([card], { hostId: null, projectKey: null, unreadOnly: true }, saved),
    ).toEqual([]);
    expect(isUnread({ ...card, updatedAt: "2026-11-10T13:00:00Z" }, saved)).toBe(true);
  });

  it("combines host, project and unread filters without merging identically named projects", () => {
    const a = cardsForAgent(agent({ status: "error" }), location)[0];
    const b = cardsForAgent(agent({ status: "error" }), { ...location, hostId: "host-b" })[0];
    expect(a.projectKey).not.toBe(b.projectKey);
    const filters = {
      hostId: "host-a",
      projectKey: a.projectKey,
      unreadOnly: true,
      showFailures: true,
    };
    const visible = filterCards([a, b], filters, {});
    expect(visible).toEqual([a]);
    const saved = markRead({}, visible);
    expect(isUnread(a, saved)).toBe(false);
    expect(isUnread(b, saved)).toBe(true);
  });

  it("keeps hidden failures unread when marking the inbox read", () => {
    const review = cardsForAgent(
      agent({ requiresAttention: true, attentionReason: "finished" }),
      location,
    )[0];
    const unreadFailure = cardsForAgent(agent({ status: "error" }), location)[0];
    const readFailure = cardsForAgent(agent({ id: "agent-b", status: "error" }), location)[0];
    const cards = [review, unreadFailure, readFailure];
    const read = markRead({}, [readFailure]);
    const visible = filterCards(cards, {}, read);
    expect(visible).toEqual([review]);

    const afterBulkRead = markRead(read, visible);
    expect(filterCards(cards, { unreadOnly: true }, afterBulkRead)).toEqual([]);
    expect(filterCards(cards, { showFailures: true }, afterBulkRead)).toEqual(cards);
    expect(filterCards(cards, { showFailures: true, unreadOnly: true }, afterBulkRead)).toEqual([
      unreadFailure,
    ]);
  });

  it("reads question text and choices without leaking metadata into the preview", () => {
    expect(
      questionPreview(
        permission({
          kind: "question",
          metadata: { internal: "hidden" },
          input: {
            questions: [
              {
                question: "Which layout?",
                header: "Layout",
                options: [{ label: "Compact", description: "More rows" }, { label: "Roomy" }],
                multiSelect: false,
              },
            ],
          },
        }),
      ),
    ).toEqual([
      {
        question: "Which layout?",
        options: [
          { label: "Compact", description: "More rows" },
          { label: "Roomy", description: undefined },
        ],
        multiSelect: false,
      },
    ]);
    expect(
      questionPreview(
        permission({ kind: "question", input: { questions: [null, { unexpected: true }] } }),
      ),
    ).toEqual([]);
  });
});

describe("shared inbox observation", () => {
  const hosts = [{ serverId: "host-a", label: "Laptop", status: "online" as const }];

  it("shares one polling loop between sidebar and screen and stops when both unmount", async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn(async () => ({ cards: [], truncated: false }));
      const store = createInboxStore(load);
      const sidebar = store.retain(hosts);
      const screen = store.retain(hosts);
      await store.refresh();
      expect(load).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(load).toHaveBeenCalledTimes(2);
      sidebar();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(load).toHaveBeenCalledTimes(3);
      screen();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards a pending host response after that host disconnects", async () => {
    let resolve!: (result: { cards: InboxCard[]; truncated: boolean }) => void;
    const load = vi.fn(
      () =>
        new Promise<{ cards: InboxCard[]; truncated: boolean }>((done) => {
          resolve = done;
        }),
    );
    const store = createInboxStore(load);
    const first = store.retain(hosts);
    const second = store.retain([{ ...hosts[0], status: "offline" }]);
    await store.refresh();
    resolve({ cards: cardsForAgent(agent({ status: "error" }), location), truncated: false });
    await Promise.resolve();
    expect(store.getSnapshot().cards).toEqual([]);
    first();
    second();
  });

  it("a forced refresh after an action supersedes an older pending read", async () => {
    const resolvers: ((result: { cards: InboxCard[]; truncated: boolean }) => void)[] = [];
    const store = createInboxStore(() => new Promise((resolve) => resolvers.push(resolve)));
    const release = store.retain(hosts);
    const newest = store.refresh(true);
    resolvers[1]({ cards: [], truncated: false });
    await newest;
    resolvers[0]({ cards: cardsForAgent(agent({ status: "error" }), location), truncated: false });
    await Promise.resolve();
    expect(store.getSnapshot().cards).toEqual([]);
    release();
  });
});

it("previews complete edits and commands, and falls back for extra or conflicting parameters", () => {
  const edit = {
    type: "edit" as const,
    filePath: "src/app.tsx",
    unifiedDiff: "@@ -1 +1 @@\n-old\n+new",
  };
  expect(approvalPreviewDetail(permission({ input: undefined, detail: edit }))).toEqual(edit);
  const shell = { type: "shell" as const, command: "npm test", cwd: "/project" };
  expect(
    approvalPreviewDetail(
      permission({ detail: shell, input: { command: "npm test", cwd: "/project" } }),
    ),
  ).toEqual(shell);
  expect(
    approvalPreviewDetail(permission({ detail: shell, input: { command: "different" } })),
  ).toBeNull();
  expect(
    approvalPreviewDetail(permission({ detail: shell, metadata: { network: true } })),
  ).toBeNull();
  expect(
    approvalPreviewDetail(
      permission({ detail: { ...edit, oldString: "extra" }, input: undefined }),
    ),
  ).toBeNull();
});

it("never defaults a lost delivery to a replacement agent, workspace or host", () => {
  const original = { agentId: "a", target: { workspaceId: "work" } };
  const a = { id: "a", hostId: "home", workspaceId: "work", status: "idle" };
  expect(matchesFixRetry(a, "home", original)).toBe(true);
  for (const changed of [
    { id: "b" },
    { workspaceId: "other" },
    { hostId: "away" },
    { status: "running" },
  ]) {
    expect(matchesFixRetry({ ...a, ...changed }, "home", original)).toBe(false);
  }
});

describe("Needs you queue", () => {
  it("keeps read and delegated requests, deduplicates, and separates failed and finished runs", () => {
    const [approval] = cardsForAgent(agent({ pendingPermissions: [permission()] }), location);
    const delegated = { ...approval, isSubagent: true };
    const earlier = {
      ...approval,
      key: "early",
      kind: "question" as const,
      updatedAt: "2020-01-01T00:00:00Z",
    };
    const cards = [
      delegated,
      delegated,
      earlier,
      { ...approval, key: "failed", kind: "failed" as const },
      { ...approval, key: "review", kind: "review" as const },
    ];
    const read = markRead({}, cards);
    expect(isUnread(delegated, read)).toBe(false);
    expect(decisions(cards)).toEqual([earlier, delegated]);
    const { results } = buildQueue(cards, [], [], [], null, null, false);
    expect(results.needsYou.map((r) => r.key)).toEqual(["early", approval.key]);
    expect(results.blocked.map((r) => r.key)).toEqual(["failed"]);
    expect(results.toReview.map((r) => r.key)).toEqual(["review"]);
  });
  it("validates Loop tuples, never interprets prose and removes cleared actions", () => {
    const tuple = ["Storefront", "Approve in the original thread", "https://example.com/1"];
    const steps = readSteps(
      {
        items: [
          tuple,
          tuple,
          ["x", "y", "javascript:alert()"],
          null,
          {},
          ["a", "b", "https://name@example.com"],
          [1, 2, 3],
        ],
      },
      "a",
      "Host",
      "w",
    );
    expect(steps).toHaveLength(1);
    expect(readSteps({ items: [] }, "a", "Host", "w")).toEqual([]);
    expect(readSteps({ items: "invalid" }, "a", "Host", "w")).toBeNull();
    expect(buildQueue([], [], steps!, [], null, null, false).results.needsYou[0]).toHaveProperty(
      "step",
    );
  });
  it("groups workers by host-qualified project and only labels actual parents as managers", () => {
    const manager = {
      hostId: "a",
      hostLabel: "A",
      agentId: "boss",
      workspaceId: "w",
      projectKey: "a:p",
      projectName: "Shop",
      title: "Lead",
      running: false,
      parent: null,
    };
    const worker = { ...manager, agentId: "worker", parent: "boss", running: true };
    const remote = { ...worker, hostId: "b", hostLabel: "B", projectKey: "b:p" };
    const { projects, results } = buildQueue(
      [],
      [manager, worker, remote],
      [],
      [],
      null,
      "a:p",
      false,
    );
    expect(projects).toHaveLength(2);
    expect(projects[0].managers).toEqual([manager]);
    expect(projects[0].counts.running).toBe(1);
    expect(projects[1].managers).toEqual([]);
    expect(results.running).toHaveLength(1);
  });
});

it("shares Loop reads, preserves offline steps and reconciles on reconnect", async () => {
  const steps = readSteps(
    { items: [["Shop", "Check report", "https://example.com"]] },
    "host",
    "Studio",
    "id",
  )!;
  const load = vi
    .fn()
    .mockResolvedValueOnce(steps)
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValue([]);
  const store = createLoopStore(load);
  const badge = store.subscribe(() => {});
  const screen = store.subscribe(() => {});
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
  expect(store.snapshot()).toMatchObject({ steps, stale: false });
  badge();
  await store.refresh();
  expect(store.snapshot()).toMatchObject({ steps, stale: true, failed: true });
  screen();
  const stop = store.subscribe(() => {});
  expect(store.snapshot()).toMatchObject({ steps, stale: true });
  await Promise.resolve();
  expect(store.snapshot()).toMatchObject({ steps: [], stale: false });
  stop();
});

it("maps a paused watch to its host's workspace without counting a blocked worker as running", () => {
  const [card] = cardsForAgent(agent({ pendingPermissions: [permission()] }), location);
  const worker = { ...card, workspaceId: "same", parent: null, title: "Runner", running: true };
  const watch = {
    id: "w",
    status: "paused" as const,
    agentId: worker.agentId,
    workspaceId: "same",
    lastError: null,
  };
  const pr = {
    hostId: card.hostId,
    hostLabel: card.hostLabel,
    targets: [],
    repository: "example/shop",
    number: 1,
    url: "https://github.com/example/shop/pull/1",
    title: "Cart",
    status: "open" as const,
    issues: [],
    watches: [watch],
  };
  const remote = { ...pr, hostId: "other" };
  const scoped = buildQueue([card], [worker], [], [pr, remote], null, card.projectKey, false);
  expect(scoped.filteredPrs).toEqual([pr]);
  expect(scoped.results.blocked).toHaveLength(1);
  expect(scoped.projects[0].counts).toMatchObject({ blocked: 1, needsYou: 1, running: 0 });
  expect(scoped.projects[0].workers[0].running).toBe(false);
  const recovered = buildQueue([], [worker], [], [{ ...pr, watches: [] }], null, null, false);
  expect(recovered.results.blocked).toEqual([]);
  expect(recovered.projects[0].counts.running).toBe(1);
});

it("lists just active workers in Running and retains idle projects in the directory", () => {
  const worker = {
    agentId: "a",
    hostId: "h",
    hostLabel: "A",
    projectKey: "shop",
    projectName: "Shop",
    title: "A",
    parent: null,
    running: true,
    workspaceId: "w",
  };
  const idle = { ...worker, agentId: "b", running: false };
  const queue = buildQueue(
    [],
    [worker, idle, { ...idle, agentId: "c", projectKey: "idle" }],
    [],
    [],
    null,
    null,
    false,
  );
  expect(queue.results.running).toMatchObject([{ project: { workers: [worker] } }]);
  expect(queue.directory.map((r) => r.project.workers.length)).toEqual([2, 1]);
});

it("surfaces up to three live blockers with unhealthy watches first, skipping covered issues", () => {
  const blocked = {
    hostId: "host",
    hostLabel: "Host",
    targets: [],
    repository: "org/shop",
    number: 1,
    url: "https://github.com/org/shop/pull/1",
    title: "Test",
    status: "open" as const,
    issues: ["conflict" as const],
    watches: [],
  };
  const watch = { agentId: "a", id: "id", lastError: null, status: "watching" as const };
  const items = ["stale", "watched", "first", "second", "third", "paused"].map((key) => ({
    key,
    pr: {
      ...blocked,
      watches:
        key === "watched"
          ? [watch]
          : key === "paused"
            ? [{ ...watch, status: "paused" as const }]
            : [],
    },
  }));
  expect(highlights(items, (row) => row.key === "stale").map((row) => row.key)).toEqual([
    "paused",
    "first",
    "second",
  ]);
});

describe("oversight", () => {
  const ask = {
    question: "Which build?",
    options: ["Canary", "Stable"],
    recommended: 1,
    unblocks: "QA",
    at: "2026-10-01T08:00:00Z",
    revision: "44896fbc-ce79-42c8-bc13-7674ea997388",
  };
  const progress = { stage: "awaitingDeploy" as const, detail: "Waiting on deploy", at: ask.at };
  const example = agent({ metadata: { [askKey]: ask } });
  const pr = {
    hostId: "host-a",
    hostLabel: "Laptop",
    repository: "org/shop",
    title: "Tax",
    number: 3,
    url: "https://github.com/org/shop/pull/3",
    status: "ready" as const,
    issues: [],
    watches: [],
    targets: [],
    head: "abc",
    updatedAt: ask.at,
  };
  const now = Date.parse(ask.at) + 31 * 60000;
  it("registers decisions on the calling agent and refuses stale resolutions", async () => {
    const metadata: Record<string, unknown> = {};
    const ref = vi.fn(() => ({
      setMetadata: async (patch: object) => Object.assign(metadata, patch),
      refresh: async () => ({ agent: { metadata } }),
    }));
    const context = { agent: { id: "owner" }, paseo: { agents: { ref } } } as unknown as Parameters<
      typeof report.execute
    >[1];
    const input = {
      operation: "ask",
      decision: { question: "Pick", options: ["A", "B"], unblocks: "Test" },
    };
    await report.execute(input, context);
    expect(ref).toHaveBeenCalledWith("owner");
    expect((await report.execute(input, context)).isError).toBe(true);
    expect(
      (await report.execute({ operation: "resolve", revision: ask.revision }, context)).isError,
    ).toBe(true);
    await report.execute(
      { operation: "resolve", revision: (metadata[askKey] as typeof ask).revision },
      context,
    );
    expect(metadata[askKey]).toBeNull();
  });
  it("keeps native approvals alongside explicit decisions without inventing permissions", () => {
    const cards = cardsForAgent({ ...example, pendingPermissions: [permission()] }, location);
    expect(cards).toHaveLength(2);
    expect(cards[0].permission).toBeNull();
    expect(cards[1].kind).toBe("approval");
    const failed = cardsForAgent(
      { ...example, status: "error", lastError: "Usage limit reached" },
      location,
    );
    expect(failed.map((c) => c.kind)).toEqual(["question", "failed"]);
    expect(limitFailure(failed[1])).toBe(true);
    expect(
      reports(agent({ metadata: { [askKey]: { ...ask, recommended: 5 } } })).ask,
    ).toBeUndefined();
  });
  it("revalidates the exact choice and recipient before sending", async () => {
    const [card] = cardsForAgent(example, location);
    const send = vi.fn();
    const refresh = vi.fn();
    const handle = { send, refresh } as unknown as PaseoAgentHandle;
    for (const current of [
      { ...example, pendingPermissions: [permission()] },
      { ...example, workspaceId: "other" },
      { ...example, metadata: { [askKey]: { ...ask, options: ["x", "y"] } } },
    ]) {
      refresh.mockResolvedValue({ agent: current });
      expect(await reply(card, handle, 1)).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
    refresh.mockResolvedValue({ agent: { ...example, status: "error" } });
    expect(await reply(card, handle, 1)).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.stringContaining("Stable"), {
      messageId: ask.revision,
    });
  });
  it("skips stale or newly blocked archive candidates", async () => {
    const finished = agent({ requiresAttention: true, attentionReason: "finished" });
    const [card] = cardsForAgent(finished, location);
    const archive = vi.fn(),
      refresh = vi.fn();
    const handle = { archive, refresh } as unknown as PaseoAgentHandle;
    for (const current of [
      { ...finished, metadata: example.metadata },
      { ...finished, metadata: { [progressKey]: progress } },
      { ...finished, status: "running" },
      { ...finished, updatedAt: ask.at },
      { ...finished, pendingPermissions: [permission()] },
    ]) {
      refresh.mockResolvedValue({ agent: current });
      expect(await archiveFinished(card, handle)).toBe(false);
    }
    refresh.mockResolvedValue({ agent: finished });
    expect(await archiveFinished(card, handle)).toBe(true);
    expect(archive).toHaveBeenCalledOnce();
  });
  it("separates late reports, inactive PRs and quota failures from human decisions", () => {
    expect(overdue(progress, now)).toBe(true);
    expect(overdue({ ...progress, dueAt: new Date(now + 1).toISOString() }, now)).toBe(false);
    expect(overdue({ ...progress, stage: "merged" }, now)).toBe(false);
    const lateReport = { ...progress, at: new Date(Date.now() - 3600000).toISOString() };
    const [late] = cardsForAgent(agent({ metadata: { [progressKey]: lateReport } }), location);
    expect(late.progress).toEqual(lateReport);
    expect(decisions([late])).toEqual([]);
    expect(limitFailure({ ...late, error: "You've hit your 5-hour limit" })).toBe(true);
    expect(quietReady(pr, now)).toBe(true);
    expect(quietReady({ ...pr, status: "closed" }, now)).toBe(false);
    expect(quietReady({ ...pr, updatedAt: undefined }, now)).toBe(false);
  });
  it("groups related workers by parent, workspace and verified branch across workspace IDs", () => {
    const w = {
      ...location,
      workspaceId: "w",
      agentId: "a",
      title: "Agent",
      running: true,
      parent: null,
      branch: "fix",
      progress,
    };
    const workers = [
      w,
      { ...w, workspaceId: "w2", agentId: "b", parent: "a" },
      { ...w, agentId: "c", workspaceId: "w3" },
      { ...w, agentId: "d", workspaceId: "w4" },
    ];
    const { projects } = buildQueue([], workers, [], [], null, null, true);
    const linked = {
      ...pr,
      targets: ["w2", "w3"].map((workspaceId) => ({
        workspaceId,
        workspaceName: "Shop",
        expectedBranch: "fix",
      })),
    };
    expect(groupsFor(projects[0], [linked], []).map((g) => g.members.length)).toEqual([3, 1]);
    expect(groupsFor(projects[0], [{ ...linked, hostId: "other" }], [])).toHaveLength(3);
    expect(outcomes(workers, now)).toHaveLength(4);
    expect(outcomes(workers, now + 86400000)).toHaveLength(0);
  });
  it("wakes revised requests and changed PRs, and never snoozes permissions", () => {
    const [approval] = cardsForAgent(agent({ pendingPermissions: [permission()] }), location);
    const row = { key: "a", agent: approval };
    expect(resting(row, snooze(row, "tomorrow"), Date.now())).toBe(false);
    const [question] = cardsForAgent(example, location);
    const q = { key: question.key, agent: question };
    const later = snooze(q, "tomorrow");
    expect(resting(q, later, Date.now())).toBe(true);
    expect(
      resting(
        { ...q, agent: { ...question, ask: { ...ask, options: ["New", "Other"] } } },
        later,
        Date.now(),
      ),
    ).toBe(false);
    const p = { key: "p", pr: { ...pr, status: "checking" as const } };
    const entry = snooze(p, "changed");
    expect(resting(p, entry, Date.now())).toBe(true);
    expect(resting({ ...p, pr: { ...p.pr, head: "new" } }, entry, Date.now())).toBe(false);
    expect(resting({ key: "p", pr }, snooze(p, "checks"), Date.now())).toBe(false);
    expect(resting(p, entry, entry.until)).toBe(false);
  });
});
