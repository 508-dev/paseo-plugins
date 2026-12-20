import type { getPaseoClient } from "@getpaseo/plugin/client";

type Client = ReturnType<typeof getPaseoClient>;
type Workspace = Awaited<ReturnType<Client["workspaces"]["list"]>>["entries"][number];

export function repositoryKey(remote?: string | null) {
  if (!remote) return null;
  // Compare repository identity only. Never display or cache remote credentials.
  const scp = /^(?:[^@/:]+@)?([\w.-]+):([^/].*)$/.exec(remote);
  try {
    const url = scp ? new URL(`ssh://${scp[1]}/${scp[2]}`) : new URL(remote);
    if (!["ssh:", "https:", "http:", "git:"].includes(url.protocol) || !url.hostname) return null;
    if (
      (url.protocol === "ssh:" && url.port === "22") ||
      (url.protocol === "git:" && url.port === "9418")
    )
      url.port = "";
    const path = url.pathname.replace(/\/$/, "").replace(/\.git$/, "");
    return path && path !== "/" ? url.host.toLowerCase() + path : null;
  } catch {
    return null;
  }
}

export async function matchingWorkspaces(client: Client, repository: string) {
  const matches: Pick<Workspace, "id" | "name" | "projectDisplayName" | "workspaceDirectory">[] =
    [];
  let cursor: string | undefined;
  do {
    const page = await client.workspaces.list({
      includeBackground: true,
      page: { limit: 200, cursor },
    });
    for (const workspace of page.entries) {
      if (repositoryKey(workspace.gitRuntime?.remoteUrl) !== repository) continue;
      const { id, name, projectDisplayName, workspaceDirectory } = workspace;
      matches.push({ id, name, projectDisplayName, workspaceDirectory });
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return matches;
}
