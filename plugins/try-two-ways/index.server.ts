import type { PluginServerContribution } from "@getpaseo/plugin/server";
import { diff, snapshot } from "./shared/comparison";
import { readDiff, readSnapshot } from "./server/git";

const contribute: PluginServerContribution = (server) => {
  server.handle(snapshot, async ({ workspaceId }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace?.workspaceDirectory) throw new Error("The workspace directory is unavailable.");
    return readSnapshot(workspace.workspaceDirectory);
  });
  server.handle(diff, async ({ workspaceId, base }, { paseo }) => {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace?.workspaceDirectory) throw new Error("The workspace directory is unavailable.");
    return readDiff(workspace.workspaceDirectory, base);
  });
  return () => {};
};

export default contribute;
