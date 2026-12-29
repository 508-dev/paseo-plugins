import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { expect, it, vi } from "vitest";
import contribute from "../index.server.js";
import { listWatches } from "../shared/contracts.js";
import { Watcher } from "./watcher.js";

it.each([true, false])(
  "keeps the bridge usable after watch.list returns (service client %s)",
  async (modern) => {
    const directory = await mkdtemp(join(tmpdir(), "watcher-test-"));
    vi.stubEnv("PASEO_HOME", directory);
    vi.stubEnv("PASEO_PR_WATCHER_STATE_FILE", join(directory, "state.json"));
    const list = vi.fn(async () => ({ entries: [], pageInfo: { nextCursor: null } }));
    const service = { workspaces: { list } };
    const expired = vi.fn(() => {
      throw new Error("expired handler");
    });
    const handlers = new Map();
    const attach = vi.spyOn(Watcher.prototype, "attachPaseo");
    const stop = contribute({
      paseo: modern ? service : undefined,
      handle: (rpc: unknown, handler: unknown) => handlers.set(rpc, handler),
    } as unknown as PluginServerContext);
    try {
      await handlers.get(listWatches)(
        {},
        { paseo: modern ? { workspaces: { list: expired } } : service },
      );
      const { port, token } = JSON.parse(
        await vi.waitFor(() =>
          readFile(join(directory, "plugins", "pr-watcher-inbox-v1.json"), "utf8"),
        ),
      );
      const response = await fetch(`http://127.0.0.1:${port}/v1`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ operation: "list" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ pullRequests: [] });
      expect(list).toHaveBeenCalledOnce();
      expect(expired).not.toHaveBeenCalled();
      expect(attach).toHaveBeenCalledExactlyOnceWith(service);
    } finally {
      await stop();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
