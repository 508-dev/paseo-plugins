import type { RpcOutput } from "@getpaseo/plugin";
import type { InboxPullRequest, listPullRequests } from "../shared/pull-requests";
import {
  replacePullRequestPage,
  updatePagedPullRequests,
  type PullRequestPages,
} from "../shared/pull-request-pages";

type List = (
  hostId: string,
  cursor?: string,
  refresh?: "background" | "force",
) => Promise<RpcOutput<typeof listPullRequests>>;
export type HostPageState = { pages: PullRequestPages; loading: boolean; error: string };

export function createHostPrFeed(list: List) {
  let snapshot = new Map<string, HostPageState>();
  const versions = new Map<string, symbol>();
  const listeners = new Set<() => void>();
  const queue: (() => Promise<void>)[] = [];
  let active = 0;

  function setState(id: string, state: HostPageState) {
    snapshot = new Map(snapshot).set(id, state);
  }
  function publish() {
    for (const notify of listeners) notify();
  }
  function drain() {
    while (active < 3 && queue.length) {
      const run = queue.shift()!;
      active++;
      void run().finally(() => {
        active--;
        drain();
      });
    }
  }
  function refresh(hostId: string, cursor?: string, force = false) {
    const state = snapshot.get(hostId);
    if (!state || state.loading) return;
    const token = Symbol();
    versions.set(hostId, token);
    setState(hostId, { ...state, loading: true, error: "" });
    publish();
    queue.push(async () => {
      const current = () => versions.get(hostId) === token;
      const apply = (properties: Partial<HostPageState>) => {
        if (!current()) return;
        setState(hostId, { ...snapshot.get(hostId)!, ...properties });
        publish();
      };
      try {
        if (!current()) return;
        let page = await list(hostId, cursor, force ? "force" : undefined);
        if (!current()) return;
        apply({ pages: replacePullRequestPage(state.pages, cursor, page) });
        if (page.stale) {
          page = await list(hostId, cursor, "background");
          apply({ pages: replacePullRequestPage(state.pages, cursor, page) });
        }
      } catch (error) {
        apply({ error: error instanceof Error ? error.message : String(error) });
      } finally {
        apply({ loading: false });
      }
    });
    drain();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    setHosts(ids: readonly string[]) {
      let removed = false;
      for (const id of snapshot.keys()) {
        if (ids.includes(id)) continue;
        versions.delete(id);
        if (!removed) snapshot = new Map(snapshot);
        snapshot.delete(id);
        removed = true;
      }
      if (removed) publish();
      for (const id of ids) {
        if (snapshot.has(id)) continue;
        setState(id, { pages: new Map(), loading: false, error: "" });
        refresh(id);
      }
    },
    refresh,
    update(hostId: string, update: (pr: InboxPullRequest) => InboxPullRequest) {
      const state = snapshot.get(hostId);
      if (!state) return;
      versions.delete(hostId);
      setState(hostId, {
        ...state,
        loading: false,
        pages: updatePagedPullRequests(state.pages, update),
      });
      publish();
    },
  };
}
