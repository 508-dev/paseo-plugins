import { createHash, createHmac, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import {
  lstat,
  chmod,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  type CopyStatus,
  proxyRoute,
  variableInput,
  variableName,
  variableMetadata,
} from "../shared/environment";

const execFileAsync = promisify(execFile);
// A plugin version that predates IronProxy must fail closed on a protected record.
const storedProxyVariable = variableMetadata
  .extend({ proxyUrl: proxyRoute, proxyValue: variableInput.shape.value })
  .strict()
  .transform(({ proxyValue, ...metadata }) => ({ ...metadata, value: proxyValue }));
const storedAskVariable = variableMetadata
  .extend({
    askFirst: z.literal(true),
    approvalValue: variableInput.shape.value,
    accessId: z.string().uuid().optional(),
  })
  .strict()
  .transform(({ approvalValue, ...metadata }) => ({ ...metadata, value: approvalValue }));
const exceptions = z.record(variableName, z.string().uuid());
export const hostScope = { id: "host", cwd: "" } as const;
const documentSchema = z.object({
  disabledHost: z.array(variableName).optional(),
  allowedDefaults: exceptions.optional(),
  variables: z.array(z.union([storedProxyVariable, storedAskVariable, variableInput])).max(256),
});
const metadataDocumentSchema = z.object({
  directory: z.string().optional(),
  variables: z.array(variableMetadata).max(256),
});
export interface StoredProjectMetadata {
  scopeId: string;
  directory: string | null;
  variables: z.infer<typeof variableMetadata>[];
}
export type Variable = z.infer<typeof variableInput> & { accessId?: string };
// Keep only change detectors for existing values while an agent proposal awaits review.
export function proposalRevision(variable: Variable | undefined) {
  return variable && createHash("sha256").update(JSON.stringify(variable)).digest("hex");
}
export type ProposalSnapshot = Map<
  string,
  { base?: string; local?: string; host?: string; hostDisabled?: boolean }
>;
export function directoryId(directory: string) {
  return createHash("sha256").update(directory).digest("hex");
}

export interface ProjectScope {
  managedRoot?: string;
  projectDirectory?: string;
  id: string;
  cwd: string;
}

type StorageKey = { id: string; projectScopeId?: string; managedRoot?: string };
type StorageScope = StorageKey & ProjectScope;

export async function projectScope(directory: string): Promise<ProjectScope> {
  const cwd = await realpath(directory);
  let identity = cwd;
  try {
    const result = await execFileAsync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd, timeout: 5000 },
    );
    identity = await realpath(result.stdout.trim());
  } catch (error) {
    // A non-Git directory gets its own scope. Other failures must not silently change scope.
    const notRepository =
      error instanceof Error &&
      "stderr" in error &&
      String(error.stderr).includes("not a git repository");
    if (!notRepository)
      throw new Error("Cannot resolve project environment scope", { cause: error });
  }
  return { id: directoryId(identity), cwd };
}

export async function workspaceScope(project: ProjectScope): Promise<StorageScope> {
  if (project.managedRoot) {
    const id = directoryId(project.managedRoot);
    return { id, projectScopeId: id, cwd: project.managedRoot, managedRoot: project.managedRoot };
  }
  let cwd = project.cwd;
  // Paseo groups directories within a Git checkout into a single workspace.
  // Resolve from the saved command directory so existing agent URLs inherit overrides.
  if (directoryId(cwd) !== project.id) {
    const result = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      timeout: 5000,
    });
    cwd = await realpath(result.stdout.replace(/\r?\n$/, ""));
  }
  return {
    id: directoryId(cwd),
    projectScopeId: project.id,
    cwd,
  };
}

export async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}

export async function privateWrite(file: string, value: unknown): Promise<void> {
  await privateDirectory(path.dirname(file));
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readJson(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    // Parser errors can include stored secret values. Never attach them to an RPC error.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error("Cannot read project environment storage");
  }
}

export class EnvironmentStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}

  private async file(scope: StorageKey) {
    if (!scope.projectScopeId) return path.join(this.directory, `${scope.id}.json`);
    const fileFor = (parent: string) =>
      path.join(this.directory, "workspaces", parent, `${scope.id}.json`);
    const current = fileFor(scope.projectScopeId);
    if (!scope.managedRoot) return current;
    // Existing managed Git workspaces used the checkout's common Git directory.
    // Keep writing the original document, including its access exceptions. Never
    // discover a parent repository outside the managed workspace.
    const exists = async (file: string) => {
      try {
        await lstat(file);
        return true;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
        throw error;
      }
    };
    if (!(await exists(path.join(scope.managedRoot, ".git")))) return current;
    const legacy = fileFor((await projectScope(scope.managedRoot)).id);
    if (legacy === current || !(await exists(legacy))) return current;
    if (await exists(current)) throw new Error("Conflicting workspace variable stores");
    return legacy;
  }

  private async document(scope: StorageKey) {
    const data = await readJson(await this.file(scope));
    if (data === null)
      return {
        variables: [] as Variable[],
        allowedDefaults: {} as Record<string, string>,
        disabledHost: [] as string[],
      };
    const result = documentSchema.safeParse(data);
    if (!result.success) throw new Error("Project environment storage is invalid");
    return {
      variables: result.data.variables,
      disabledHost: result.data.disabledHost ?? [],
      allowedDefaults: result.data.allowedDefaults ?? {},
    };
  }
  async read(scope: StorageKey): Promise<Variable[]> {
    return (await this.document(scope)).variables;
  }

  async readWorkspace(project: ProjectScope) {
    const scope = await workspaceScope(project);
    return this.read(scope);
  }

  async accessSnapshot(project: ProjectScope) {
    const workspace = await workspaceScope(project);
    const [defaults, local, host] = await Promise.all([
      this.read(project),
      this.document(workspace),
      this.read(hostScope),
    ]);
    const disabledHost = local.disabledHost;
    const inheritedHost = host.filter(
      (v) => !disabledHost.includes(v.name) && !defaults.some((d) => d.name === v.name),
    );
    const allowedDefaults: Record<string, string> = {};
    const effective = new Map<string, Variable>();
    for (const v of [...inheritedHost, ...defaults]) {
      if (v.askFirst && !v.proxyUrl && v.accessId && local.allowedDefaults[v.name] === v.accessId) {
        allowedDefaults[v.name] = v.accessId;
        effective.set(v.name, { ...v, askFirst: false });
      } else effective.set(v.name, v);
    }
    for (const v of local.variables) effective.set(v.name, v);
    return {
      workspace,
      host,
      disabledHost,
      defaults,
      overrides: local.variables,
      allowedDefaults,
      effective,
    };
  }

  async readEffective(project: ProjectScope) {
    const { host, defaults, overrides, effective } = await this.accessSnapshot(project);
    return {
      variables: [...effective.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
      secrets: [...host, ...defaults, ...overrides].map(({ value }) => value),
    };
  }

  async allowAlways(
    project: ProjectScope,
    names: string[],
    validate: (effective: Map<string, Variable>) => void,
  ) {
    return this.enqueue(async () => {
      const { workspace, defaults, overrides, allowedDefaults, effective } =
        await this.accessSnapshot(project);
      validate(effective);
      let assignIds = false;
      for (const name of names) {
        const variable = effective.get(name);
        if (!variable?.askFirst || variable.proxyUrl) throw new Error("Access changed");
        if (overrides.includes(variable)) {
          variable.askFirst = false;
          delete variable.accessId;
        } else {
          // Legacy ask-first records need a stable identity before an exception can refer to them.
          if (!variable.accessId) {
            if (!defaults.includes(variable)) throw new Error("Host access changed");
            variable.accessId = randomUUID();
            assignIds = true;
          }
          allowedDefaults[name] = variable.accessId;
          effective.set(name, { ...variable, askFirst: false });
        }
      }
      if (assignIds) await this.write(project, defaults);
      await this.write(workspace, overrides, allowedDefaults);
      return effective;
    });
  }

  async revokeDefault(project: ProjectScope, name: string) {
    return this.enqueue(async () => {
      const { workspace, overrides, allowedDefaults } = await this.accessSnapshot(project);
      delete allowedDefaults[name];
      await this.write(workspace, overrides, allowedDefaults);
    });
  }

  async setHostEnabled(project: ProjectScope, name: string, enabled: boolean) {
    return this.enqueue(async () => {
      const scope = await workspaceScope(project);

      const doc = await this.document(scope);
      const disabled = new Set(doc.disabledHost);
      if (enabled) disabled.delete(name);
      else {
        disabled.add(name);
        const host = (await this.read(hostScope)).find((v) => v.name === name);
        if (host?.accessId && doc.allowedDefaults[name] === host.accessId)
          delete doc.allowedDefaults[name];
      }
      await this.write(scope, doc.variables, doc.allowedDefaults, [...disabled]);
    });
  }

  async addHost(variable: Variable) {
    return this.enqueue(async () => {
      const entries = await this.read(hostScope);
      if (entries.length >= 256 || entries.some((v) => v.name === variable.name))
        throw new Error("Host name unavailable");
      await this.write(hostScope, [
        ...entries,
        { ...variableInput.parse(variable), askFirst: true },
      ]);
    });
  }

  private readonly previewKey = randomUUID();
  async promote(
    source: StorageKey,
    name: string,
    impact: () => Promise<{
      sourceLabel?: string;
      projects: string[];
      conflicts: string[];
      unavailable: number;
    }>,
    confirm?: string,
    overwrite = false,
  ) {
    return this.enqueue(async () => {
      const entries = await this.read(source);
      const variable = entries.find((v) => v.name === name);
      if (!variable || source.id === hostScope.id) throw new Error("Source unavailable");
      const host = await this.read(hostScope);
      const destination = host.find((v) => v.name === name);
      const exists = !!destination;
      const preview = await impact();
      const revision = createHmac("sha256", this.previewKey)
        .update(JSON.stringify([source, variable, preview, destination]))
        .digest("hex");
      if (confirm) {
        if (confirm !== revision || overwrite !== exists || (!exists && host.length >= 256))
          throw new Error("Preview changed");
        const { directory } = z
          .object({ directory: z.string().optional() })
          .parse(await readJson(await this.file(source)));
        await this.write(hostScope, [
          ...host.filter((v) => v !== destination),
          { ...variable, askFirst: true, accessId: undefined },
        ]);
        try {
          await this.write(
            { ...source, cwd: directory },
            entries.filter((v) => v !== variable),
          );
        } catch (error) {
          await this.write(hostScope, host);
          throw error;
        }
      }
      return {
        revision,
        exists,
        current: destination ? variableMetadata.parse(destination) : null,
        incoming: variableMetadata.parse(variable),
        ...preview,
        protected: Boolean(variable.proxyUrl),
      };
    });
  }

  async readValue(scope: StorageKey, name: string): Promise<string> {
    const variable = (await this.read(scope)).find((entry) => entry.name === name);
    if (!variable) throw new Error("The saved variable is no longer available");
    if (variable.proxyUrl) throw new Error("This credential is only available through IronProxy.");
    return variable.value;
  }

  async catalogue(): Promise<StoredProjectMetadata[]> {
    let files: string[];
    try {
      files = await readdir(this.directory);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw new Error("Cannot list saved project variables", { cause: error });
    }
    const entries: StoredProjectMetadata[] = [];
    for (const file of files.toSorted()) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const document = await readJson(path.join(this.directory, file));
      if (document === null) continue;
      // This projection strips values before anything enters the searchable catalogue.
      const parsed = metadataDocumentSchema.safeParse(document);
      if (!parsed.success) throw new Error("Saved variable metadata is invalid");
      if (!parsed.data.variables.length) continue;
      entries.push({
        scopeId: file.slice(0, -5),
        directory: parsed.data.directory ?? null,
        variables: parsed.data.variables,
      });
    }
    return entries;
  }

  async save(scope: StorageScope, variable: Variable): Promise<void> {
    const parsed = variableInput.safeParse(variable);
    if (!parsed.success) throw new Error("Invalid environment variable");
    return this.change(scope, (variables) => {
      const next = variables.filter((entry) => entry.name !== variable.name);
      if (next.length >= 256) throw new Error("A scope can have at most 256 variables");
      const previous = variables.find((entry) => entry.name === variable.name);
      const { description, value } = parsed.data;
      // Existing route policies are changed together through configureProxy.
      const entry = previous ? { ...previous, description, value } : parsed.data;
      return [...next, entry].toSorted((a, b) => a.name.localeCompare(b.name));
    });
  }

  async saveProposal(
    project: ProjectScope,
    scope: "workspace" | "project",
    additions: Variable[],
    snapshot: ProposalSnapshot,
    expiresAt: number,
    workspaceId: string,
  ) {
    return this.enqueue(async () => {
      const { workspace, defaults, overrides, host, disabledHost } =
        await this.accessSnapshot(project);
      const local = scope === "workspace";
      const next = new Map((local ? overrides : defaults).map((v) => [v.name, v]));
      for (const addition of additions) {
        const name = addition.name;
        const find = (list: Variable[]) => list.find((v) => v.name === name);
        const expected = snapshot.get(name);
        if (
          !expected ||
          workspace.id !== workspaceId ||
          proposalRevision(find(defaults)) !== expected.base ||
          proposalRevision(find(host)) !== expected.host ||
          (local &&
            (disabledHost.includes(name) !== !!expected.hostDisabled ||
              proposalRevision(find(overrides)) !== expected.local))
        )
          throw new Error("Destination changed");
        const previous = next.get(name);
        if (
          (
            previous ??
            find(defaults) ??
            (local && disabledHost.includes(name) ? undefined : find(host))
          )?.proxyUrl
        )
          throw new Error("Protected credential");
        // Replacing a project secret must not carry over workspace auto-access exceptions.
        next.set(name, variableInput.parse(addition));
      }
      if (next.size > 256 || expiresAt <= Date.now()) throw new Error("Proposal unavailable");
      await this.write(
        local ? workspace : project,
        [...next.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
      );
    });
  }

  async saveMany(scope: StorageScope, additions: Variable[], overwriteNames: string[]) {
    return this.enqueue(async () => {
      const variables = await this.read(scope);
      const next = new Map(variables.map((variable) => [variable.name, variable]));
      const approved = new Set(overwriteNames);
      const conflicts = additions.filter(({ name }) => next.has(name));
      if (conflicts.length !== approved.size || conflicts.some(({ name }) => !approved.has(name))) {
        return {
          status: "rejected",
          message: "Saved variables changed. Review the current preview before trying again.",
        } as const;
      }
      for (const variable of additions) {
        const existing = next.get(variable.name);
        next.set(variable.name, existing ? { ...existing, value: variable.value } : variable);
      }
      if (next.size > 256) {
        return {
          status: "rejected",
          message: "This scope can have at most 256 variables.",
        } as const;
      }
      await this.write(
        scope,
        [...next.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
      );
      return {
        status: "saved",
        added: next.size - variables.length,
        updated: conflicts.length,
      } as const;
    });
  }

  async updateExisting(
    scope: StorageKey,
    { name, description, value }: Pick<Variable, "name" | "description" | "value">,
  ) {
    return this.enqueue(async () => {
      const document = await readJson(await this.file(scope));
      const { directory } = z.object({ directory: z.string().optional() }).parse(document);
      const variables = await this.read(scope);
      const entry = variables.find((v) => v.name === name);
      if (!entry) throw new Error("Variable no longer exists");
      Object.assign(entry, { description, value });
      await this.write({ ...scope, cwd: directory }, variables);
    });
  }

  async configureProxy(
    scope: StorageKey & { cwd?: string },
    name: string,
    expected: string | null,
    url: string | null,
    previousRequests: NonNullable<Variable["requests"]> = [],
    requests: NonNullable<Variable["requests"]> = [],
    previousMethod: NonNullable<Variable["proxyMethod"]> = "GET",
    method: NonNullable<Variable["proxyMethod"]> = "GET",
  ) {
    return this.enqueue(async () => {
      const document = await readJson(await this.file(scope));
      const directory = z.object({ directory: z.string().optional() }).parse(document).directory;
      const variables = await this.read(scope);
      const entry = variables.find((v) => v.name === name);
      if (
        !entry ||
        (entry.proxyUrl ?? null) !== expected ||
        (entry.proxyMethod ?? "GET") !== previousMethod ||
        JSON.stringify(entry.requests ?? []) !== JSON.stringify(previousRequests)
      )
        throw new Error("Credential changed. Refresh and retry.");
      entry.requests = url && requests.length ? requests : undefined;
      delete entry.accessId;
      if (scope.id === hostScope.id) entry.askFirst = true;
      entry.proxyUrl = url ?? undefined;
      entry.proxyMethod = url && method !== "GET" ? method : undefined;
      await this.write({ ...scope, cwd: directory }, variables);
    });
  }

  async setAccess(
    scope: StorageScope,
    changes: { name: string; askFirst: boolean; previous: boolean }[],
  ) {
    return this.change(scope, (variables) => {
      for (const change of changes) {
        const entry = variables.find((v) => v.name === change.name);
        if (!entry || entry.proxyUrl || Boolean(entry.askFirst) !== change.previous)
          throw new Error("Variables changed. Refresh first.");
        delete entry.accessId;
        entry.askFirst = change.askFirst;
      }
      return variables;
    });
  }

  async remove(scope: StorageKey, name: string): Promise<void> {
    return this.enqueue(async () => {
      const entries = await this.read(scope);
      if (!entries.some((v) => v.name === name)) throw new Error("Variable no longer exists");
      const { directory } = z
        .object({ directory: z.string().optional() })
        .parse(await readJson(await this.file(scope)));
      await this.write(
        { ...scope, cwd: directory },
        entries.filter((v) => v.name !== name),
      );
    });
  }

  async copy(
    source: StorageKey,
    destination: StorageScope,
    name: string,
    overwrite = false,
  ): Promise<CopyStatus> {
    if ((await this.file(source)) === (await this.file(destination))) return "same-scope";
    return this.enqueue(async () => {
      const variable = (await this.read(source)).find((entry) => entry.name === name);
      if (!variable) return "missing";
      delete variable.accessId;
      const variables = await this.read(destination);
      const existing = variables.findIndex((entry) => entry.name === name);
      if (existing !== -1) {
        if (!overwrite) return "exists";
        variables[existing] = variable;
        await this.write(destination, variables);
        return "overwritten";
      }
      if (variables.length >= 256) return "full";
      await this.write(
        destination,
        [...variables, variable].toSorted((a, b) => a.name.localeCompare(b.name)),
      );
      return "copied";
    });
  }

  private change(
    scope: StorageScope,
    update: (variables: Variable[]) => Variable[],
  ): Promise<void> {
    return this.enqueue(async () => {
      const variables = update(await this.read(scope));
      await this.write(scope, variables);
    });
  }

  private async write(
    scope: StorageKey & { cwd?: string; projectDirectory?: string },
    variables: Variable[],
    allowedDefaults?: Record<string, string>,
    disabledHost?: string[],
  ) {
    const local = scope.projectScopeId ? await this.document(scope) : undefined;
    allowedDefaults ??= local?.allowedDefaults;
    const records = variables.map(({ value, ...metadata }) =>
      metadata.proxyUrl
        ? { ...metadata, proxyValue: value }
        : metadata.askFirst
          ? { ...metadata, accessId: metadata.accessId ?? randomUUID(), approvalValue: value }
          : { ...metadata, value },
    );
    return privateWrite(await this.file(scope), {
      disabledHost: disabledHost ?? local?.disabledHost,
      directory: scope.projectDirectory ?? scope.cwd,
      variables: records,
      allowedDefaults,
    });
  }

  private enqueue<T>(operation: () => Promise<T>) {
    const write = this.writes.then(operation);
    this.writes = write.catch(() => {});
    return write;
  }
}
