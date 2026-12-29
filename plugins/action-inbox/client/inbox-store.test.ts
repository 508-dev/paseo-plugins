import { expect, it, vi } from "vitest";
import { createInboxStore, type LoadHost } from "./inbox-store";
import type { InboxCard } from "../shared/inbox-model";

const alpha = { serverId: "alpha", label: "Alpha", status: "online" as const };
const bravo = { serverId: "bravo", label: "Bravo", status: "online" as const };
const empty = { cards: [], truncated: false };
const decision: InboxCard = {
  key: "alpha:agent:decision",
  hostId: "alpha",
  hostLabel: "Alpha",
  agentId: "agent",
  workspaceId: "workspace",
  workspaceName: "Workspace",
  projectName: "Project",
  projectKey: "project",
  agentTitle: "Agent",
  isSubagent: false,
  kind: "approval",
  updatedAt: "2026-01-01T00:00:00Z",
  agentUpdatedAt: "2026-01-01T00:00:00Z",
  activeTurnId: undefined,
  error: null,
  permission: null,
};

it("rereads only the reporting host and coalesces events during an in-flight read", async () => {
  let invalidate!: () => void;
  let finishRead!: (result: Awaited<ReturnType<LoadHost>>) => void;
  const load = vi.fn<LoadHost>().mockResolvedValue(empty);
  const stop = vi.fn();
  const watch = vi.fn((id: string, notify: () => void) => {
    if (id === alpha.serverId) invalidate = notify;
    return stop;
  });
  const store = createInboxStore(load, watch);
  const sidebar = store.retain([alpha, bravo]);
  const screen = store.retain([alpha, bravo]);
  try {
    await store.refresh();
    expect(watch).toHaveBeenCalledTimes(2);
    load
      .mockImplementationOnce(() => new Promise((resolve) => (finishRead = resolve)))
      .mockResolvedValueOnce({ ...empty, cards: [decision] });
    invalidate();
    invalidate();
    invalidate();
    finishRead(empty);
    await vi.waitFor(() => expect(store.getSnapshot().cards).toEqual([decision]));
    expect(load.mock.calls.map(([host]) => host.serverId)).toEqual([
      "alpha",
      "bravo",
      "alpha",
      "alpha",
    ]);
  } finally {
    sidebar();
    screen();
  }
  expect(stop).toHaveBeenCalledTimes(2);
});

it("publishes completed reads and releases refresh callers during repeated invalidations", async () => {
  let invalidate!: () => void;
  let finish!: (result: Awaited<ReturnType<LoadHost>>) => void;
  const load = vi.fn<LoadHost>(() => new Promise((resolve) => (finish = resolve)));
  const store = createInboxStore(load, (_id, notify) => {
    invalidate = notify;
    return undefined;
  });
  const release = store.retain([alpha]);
  try {
    const refresh = store.refresh(true);
    invalidate();
    finish({ ...empty, cards: [decision] });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(store.getSnapshot()).toMatchObject({ cards: [decision], refreshing: true });
    await refresh;

    invalidate();
    finish(empty);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(4));
    expect(store.getSnapshot()).toMatchObject({ cards: [], refreshing: true });

    finish(empty);
    await store.refresh();
    expect(store.getSnapshot().refreshing).toBe(false);
  } finally {
    release();
  }
});

it("recreates only the disconnected host's observation and ignores the retired callback", async () => {
  const invalidate = new Map<string, () => void>();
  const stop = vi.fn();
  const load = vi.fn<LoadHost>().mockResolvedValue(empty);
  const store = createInboxStore(load, (id, notify) => {
    invalidate.set(id, notify);
    return () => stop(id);
  });
  const online = store.retain([alpha, bravo]);
  const notifyBeforeDisconnect = invalidate.get("alpha")!;
  const offline = store.retain([{ ...alpha, status: "offline" }, bravo]);
  const reconnected = store.retain([alpha, bravo]);
  try {
    await store.refresh();
    expect(stop.mock.calls).toEqual([["alpha"]]);
    load.mockClear();
    notifyBeforeDisconnect();
    expect(load).not.toHaveBeenCalled();
    invalidate.get("alpha")!();
    await vi.waitFor(() => expect(store.getSnapshot().refreshing).toBe(false));
    expect(load.mock.calls).toEqual([[alpha]]);
  } finally {
    online();
    offline();
    reconnected();
  }
});

it("retains disconnected decisions as read-only until a successful reconnect", async () => {
  const load = vi.fn<LoadHost>().mockResolvedValue({ ...empty, cards: [decision] });
  const store = createInboxStore(load);
  const first = store.retain([alpha]);
  await store.refresh();
  const offline = store.retain([{ ...alpha, status: "offline" }]);
  expect(store.getSnapshot().stale.has(alpha.serverId)).toBe(true);
  expect(store.getSnapshot().cards).toEqual([decision]);
  load.mockRejectedValueOnce(new Error("offline"));
  const second = store.retain([alpha]);
  await store.refresh();
  expect(store.getSnapshot().stale.has(alpha.serverId)).toBe(true);
  expect(store.getSnapshot().cards).toEqual([decision]);
  load.mockResolvedValue(empty);
  await store.refreshHost(alpha.serverId);
  expect(store.getSnapshot().stale.size).toBe(0);
  expect(store.getSnapshot().cards).toEqual([]);
  first();
  offline();
  second();
});
