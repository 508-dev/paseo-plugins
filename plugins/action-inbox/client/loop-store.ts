import type { Step } from "./queue";

interface Snapshot {
  steps: Step[];
  at?: number;
  stale: boolean;
  failed: boolean;
}

// One poll per selected workspace, even when both sidebar and screen are mounted.
export function createLoopStore(load: () => Promise<Step[]>) {
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = { steps: [], stale: true, failed: false };
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: symbol | undefined;
  function publish(value: Snapshot) {
    snapshot = value;
    listeners.forEach((listener) => listener());
  }
  async function refresh() {
    if (!listeners.size || pending) return;
    const request = (pending = Symbol());
    try {
      const steps = await load();
      if (request === pending) publish({ steps, at: Date.now(), stale: false, failed: false });
    } catch {
      if (request === pending) publish({ ...snapshot, stale: true, failed: true });
    } finally {
      if (request === pending) pending = undefined;
    }
  }
  return {
    refresh,
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        void refresh();
        timer = setInterval(() => void refresh(), 20000);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          pending = undefined;
          clearInterval(timer);
          snapshot = { ...snapshot, stale: true, failed: false };
        }
      };
    },
  };
}
