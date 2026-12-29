import type { SecretProvider } from "./key-provider";
import type { Item } from "@1password/sdk";
import { Connections } from "./connections";
import { connections } from "../shared/vault";
import { VaultError } from "./vault";
import { reference, vaultChange } from "../shared/vault";
import { plainDocuments, type Documents } from "./documents";
import { createHash, createHmac, randomUUID, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  type CopyStatus,
  type EditAccess,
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
const storedLink = variableMetadata
  .extend({
    linked: z.literal(true),
    reference,
    connection: z.string().uuid().optional(),
    account: z.string().optional(),
    accessId: z.string().uuid().optional(),
  })
  .strict()
  .transform((v) => ({ ...v, value: "" }));
const exceptions = z.record(variableName, z.string().uuid());
export const hostScope = { id: "host", cwd: "" } as const;
export const documentSchema = z.object({
  disabledHost: z.array(variableName).optional(),
  allowedDefaults: exceptions.optional(),
  variables: z
    .array(z.union([storedLink, storedProxyVariable, storedAskVariable, variableInput]))
    .max(256),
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
export type Variable = z.infer<typeof variableInput> & {
  accessId?: string;
  linked?: true;
  reference?: string;
  connection?: string;
  account?: string;
};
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

export class EnvironmentStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(
    private directory: string,
    private documents: Documents = plainDocuments,
    private vault?: SecretProvider,
    readonly connections = new Connections(
      path.join(directory, "..", "connections.json"),
      documents,
    ),
  ) {}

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

  private async document(scope: StorageKey): Promise<{
    variables: Variable[];
    allowedDefaults: Record<string, string>;
    disabledHost: string[];
  }> {
    const data = await this.documents.read(await this.file(scope));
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
          .parse(await this.documents.read(await this.file(source)));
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

  async resolve(variable: Variable, signal?: AbortSignal) {
    if (!variable.linked) return variable.value;
    if (!variable.reference) throw new Error("Missing vault reference");
    if (!this.vault) {
      if (!variable.connection || !variable.account) throw new VaultError();
      return this.connections.resolve(
        variable.connection,
        variable.account,
        variable.reference,
        signal,
      );
    }
    return this.vault.resolve(variable.reference, signal ?? new AbortController().signal);
  }
  // A vault unlock may take several seconds. Recheck scope and authorization before use.
  async recheckLinks(project: ProjectScope, selected: Variable[]) {
    if (!selected.some((v) => v.linked)) return;
    const { effective } = await this.accessSnapshot(project);
    if (selected.some((v) => proposalRevision(v) !== proposalRevision(effective.get(v.name))))
      throw new Error("Credential changed during lookup");
    if (!this.vault) await this.connections.checkConnected(selected.filter((v) => v.linked));
  }
  private reviews = new Map<string, { expires: number; vaultId: string; fingerprint: string }>();
  connectionCommand(input: z.infer<typeof connections.input>) {
    return this.enqueue(() => this.connections.command(input));
  }
  async bindings() {
    const result: Array<{
      scope: string;
      name: string;
      access: string;
      connection?: string;
      reference?: string;
      account?: string;
    }> = [];
    const files = await readdir(this.directory, { recursive: true }).catch((e) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    for (const file of files.toSorted()) {
      if (!/^(host|[a-f0-9]{64}|workspaces\/[a-f0-9]{64}\/[a-f0-9]{64})\.json$/.test(file))
        continue;
      const doc = await this.documents.read(path.join(this.directory, file));
      const { directory, variables } = documentSchema
        .extend({ directory: z.string().optional() })
        .parse(doc);
      const scope =
        file === "host.json"
          ? "Host defaults"
          : (file.includes("/") ? "Workspace · " : "Project · ") +
            (directory || file.slice(-69, -61));
      for (const v of variables)
        if ("reference" in v)
          result.push({
            scope,
            name: v.name,
            access: v.proxyUrl ? "Protected" : v.askFirst ? "Ask first" : "Automatic",
            connection: v.connection,
            reference: v.reference,
            account: v.account,
          });
    }
    return result;
  }
  private async managedChange(
    scope: StorageKey,
    input: z.infer<typeof vaultChange.input>,
    entries: Variable[],
    existing: Variable | undefined,
    save: () => Promise<void>,
    proposal?: { value: string; expiresAt: number; revision: string },
  ): Promise<z.infer<typeof vaultChange.output>> {
    const conflict = { status: "conflict" } as const;
    const id = input.connection ?? existing?.connection;
    if (!id)
      return {
        status: "missing",
        label: existing?.reference ? "Review legacy link · " + existing.reference : undefined,
      };
    const fingerprint = (...details: unknown[]) =>
      createHmac("sha256", this.previewKey)
        .update(JSON.stringify([scope, existing, id, ...details]))
        .digest("hex");
    for (const [k, r] of this.reviews) if (r.expires <= Date.now()) this.reviews.delete(k);
    const issue = (digest: string, vaultId = "") => {
      if (this.reviews.size >= 64) throw new VaultError();
      const revision = randomBytes(32).toString("hex");
      this.reviews.set(revision, { fingerprint: digest, vaultId, expires: Date.now() + 120000 });
      return revision;
    };
    const consume = (revision: string, key: string) => {
      const r = this.reviews.get(revision);
      this.reviews.delete(revision);
      return r && r.fingerprint === key && r.expires > Date.now() ? r : undefined;
    };
    if (input.action === "review" || input.action === "move") {
      if (!existing || existing.linked) return conflict;
      const { api, account, permission } = await this.connections.session(id);
      if (permission === "read" || !api.create) return { status: "failed" };
      const destination = (await api.vaults()).find((v) => v.id === input.vault);
      if (!destination) return conflict;
      const key = fingerprint("create", account, destination);
      if (input.action === "review")
        return { status: "review", destination, revision: issue(key, destination.id) };
      if (!consume(input.revision, key)) return conflict;
      try {
        const item = await api.create(destination.id, existing.name, existing.value);
        const ref = "op://" + destination.id + "/" + item + "/password";
        if ((await this.connections.resolve(id, account, ref)) !== existing.value)
          return { status: "uncertain" };
        Object.assign(existing, {
          connection: id,
          account,
          reference: ref,
          value: "",
          linked: true,
          accessId: undefined,
        });
        await save();
        return { status: "saved" };
      } catch {
        return { status: "uncertain" };
      }
    }
    if (input.action === "link" || input.action === "repair" || input.action === "preview") {
      const current = await this.connections.field(
        id,
        input.reference,
        input.action !== "repair" && input.manual === true,
      );
      variableInput.shape.value.parse(current.field.value);
      const binding = {
        connection: id,
        account: current.account,
        reference: current.path,
        linked: true as const,
        value: "",
      };
      const key = fingerprint("repair", binding, current.label);
      if (input.action === "preview")
        return {
          status: "review",
          label: current.label,
          reference: current.path,
          revision: issue(key),
        };
      if (input.action === "link") {
        if (existing || entries.length >= 256) return conflict;
        entries.push({
          ...binding,
          name: input.name,
          description: input.description,
          askFirst: input.askFirst ?? true,
          proxyUrl: input.proxyUrl,
        });
      } else {
        if (!existing?.linked || !consume(input.revision, key)) return conflict;
        if (
          existing.reference !== binding.reference ||
          existing.connection !== id ||
          existing.account !== binding.account
        ) {
          delete existing.accessId;
          existing.askFirst = true;
        }
        Object.assign(existing, binding);
      }
      await save();
      return { status: "saved" };
    }
    if (
      !existing?.linked ||
      !existing.reference ||
      existing.connection !== id ||
      input.action === "edit"
    )
      return conflict;
    const current = await this.connections.field(id, existing.reference);
    if (current.account !== existing.account || current.path !== existing.reference)
      return conflict;
    const affected = (await this.bindings())
      .filter((b) => b.account === existing.account && b.reference === existing.reference)
      .map((b) => b.scope + " · " + b.name);
    const writable =
      current.permission === "update" &&
      !!current.api.put &&
      ["Concealed", "Text"].includes(current.field.fieldType);
    const vault = (await current.api.vaults()).find((v) => v.id === current.item.vaultId);
    if (!vault) return conflict;
    const label = [vault.name, current.item.title, current.field.title || current.field.id].join(
      " / ",
    );
    if (input.action === "inspect")
      return {
        status: "review",
        label,
        writable,
        connection: id,
        reference: current.path,
        affected,
      };
    if (
      !writable ||
      !!input.proposalId !== !!proposal ||
      (proposal &&
        (proposal.revision !== proposalRevision(existing) || proposal.expiresAt <= Date.now()))
    )
      return conflict;
    const key = fingerprint(
      "update",
      current.item.version,
      current.field.fieldType,
      label,
      affected,
      input.proposalId,
    );
    if (input.action === "reviewUpdate")
      return { status: "review", label, affected, revision: issue(key) };
    const value = proposal?.value ?? input.value;
    if (!value || !consume(input.revision, key)) return conflict;
    current.field.value = value;
    try {
      const result = await current.api.put!(current.item as Item);
      if (
        result.id !== current.item.id ||
        result.vaultId !== current.item.vaultId ||
        (await this.connections.resolve(id, current.account, current.path)) !== value
      )
        return { status: "uncertain" };
      return { status: "saved" };
    } catch {
      return { status: "uncertain" };
    }
  }
  async changeVault(
    scope: StorageKey & { cwd?: string },
    input: z.infer<typeof vaultChange.input>,
    proposal?: { value: string; expiresAt: number; revision: string },
  ): Promise<z.infer<typeof vaultChange.output>> {
    return this.enqueue(async () => {
      const entries = await this.read(scope);
      const existing = entries.find((v) => v.name === input.name);
      const document = await this.documents.read(await this.file(scope));
      const directory = z
        .object({ directory: z.string().optional() })
        .nullish()
        .parse(document)?.directory;
      const save = () => this.write({ ...scope, cwd: directory ?? scope.cwd }, entries);
      if (input.action === "edit") {
        if (
          !existing?.linked ||
          !!existing.askFirst !== input.previous ||
          (existing.proxyUrl && input.previous !== input.askFirst)
        )
          return { status: "conflict" } as const;
        if (input.previous !== input.askFirst) delete existing.accessId;
        existing.askFirst = input.askFirst;
        if (input.alias && input.alias !== existing.name) {
          if (entries.some((v) => v.name === input.alias)) return { status: "conflict" } as const;
          existing.name = input.alias;
          delete existing.accessId;
        }
        existing.description = input.description;
        await save();
        return { status: "saved" } as const;
      }
      if (!this.vault) return this.managedChange(scope, input, entries, existing, save, proposal);
      if (input.action !== "link" && input.action !== "move" && input.action !== "review")
        return { status: "failed" } as const;
      if (!(await this.vault.available())) return { status: "missing" } as const;
      if (input.action === "link") {
        if (existing || entries.length >= 256) return { status: "conflict" } as const;
        // Owner explicitly requested verification. Never return the field value to the UI.
        await this.vault.resolve(input.reference, new AbortController().signal);
        entries.push({
          name: input.name,
          description: input.description,
          value: "",
          linked: true,
          reference: input.reference,
          askFirst: true,
        });
        await save();
        return { status: "saved" } as const;
      }
      if (!existing || existing.linked) return { status: "conflict" } as const;
      const fingerprint = createHmac("sha256", this.previewKey)
        .update(JSON.stringify([scope, existing, input.vault]))
        .digest("hex");
      for (const [id, deadline] of this.reviews)
        if (deadline.expires <= Date.now()) this.reviews.delete(id);
      if (input.action === "review") {
        if (this.reviews.size >= 64) throw new Error("Too many reviews");
        const destination = await this.vault.destination(input.vault, new AbortController().signal);
        const revision = randomBytes(32).toString("hex");
        this.reviews.set(revision, {
          expires: Date.now() + 120000,
          vaultId: destination.id,
          fingerprint,
        });
        return { status: "review", revision, destination } as const;
      }
      const review = this.reviews.get(input.revision);
      this.reviews.delete(input.revision);
      if (!review || review.fingerprint !== fingerprint) return { status: "conflict" } as const;
      try {
        const ref = await this.vault.create(
          review.vaultId,
          input.name,
          existing.value,
          new AbortController().signal,
        );
        Object.assign(existing, { value: "", linked: true, reference: ref });
        await save();
        return { status: "saved" } as const;
      } catch {
        // A timed-out write may already exist remotely. Do not retry automatically.
        return { status: "uncertain" } as const;
      }
    });
  }
  async readValue(scope: StorageKey, name: string): Promise<string> {
    const variable = (await this.read(scope)).find((entry) => entry.name === name);
    if (!variable) throw new Error("The saved variable is no longer available");
    if (variable.linked) throw new Error("Manage this value in 1Password");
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
      const document = await this.documents.read(path.join(this.directory, file));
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
      if (previous?.linked) throw new Error("Manage this value in 1Password");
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
            (local && !disabledHost.includes(name) ? find(host) : undefined)
          )?.linked
        )
          throw new Error("Linked credential");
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
      if (conflicts.some((v) => next.get(v.name)?.linked))
        return { status: "rejected", message: "Manage linked values in 1Password." } as const;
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
    access?: EditAccess,
  ) {
    return this.enqueue(async () => {
      const document = await this.documents.read(await this.file(scope));
      const { directory } = z.object({ directory: z.string().optional() }).parse(document);
      const variables = await this.read(scope);
      const entry = variables.find((v) => v.name === name);
      if (!entry || entry.linked) throw new Error("Variable no longer exists");
      if (access) {
        if (
          entry.proxyUrl ||
          !!entry.askFirst !== access.previous ||
          (entry.value !== value && access.only)
        )
          throw new Error("Variable changed. Refresh first.");
        if (access.askFirst !== access.previous) {
          entry.askFirst = access.askFirst;
          delete entry.accessId;
        }
      }
      if (!access?.only) Object.assign(entry, { description, value });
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
      const document = await this.documents.read(await this.file(scope));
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
        .parse(await this.documents.read(await this.file(scope)));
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
      metadata.linked
        ? {
            ...metadata,
            accessId:
              metadata.askFirst && !metadata.proxyUrl
                ? (metadata.accessId ?? randomUUID())
                : undefined,
          }
        : metadata.proxyUrl
          ? { ...metadata, proxyValue: value }
          : metadata.askFirst
            ? { ...metadata, accessId: metadata.accessId ?? randomUUID(), approvalValue: value }
            : { ...metadata, value },
    );
    return this.documents.write(await this.file(scope), {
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
