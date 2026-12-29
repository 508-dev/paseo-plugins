import { describe, describeReads, queryRead, summarize } from "./server/reads.js";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { WatchStore } from "./server/state.js";
import { Watcher } from "./server/watcher.js";
import { createPullRequestReader } from "./server/read-cache.js";
import {
  addWatch,
  addWorkspaceWatch,
  discoverWorkspace,
  listWatches,
  removeWatch,
  resumeWatch,
  resolveUncertain,
} from "./shared/contracts.js";
import { discoverPullRequests, readBranch } from "./server/discovery.js";
import { createInboxReader, startInboxBridge } from "./server/inbox.js";
import {
  workspaceDirectory,
  validateWorkspaceWatch,
  workspaceWatchAccess,
} from "./server/workspace.js";

export default function contribute(server: PluginServerContext) {
  const readSnapshot = createPullRequestReader();
  const watcher = new Watcher(new WatchStore(), readSnapshot);
  const ready = watcher.start();
  // The authenticated bridge and timer outlive RPCs. Modern handler clients
  // expire on return. Only legacy daemons lack the plugin service client.
  const service = (server as PluginServerContext & { paseo?: PaseoApi }).paseo;
  if (service) watcher.attachPaseo(service);
  let inboxPaseo: PaseoApi | null = service ?? null;
  const stopInboxBridge = startInboxBridge(
    () => inboxPaseo,
    watcher,
    ready,
    undefined,
    createInboxReader(readSnapshot),
  );
  // Observe startup immediately; RPC handlers still await the original rejection.
  void ready.catch(() =>
    console.error("PR watcher could not load its state file. Restore it and reload the plugin."),
  );

  server.handle(describeReads, describe);
  server.handle(queryRead, async ({ id, input }) => {
    await ready;
    return { id, data: summarize(watcher.list(), input.workspaceId) };
  });

  server.handle(addWatch, async ({ agentId, pullRequest }, { paseo }) => {
    await ready;
    if (!service) watcher.attachPaseo(paseo);
    const watch = await watcher.add(agentId, pullRequest);
    return { watch };
  });
  server.handle(discoverWorkspace, async ({ workspaceId }, { paseo }) => {
    const cwd = await workspaceDirectory(paseo, workspaceId);
    const branch = await readBranch(cwd);
    try {
      return { ...(await discoverPullRequests(cwd)), error: null };
    } catch {
      return {
        branch,
        pullRequests: [],
        error: "Could not detect pull requests. Check gh access, retry, or enter a GitHub PR URL.",
      };
    }
  });
  server.handle(addWorkspaceWatch, async (input, { paseo }) => {
    await ready;
    await validateWorkspaceWatch(input, workspaceWatchAccess(paseo));
    if (!service) watcher.attachPaseo(paseo);
    return {
      watch: await watcher.add(input.agentId, input.pullRequest, {
        workspaceId: input.workspaceId,
      }),
    };
  });
  server.handle(listWatches, async (_input, { paseo }) => {
    await ready;
    if (!service) {
      inboxPaseo = paseo;
      watcher.attachPaseo(paseo);
    }
    return { watches: watcher.list() };
  });
  server.handle(resumeWatch, async ({ id }, { paseo }) => {
    await ready;
    if (!service) watcher.attachPaseo(paseo);
    return { watch: await watcher.resume(id) };
  });
  server.handle(removeWatch, async ({ id }, { paseo }) => {
    await ready;
    if (!service) watcher.attachPaseo(paseo);
    await watcher.remove(id);
    return {};
  });
  server.handle(resolveUncertain, async ({ id, action }, { paseo }) => {
    await ready;
    if (!service) watcher.attachPaseo(paseo);
    await watcher.resolveUncertain(id, action, paseo);
    return {};
  });

  return async () => {
    watcher.stop();
    await stopInboxBridge();
  };
}
