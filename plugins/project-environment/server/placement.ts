import { realpath } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { WorkspaceReference } from "./catalogue";
import { directoryId, projectScope, type ProjectScope } from "./store";

export function managedId(
  directory: string,
  home = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo"),
) {
  const id = path.relative(path.join(home, "workspaces"), directory).split(path.sep)[0];
  return /^wks_[a-f0-9]{16}$/.test(id) ? id : undefined;
}

type Placement = Pick<
  WorkspaceReference,
  "id" | "workspaceDirectory" | "projectId" | "projectRootPath"
>;

// Assigning a managed workspace changes its placement without moving its directory.
// Never infer placement from an untrusted request or discover a parent Git checkout.
export async function placedScope(
  workspace: Placement,
  home?: string,
  cwd = workspace.workspaceDirectory,
): Promise<ProjectScope> {
  const root = workspace.workspaceDirectory;
  if (managedId(root, home) !== workspace.id) return projectScope(root);
  const canonical = await realpath(root);
  const directory = await realpath(cwd);
  if (
    path.basename(canonical) !== workspace.id ||
    managedId(canonical, home) !== workspace.id ||
    (directory !== canonical && !directory.startsWith(canonical + path.sep))
  )
    throw new Error("Managed workspace directory changed");
  let id = directoryId(canonical);
  let projectDirectory: string | undefined;
  if (workspace.projectId != null) {
    if (!workspace.projectRootPath) throw new Error("Assigned project is unavailable");
    const defaults = await projectScope(workspace.projectRootPath);
    id = defaults.id;
    projectDirectory = defaults.cwd;
  }
  return { id, cwd: directory, managedRoot: canonical, projectDirectory };
}

export async function refreshPlacement(
  scope: ProjectScope,
  lookup: (id: string) => Promise<Placement | null>,
  home?: string,
) {
  const id = managedId(scope.cwd, home);
  if (!id) return scope;
  const workspace = await lookup(id);
  if (!workspace || workspace.id !== id || managedId(workspace.workspaceDirectory, home) !== id)
    throw new Error("Workspace is unavailable");
  return placedScope(workspace, home, scope.cwd);
}
