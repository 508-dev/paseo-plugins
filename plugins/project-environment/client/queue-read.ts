import { useEffect, useState, useSyncExternalStore, useCallback } from "react";
import { useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";

// Timeline and footer observe the same query. A late observer should inherit
// elapsed time, even when another poll has already started.
const failedSince = new WeakMap<object, number>();
// Observe the existing workspace polls without starting more RPCs or retaining their data.
export function useQueueWarning(hostId: string, workspaceId: string) {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        const [key, host, workspace] = event.query.queryKey;
        if (
          host === hostId &&
          workspace === workspaceId &&
          (key === "environment-approvals" || key === "environment-proposals")
        )
          notify();
      }),
    [cache, hostId, workspaceId],
  );
  const snapshot = useCallback(() => {
    let earliest: number | undefined;
    for (const key of ["environment-approvals", "environment-proposals"]) {
      const shared = cache.find({ queryKey: [key, hostId, workspaceId] });
      const since = shared && failedSince.get(shared);
      if (since !== undefined && (earliest === undefined || since < earliest)) earliest = since;
    }
    return earliest;
  }, [cache, hostId, workspaceId]);
  const since = useSyncExternalStore(subscribe, snapshot, snapshot);
  return useElapsed(since, 10000);
}
function useElapsed(since: number | undefined, delay: number) {
  const [elapsed, setElapsed] = useState<number>();
  useEffect(() => {
    if (since === undefined) return;
    const timer = setTimeout(() => setElapsed(since), Math.max(0, since + delay - Date.now()));
    return () => clearTimeout(timer);
  }, [since, delay]);
  return since !== undefined && (elapsed === since || Date.now() >= since + delay);
}
export function useQueueRead<T>({
  queryKey,
  queryFn,
  refetchInterval,
}: Pick<UseQueryOptions<T>, "queryKey" | "refetchInterval"> & { queryFn: () => Promise<T> }) {
  const cache = useQueryClient().getQueryCache();
  const query = useQuery<T>({
    queryKey,
    refetchInterval,
    notifyOnChangeProps: "all",
    gcTime: 0,
    retry: 1,
    retryDelay: 250,
    queryFn: async ({ signal }) => {
      const shared = cache.find({ queryKey });
      try {
        const result = await queryFn();
        if (shared && !signal.aborted) failedSince.delete(shared);
        return result;
      } catch (error) {
        if (shared && !signal.aborted && !failedSince.has(shared))
          failedSince.set(shared, Date.now());
        throw error;
      }
    },
  });
  const shared = cache.find({ queryKey });
  const since = shared && failedSince.get(shared);
  return {
    query,
    failing: since !== undefined,
    showWarning: useElapsed(since, 1000),
  };
}
