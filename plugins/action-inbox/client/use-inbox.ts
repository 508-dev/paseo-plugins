import { reports } from "../shared/oversight";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import { inboxPreferences } from "../shared/preferences";
import { readSteps, type Worker } from "./queue";
import { createLoopStore } from "./loop-store";
import { useMemo, useCallback, useEffect, useSyncExternalStore } from "react";
import {
  useSettings,
  getPaseoClient,
  useHosts,
  type PluginHostSummary,
} from "@getpaseo/plugin/client";
import { cardsForAgent, type InboxCard } from "../shared/inbox-model";
import { createProgressStore, progressFromPage } from "./inbox-progress";
import { createInboxStore } from "./inbox-store";

async function loadHost(host: PluginHostSummary) {
  const paseo = getPaseoClient(host.serverId);
  const cards = [];
  const workers: Worker[] = [];
  let cursor: string | undefined;
  let pageCount = 0;
  do {
    const result = await paseo.agents.list({
      scope: "active",
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const entry of result.entries) {
      const { agent, project } = entry;
      const parent = getParentAddressFromLabels(agent.labels, host.serverId);
      if (agent.archivedAt || agent.background) continue;
      workers.push({
        hostId: host.serverId,
        hostLabel: host.label,
        projectName: project.projectName,
        projectKey: JSON.stringify([host.serverId, project.projectKey]),
        agentId: agent.id,
        workspaceId: agent.workspaceId ?? null,
        parent: parent?.serverId === host.serverId ? parent.agentId : null,
        title: agent.title || agent.provider,
        workspaceName: project.workspaceName,
        progress: reports(agent).progress,
        branch: project.checkout?.currentBranch,
        running: agent.status === "running",
      });
      cards.push(
        ...cardsForAgent(
          entry.agent,
          {
            hostId: host.serverId,
            hostLabel: host.label,
            projectName: entry.project.projectName,
            projectKey: entry.project.projectKey,
            workspaceName: entry.project.workspaceName,
            branch: entry.project.checkout?.currentBranch,
          },
          true,
        ),
      );
    }
    cursor = result.pageInfo.nextCursor ?? undefined;
    pageCount += 1;
  } while (cursor && pageCount < 5);
  return { cards, workers, truncated: Boolean(cursor) };
}

function watchDecisions(hostId: string, invalidate: () => void) {
  try {
    const observation = getPaseoClient(hostId).observeEvents([
      "agent_permission_request",
      "agent_permission_resolved",
    ]);
    const unsubscribe = observation.subscribe({
      // Reconcile once the observation is established, including after reconnect.
      snapshot: invalidate,
      update(message) {
        if (
          message.type === "agent_permission_request" ||
          message.type === "agent_permission_resolved"
        )
          invalidate();
      },
    });
    void observation.ready.catch(() => {});
    return () => {
      unsubscribe();
      void observation.release().catch(() => {});
    };
  } catch {
    // The shared poll and manual refresh also work when observation is unavailable.
  }
}

const store = createInboxStore(loadHost, watchDecisions);
const progressStore = createProgressStore();

export function useInboxProgress({ hostId, agentId, agentUpdatedAt, activeTurnId }: InboxCard) {
  const key = JSON.stringify([hostId, agentId, agentUpdatedAt, activeTurnId]);
  const subscribe = useCallback(
    (listener: () => void) =>
      progressStore.subscribe(
        key,
        async () => {
          const page = await getPaseoClient(hostId).agents.ref(agentId).timeline.refetch({
            direction: "tail",
            projection: "projected",
            limit: 24,
          });
          return progressFromPage(page, agentUpdatedAt, activeTurnId);
        },
        listener,
      ),
    [key, hostId, agentId, agentUpdatedAt, activeTurnId],
  );
  const snapshot = useCallback(() => progressStore.get(key), [key]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

// A single device preference selects at most one source. Keep only that snapshot.
let selected: { key: string; store: ReturnType<typeof createLoopStore> } | undefined;
function loopFeed(serverId: string, id: string, label: string) {
  const key = JSON.stringify([serverId, id, label]);
  if (selected?.key !== key) {
    selected = {
      key,
      store: createLoopStore(async () => {
        const workspace = await getPaseoClient(serverId).workspaces.ref(id).refresh();
        const value = workspace?.metadata?.pendingHumanActions;
        const steps = value === undefined ? [] : readSteps(value, serverId, label, id);
        if (!steps) throw new Error("Invalid Loop data");
        return steps;
      }),
    };
  }
  return selected.store;
}
const idle = () => () => {};
const empty = () => undefined;
function useSteps(hosts: readonly PluginHostSummary[]) {
  const preferences = useSettings(inboxPreferences);
  const source = preferences.status === "ready" ? preferences.values.loopSource : undefined;
  const host = hosts.find((h) => h.serverId === source?.hostId);
  const id = source?.workspaceId;
  const online = host?.status === "online";
  const label = host?.label;
  const serverId = host?.serverId;
  const feed = useMemo(
    () => (serverId && id && label ? loopFeed(serverId, id, label) : undefined),
    [serverId, id, label],
  );
  const latest = useSyncExternalStore(
    online && feed ? feed.subscribe : idle,
    feed?.snapshot ?? empty,
    empty,
  );
  return {
    steps: latest?.steps ?? [],
    stepsStale: !online || !!latest?.stale,
    stepsAt: latest?.at,
    stepsLoading:
      preferences.status === "loading" || (online && !!feed && !latest?.at && !latest?.failed),
    stepsFailed: (!!source && !host) || (online && !!latest?.failed),
    reloadSteps: () => {
      if (online) void feed?.refresh();
    },
  };
}
export function useInbox() {
  const hosts = useHosts();
  useEffect(() => store.retain(hosts), [hosts]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const stale = new Map(snapshot.stale);
  for (const host of hosts)
    if (host.status !== "online" && !stale.has(host.serverId)) stale.set(host.serverId, Date.now());
  const loop = useSteps(hosts);
  return {
    ...snapshot,
    ...loop,
    stale,
    refreshHost: store.refreshHost,
    hosts,
    refresh: () => {
      progressStore.retryFailed();
      loop.reloadSteps();
      return store.refresh(true);
    },
  };
}
