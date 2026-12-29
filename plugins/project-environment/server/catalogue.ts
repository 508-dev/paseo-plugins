import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { managedId, placedScope } from "./placement";
import path from "node:path";
import type { CatalogueProject } from "../shared/environment";
import { EnvironmentStore, projectScope, workspaceScope, type ProjectScope } from "./store";

// Git installs omit dev dependencies, and the plugin compiler resolves type imports too.
// Derive SDK shapes through the host-provided server contract instead of @getpaseo/client.
type PaseoApi = PluginHandlerContext["paseo"];
type PaseoProject = Awaited<ReturnType<PaseoApi["projects"]["list"]>>["projects"][number];
type PaseoWorkspace = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];

export type ProjectReference = Pick<
  PaseoProject,
  "projectId" | "projectDisplayName" | "projectRootPath"
>;
export type WorkspaceReference = Pick<PaseoWorkspace, "id" | "name" | "workspaceDirectory"> & {
  projectId: string | null;
  projectDisplayName: string | null;
  projectRootPath: string | null;
};
// Keep directory identities only. Never reuse them to authorize a write or return
// a catalogue to the caller. Fresh scans replace the previous bounded snapshot.
export class PreviewDirectories {
  entries = new Map<
    string,
    { project: ProjectScope; local?: Awaited<ReturnType<typeof workspaceScope>> }
  >();
  expires = 0;
}
interface CatalogueOptions {
  directoriesForPreview?: PreviewDirectories;
  reuseDirectories?: boolean;
  store: EnvironmentStore;
  projects: ProjectReference[];
  workspaces: WorkspaceReference[];
  bindings: ProjectScope[];
  home?: string;
  preview?: boolean;
  resolveScope?: typeof projectScope;
}
interface Location {
  directory: string;
  name: string;
  root: string;
  workspace: CatalogueProject["workspaces"][number] | null;
}

export async function readWorkspaceDirectory(paseo: PaseoApi): Promise<WorkspaceReference[]> {
  const entries: WorkspaceReference[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({
      includeBackground: true,
      page: { limit: 200, cursor },
    });
    entries.push(...page.entries);
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return entries;
}

export async function buildVariableCatalogue({
  store,
  projects,
  workspaces,
  bindings,
  home,
  preview = false,
  directoriesForPreview,
  reuseDirectories = false,
  resolveScope = projectScope,
}: CatalogueOptions) {
  const saved = await store.catalogue();
  const scan = new PreviewDirectories();
  const cached =
    preview &&
    reuseDirectories &&
    directoriesForPreview &&
    directoriesForPreview.expires > Date.now()
      ? directoriesForPreview.entries
      : undefined;
  const locations: Location[] = projects.map((project) => ({
    directory: project.projectRootPath,
    root: project.projectRootPath,
    name: project.projectDisplayName,
    workspace: null,
  }));
  for (const workspace of workspaces) {
    locations.push({
      directory: workspace.workspaceDirectory,
      root: workspace.projectRootPath ?? workspace.workspaceDirectory,
      name: workspace.projectDisplayName ?? workspace.name,
      workspace: {
        id: workspace.id,
        name: workspace.name,
        directory: workspace.workspaceDirectory,
        variables: [],
      },
    });
  }
  const resolved = new Map<string, ProjectScope | null>();
  const workspaceDirectories = new Map(workspaces.map((w) => [w.workspaceDirectory, w]));
  const localVariables = new Map<string, CatalogueProject["variables"]>();
  const directories = [...new Set(locations.map((location) => location.directory))];
  // Limit Git subprocesses while resolving worktree ownership, once per directory.
  for (let offset = 0; offset < directories.length; offset += 8) {
    await Promise.all(
      directories.slice(offset, offset + 8).map(async (directory) => {
        const w = workspaceDirectories.get(directory);
        const key = JSON.stringify([directory, w?.id, w?.projectId, w?.projectRootPath]);
        const known = cached?.get(key);
        let scope: ProjectScope;
        try {
          scope =
            known?.project ??
            (w && managedId(directory, home) === w.id
              ? await placedScope(w, home)
              : await resolveScope(directory));
        } catch {
          resolved.set(directory, null);
          return;
        }
        resolved.set(directory, scope);
        const local = w ? (known?.local ?? (await workspaceScope(scope))) : undefined;
        scan.entries.set(key, { project: scope, local });
        if (local) {
          const variables = await store.read(local);
          localVariables.set(
            directory,
            variables.map(
              ({ name, description, proxyUrl, proxyMethod, requests, askFirst, linked }) => ({
                linked,
                askFirst,
                name,
                description,
                proxyUrl,
                proxyMethod,
                requests,
              }),
            ),
          );
        }
      }),
    );
  }
  if (directoriesForPreview && !cached) {
    directoriesForPreview.entries = scan.entries;
    directoriesForPreview.expires = Date.now() + 60_000;
  }
  const savedScopeIds = new Set(saved.map(({ scopeId }) => scopeId));
  if (preview)
    for (const scope of resolved.values()) {
      if (scope && !savedScopeIds.has(scope.id)) {
        saved.push({ scopeId: scope.id, directory: null, variables: [] });
        savedScopeIds.add(scope.id);
      }
    }
  for (const [directory, variables] of localVariables) {
    const scope = resolved.get(directory);
    if (!variables.length || !scope || savedScopeIds.has(scope.id)) continue;
    saved.push({ scopeId: scope.id, directory: null, variables: [] });
    savedScopeIds.add(scope.id);
  }
  const result: CatalogueProject[] = saved.map((entry) => {
    const matches = locations.filter(
      (location) => resolved.get(location.directory)?.id === entry.scopeId,
    );
    const binding = bindings.find((scope) => scope.id === entry.scopeId);
    const directory = matches[0]?.root ?? entry.directory ?? binding?.cwd ?? null;
    const name =
      matches[0]?.name ?? (directory ? path.basename(directory) : "Unidentified project");
    const uniqueWorkspaces = new Map<string, CatalogueProject["workspaces"][number]>();
    for (const location of matches) {
      if (location.workspace) {
        uniqueWorkspaces.set(location.workspace.id, {
          ...location.workspace,
          variables: localVariables.get(location.directory) ?? [],
        });
      }
    }
    const availableWorkspaces = [...uniqueWorkspaces.values()].toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
    return {
      scopeId: entry.scopeId,
      name,
      directory,
      workspaces: availableWorkspaces,
      variables: entry.variables,
    };
  });
  const unavailableDirectories = [...resolved.values()].filter((scope) => scope === null).length;
  return {
    projects: result.toSorted(
      (a, b) => a.name.localeCompare(b.name) || a.scopeId.localeCompare(b.scopeId),
    ),
    unavailableDirectories,
  };
}
