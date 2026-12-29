import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";

// Timeline and footer observe the same query. A late observer should inherit
// elapsed time, even when another poll has already started.
const failedSince = new WeakMap<object, number>();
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
  const [elapsed, setElapsed] = useState<number>();
  useEffect(() => {
    if (since === undefined) return;
    const remaining = since + 1000 - Date.now();

    const timer = setTimeout(() => setElapsed(since), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [since]);

  return {
    query,
    failing: since !== undefined,
    showWarning: since !== undefined && (elapsed === since || Date.now() >= since + 1000),
  };
}
