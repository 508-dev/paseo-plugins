import type { PluginHostSummary } from "@getpaseo/plugin/client";
import { sortCards, type InboxCard } from "../shared/inbox-model";

export interface InboxSnapshot {
  cards: InboxCard[];
  errors: { hostId: string; host: string; detail: string }[];
  truncatedHosts: string[];
  loading: boolean;
  refreshing: boolean;
}

export type LoadHost = (
  host: PluginHostSummary,
) => Promise<{ cards: InboxCard[]; truncated: boolean }>;

type WatchHost = (hostId: string, invalidate: () => void) => (() => void) | undefined;

type HostFeed = {
  host: PluginHostSummary;
  result?: PromiseSettledResult<Awaited<ReturnType<LoadHost>>>;
  pending?: Promise<void>;
  revision?: symbol;
  invalidated: boolean;
  unwatch?: () => void;
};

/** One set of host observations and one fallback poll shared by the badge and screen. */
export function createInboxStore(loadHost: LoadHost, watchHost?: WatchHost) {
  let snapshot: InboxSnapshot = {
    cards: [],
    errors: [],
    truncatedHosts: [],
    loading: true,
    refreshing: false,
  };
  const feeds = new Map<string, HostFeed>();
  const listeners = new Set<() => void>();
  let consumers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function publish() {
    const next: InboxSnapshot = {
      cards: [],
      errors: [],
      truncatedHosts: [],
      loading: false,
      refreshing: false,
    };
    for (const { host, result, pending } of feeds.values()) {
      next.loading ||= !result;
      next.refreshing ||= Boolean(pending);
      if (result?.status === "rejected") {
        next.errors.push({
          hostId: host.serverId,
          host: host.label,
          detail: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      } else if (result) {
        next.cards.push(...result.value.cards);
        if (result.value.truncated) next.truncatedHosts.push(host.label);
      }
    }
    next.cards = sortCards(next.cards);
    snapshot = next;
    listeners.forEach((listener) => listener());
  }

  function refreshHost(feed: HostFeed, mode: "poll" | "event" | "force" = "poll") {
    const retained = () => feeds.get(feed.host.serverId) === feed;
    if (!retained()) return;
    if (feed.pending && mode !== "force") {
      if (mode === "event") feed.invalidated = true;
      return feed.pending;
    }

    const revision = Symbol();
    feed.revision = revision;
    feed.invalidated = false;
    const task = (async () => {
      const request = (async () => loadHost(feed.host))();
      const [result] = await Promise.allSettled([request]);
      if (!retained() || feed.revision !== revision) return;
      const reread = feed.invalidated;
      feed.result = result;
      feed.pending = undefined;
      publish();
      // A decision may have arrived after the read took its snapshot.
      // Let callers finish while a follow-up reconciles that decision.
      if (reread && feed.revision === revision) void refreshHost(feed, "event");
    })();
    feed.pending = task;
    publish();
    return task;
  }

  async function refresh(force = false) {
    await Promise.all(
      [...feeds.values()].map((feed) => refreshHost(feed, force ? "force" : "poll")),
    );
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    retain(hosts: readonly PluginHostSummary[]) {
      consumers += 1;
      const online = hosts.filter((host) => host.status === "online");
      let changed = false;
      for (const [id, feed] of feeds) {
        if (online.some((host) => host.serverId === id && host.label === feed.host.label)) continue;
        feeds.delete(id);
        feed.unwatch?.();
        changed = true;
      }
      for (const host of online) {
        if (feeds.has(host.serverId)) continue;
        const feed: HostFeed = { host, invalidated: false };
        feeds.set(host.serverId, feed);
        feed.unwatch = watchHost?.(host.serverId, () => void refreshHost(feed, "event"));
        void refreshHost(feed);
      }
      if (changed || !feeds.size) publish();
      timer ??= setInterval(() => void refresh(), 20_000);
      return () => {
        consumers -= 1;
        if (consumers === 0) {
          clearInterval(timer);
          timer = undefined;
          const stopped = [...feeds.values()];
          feeds.clear();
          for (const feed of stopped) feed.unwatch?.();
        }
      };
    },
  };
}
