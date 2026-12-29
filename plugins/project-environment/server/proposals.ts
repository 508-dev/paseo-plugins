import type { RequestNotice } from "./notifications";
import { requestDeadline } from "../shared/expiry";
import { EventEmitter, once } from "node:events";
import { setInterval, clearInterval } from "node:timers";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { variableInput, variableName } from "../shared/environment";
import type { vaultChange } from "../shared/vault";
import type { Decision, Proposal, ExpiredProposal } from "../shared/proposals";
import {
  hostScope,
  proposalRevision,
  type ProposalSnapshot,
  workspaceScope,
  type EnvironmentStore,
  type ProjectScope,
  type Variable,
} from "./store";
import { capture } from "./execute";

const source = z.object({
  name: variableName,
  description: variableInput.shape.description,
  publicValue: variableInput.shape.value
    .optional()
    .describe("Non-sensitive configuration only. Visible in tool history."),
  randomBytes: z
    .number()
    .int()
    .min(16)
    .max(128)
    .optional()
    .describe("Generate this many random bytes as base64url inside the broker."),
});
const input = z
  .object({
    vaultUpdate: z
      .boolean()
      .optional()
      .describe(
        "Propose rotating one existing linked 1Password field. Requires a separate owner review. Use randomBytes or command.",
      ),
    variables: z.array(source.strict()).min(1).max(16),
    command: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[^\p{Cf}\p{Cc}]+$/u)
      .optional()
      .describe(
        "Generate one value from stdout, or a JSON object keyed by variable name for a batch. No secret literals.",
      ),
  })
  .strict();

type Entry = {
  project: string;
  workspace: string;
  metadata: Proposal;
  values: Map<string, string>;
  snapshot: ProposalSnapshot;
  busy: "save" | "generate" | null;
};
function disposition(
  existing?: Variable,
  inherited?: Variable,
): Proposal["rows"][number]["workspace"] {
  if (
    existing?.linked ||
    existing?.proxyUrl ||
    (!existing && (inherited?.proxyUrl || inherited?.linked))
  )
    return "protected";
  return existing ? "overwrite" : inherited ? "override" : "new";
}
function lookup(list: Variable[], name: string) {
  return list.find((v) => v.name === name);
}
const receiptLifetime = 600000;
function newestFirst(a: ExpiredProposal, b: ExpiredProposal) {
  return b.expiresAt - a.expiresAt;
}
const historyLifetime = 24 * 60 * 60 * 1000;

export class VariableProposals {
  private decisions = new EventEmitter();
  private expired = new Map<
    string,
    { workspace: string; project: string; summary: ExpiredProposal }
  >();
  private pending = new Map<string, Entry>();
  private completed = new Map<
    string,
    {
      workspace: string;
      project: string;
      names: string[];
      scope: Decision["scope"] | "host";
      expiresAt: number;
    }
  >();
  private timer = setInterval(() => this.prune(), 30000);
  private controller = new AbortController();
  constructor(
    private store: EnvironmentStore,
    private deadline: () => number = requestDeadline,
    private notify?: RequestNotice,
  ) {}
  close() {
    this.controller.abort();
    clearInterval(this.timer);
    this.pending.clear();
    this.expired.clear();
    this.completed.clear();
  }
  private prune() {
    const now = Date.now();
    for (const [id, e] of this.pending) {
      // A write may already have committed, but generation can never save a value.
      if (e.busy === "save" || e.metadata.expiresAt > now) continue;
      // Never keep commands, descriptions, snapshots or proposed values in history.
      this.pending.delete(id);
      this.expired.set(id, {
        workspace: e.workspace,
        project: e.project,
        summary: { id, expiresAt: e.metadata.expiresAt, names: e.metadata.rows.map((r) => r.name) },
      });
      this.decisions.emit(id);
    }
    for (const [id, e] of this.expired)
      if (e.summary.expiresAt + historyLifetime <= now) this.expired.delete(id);
    if (this.expired.size > 256) {
      const history = [...this.expired.values()].map((e) => e.summary).toSorted(newestFirst);
      for (const old of history.slice(256)) this.expired.delete(old.id);
    }
    for (const [id, e] of this.completed) if (e.expiresAt <= now) this.completed.delete(id);
  }
  get empty() {
    this.prune();
    return !this.pending.size && !this.expired.size;
  }
  async queue(project: ProjectScope) {
    const workspace = await workspaceScope(project);
    this.prune();
    const matches = (e: { project: string; workspace: string }) =>
      e.project === project.id && e.workspace === workspace.id;
    return {
      entries: [...this.pending.values()].filter(matches).map((e) => e.metadata),
      expired: [...this.expired.values()]
        .filter(matches)
        .map((e) => e.summary)
        .toSorted(newestFirst),
    };
  }
  async list(project: ProjectScope) {
    return (await this.queue(project)).entries;
  }
  private async get(project: ProjectScope, id: string) {
    const workspace = await workspaceScope(project);
    this.prune();
    const e = this.pending.get(id);
    if (!e || e.busy || e.workspace !== workspace.id || e.project !== project.id)
      throw new Error("Proposal unavailable");
    return e;
  }
  async rotate(
    project: ProjectScope,
    request: Extract<z.infer<typeof vaultChange.input>, { action: "reviewUpdate" | "update" }>,
  ) {
    const id = request.proposalId!;
    const entry = await this.get(project, id);
    const kind = entry.metadata.vaultUpdate;
    const value = entry.values.get(request.name);
    if (!kind || entry.metadata.command || !value || entry.busy || this.pending.get(id) !== entry)
      throw new Error("Proposal unavailable");
    entry.busy = "save";
    try {
      const { workspace, overrides, defaults, host, disabledHost } =
        await this.store.accessSnapshot(project);
      const current =
        lookup(overrides, request.name) ??
        lookup(defaults, request.name) ??
        (!disabledHost.includes(request.name) ? lookup(host, request.name) : undefined);
      const revision = entry.snapshot.get(request.name)?.[
        kind === "workspace" ? "local" : kind === "project" ? "base" : "host"
      ];
      if (!revision || proposalRevision(current) !== revision) throw new Error("Link changed");
      const target = kind === "workspace" ? workspace : kind === "project" ? project : hostScope;
      const result = await this.store.changeVault(target, request, {
        value,
        expiresAt: entry.metadata.expiresAt,
        revision,
      });
      if (result.status === "saved" || result.status === "uncertain") {
        this.pending.delete(id);
        if (result.status === "saved")
          this.completed.set(id, {
            project: project.id,
            workspace: entry.workspace,
            names: [request.name],
            scope: kind,
            expiresAt: Date.now() + receiptLifetime,
          });
        this.decisions.emit(id);
      }
      return result;
    } finally {
      entry.busy = null;
    }
  }
  async reveal(project: ProjectScope, id: string, name: string) {
    const value = (await this.get(project, id)).values.get(name);
    if (!value) throw new Error("Proposal unavailable");
    return { value };
  }
  async decide(project: ProjectScope, { id, selected, scope }: Decision) {
    const entry = await this.get(project, id);
    if (entry.busy || this.pending.get(id) !== entry) throw new Error("Proposal unavailable");
    entry.busy = "save";
    try {
      if (selected.length && entry.metadata.vaultUpdate) throw new Error("Use 1Password review");
      if (selected.length && entry.metadata.command) throw new Error("Generate first");
      const names = selected.map((v) => v.name);
      if (new Set(names).size !== names.length) throw new Error("Duplicate selection");
      const additions = selected.map((v) => {
        const row = entry.metadata.rows.find((r) => r.name === v.name);
        if (!row || row[scope] === "protected" || (row[scope] !== "new" && !v.overwrite))
          throw new Error("Review conflicts first");
        return {
          name: v.name,
          description: v.description,
          value: v.value ?? entry.values.get(v.name)!,
          askFirst: v.askFirst,
        };
      });
      if (additions.length)
        await this.store.saveProposal(
          project,
          scope,
          additions,
          entry.snapshot,
          entry.metadata.expiresAt,
          entry.workspace,
        );
      this.pending.delete(id);
      this.completed.set(id, {
        project: project.id,
        workspace: entry.workspace,
        names,
        scope,
        expiresAt: Date.now() + receiptLifetime,
      });
      this.decisions.emit(id);
    } finally {
      entry.busy = null;
    }
  }
  async generate(project: ProjectScope, id: string) {
    const entry = await this.get(project, id);
    if (entry.busy || !entry.metadata.command || this.pending.get(id) !== entry)
      throw new Error("Generator unavailable");
    entry.busy = "generate";
    const names = new Set(entry.metadata.rows.map((row) => row.name));
    const values = new Map<string, string>();
    try {
      const output = await capture(
        entry.metadata.cwd,
        entry.metadata.command,
        this.controller.signal,
      );
      if (names.size === 1)
        values.set(
          entry.metadata.rows[0].name,
          variableInput.shape.value.parse(output.replace(/\r?\n$/, "")),
        );
      else {
        const batch = z.record(variableName, variableInput.shape.value).parse(JSON.parse(output));
        if (
          Object.keys(batch).length !== names.size ||
          [...names].some((name) => !Object.hasOwn(batch, name))
        )
          throw new Error("Wrong keys");
        for (const name of names) values.set(name, batch[name]);
      }

      if (entry.metadata.expiresAt <= Date.now()) throw new Error("Expired");
      entry.values = values;
      delete entry.metadata.command;
    } catch {
      // A generator may have side effects. Never replay it after a failed capture.
      // Use the normal expiry path even when a command failed after its deadline.
      this.prune();
      if (this.pending.delete(id)) this.decisions.emit(id);
      throw new Error("Generator failed. Output withheld. Request a new proposal.");
    } finally {
      entry.busy = null;
    }
  }
  async create(project: ProjectScope, data: z.infer<typeof input>, signal: AbortSignal) {
    const names = new Set(data.variables.map((v) => v.name));
    if (
      names.size !== data.variables.length ||
      data.variables.some(
        (v) => Number(!!v.randomBytes) + Number(!!v.publicValue) + Number(!!data.command) !== 1,
      )
    )
      throw new Error("Invalid sources");
    const { workspace, defaults, overrides, host, disabledHost } =
      await this.store.accessSnapshot(project);
    this.prune();
    if (
      signal.aborted ||
      this.pending.size >= 64 ||
      // Reserve a receipt for every pending decision until its full lifetime elapses.
      this.pending.size + this.completed.size >= 256 ||
      [...this.pending.values()].filter((e) => e.workspace === workspace.id).length >= 8
    )
      throw new Error("Unavailable");
    const values = new Map<string, string>();
    if (!data.command)
      for (const v of data.variables)
        values.set(v.name, v.publicValue ?? randomBytes(v.randomBytes!).toString("base64url"));
    const snapshot: ProposalSnapshot = new Map();
    const rows = data.variables.map(({ name, description }) => {
      const base = lookup(defaults, name);
      const local = lookup(overrides, name);
      const shared = lookup(host, name);
      snapshot.set(name, {
        host: proposalRevision(shared),
        hostDisabled: disabledHost.includes(name),
        base: proposalRevision(base),
        local: proposalRevision(local),
      });
      return {
        name,
        description,
        project: disposition(base, shared),
        workspace: disposition(local, base ?? (disabledHost.includes(name) ? undefined : shared)),
      };
    });
    let vaultUpdate: Proposal["vaultUpdate"];
    if (data.vaultUpdate) {
      const first = data.variables[0];
      if (data.variables.length !== 1 || first.publicValue || !this.store.connections.writes)
        throw new Error("Vault updates unavailable");
      const current =
        lookup(overrides, first.name) ??
        lookup(defaults, first.name) ??
        (!disabledHost.includes(first.name) ? lookup(host, first.name) : undefined);
      if (!current?.linked || !current.connection) throw new Error("Linked variable required");
      vaultUpdate = lookup(overrides, first.name)
        ? "workspace"
        : lookup(defaults, first.name)
          ? "project"
          : "host";
    }
    const id = randomUUID();
    this.pending.set(id, {
      project: project.id,
      workspace: workspace.id,
      metadata: {
        id,
        vaultUpdate,
        command: data.command,
        cwd: project.cwd,
        expiresAt: this.deadline(),
        rows,
      },
      snapshot,
      values,
      busy: null,
    });
    this.notify?.(workspace.id, "variable");
    return id;
  }
  register(mcp: McpServer, project: ProjectScope, lifetimeSignal: AbortSignal) {
    mcp.registerTool(
      "project_environment_propose_variable",
      {
        description:
          "Propose variables for owner review. Nothing is saved until approved. Use randomBytes for secrets, publicValue only for public settings, or one generator command for the entire batch. Commands require separate user approval to run on the host, without saved variables. Only stdout becomes the proposal. Never include secrets in arguments.",
        inputSchema: input,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: true,
          idempotentHint: false,
        },
      },
      async (data, extra) => {
        try {
          const proposalId = await this.create(
            project,
            data,
            AbortSignal.any([extra.signal, lifetimeSignal]),
          );
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  kind: "environment.proposal",
                  expiresAt: this.pending.get(proposalId)?.metadata.expiresAt,
                  proposalId,
                  message:
                    "Ask the user to review in the destination workspace chat or Project environment before the expiresAt deadline (Unix milliseconds). " +
                    (data.command
                      ? "Choose Run command & preview, then review and save separately. "
                      : "The values are ready to review and save. ") +
                    "Call project_environment_proposal_status with waitSeconds to wait for review. Do not claim saved yet.",
                }),
              },
            ],
          };
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Check for duplicate names, pending limits and exactly one source per variable. A batch command replaces all per-variable sources.",
              },
            ],
          };
        }
      },
    );
    mcp.registerTool(
      "project_environment_proposal_status",
      {
        description:
          "Check a variable proposal after user review. Returns saved names and scope only.",
        inputSchema: z
          .object({
            proposalId: z.string().uuid(),
            waitSeconds: z
              .number()
              .int()
              .min(0)
              .max(20)
              .optional()
              .describe("Wait up to 20 seconds for a decision. Omit for an immediate check."),
          })
          .strict(),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ proposalId, waitSeconds }, extra) => {
        const workspace = await workspaceScope(project);
        this.prune();
        const current = this.pending.get(proposalId);
        if (waitSeconds && current?.workspace === workspace.id && current.project === project.id) {
          const timeout = AbortSignal.timeout(
            Math.max(0, Math.min(current.metadata.expiresAt - Date.now(), waitSeconds * 1000)),
          );
          const signal = AbortSignal.any([timeout, lifetimeSignal, extra.signal]);
          try {
            await once(this.decisions, proposalId, { signal });
          } catch (error) {
            if (!timeout.aborted) throw error;
          }
          this.prune();
        }
        const expired = this.expired.get(proposalId);
        if (expired?.workspace === workspace.id && expired.project === project.id)
          return {
            content: [
              { type: "text", text: JSON.stringify({ status: "expired", ...expired.summary }) },
            ],
          };
        const done = this.completed.get(proposalId);
        const pending = this.pending.get(proposalId);
        const result =
          done?.workspace === workspace.id && done.project === project.id
            ? done.names.length
              ? { status: "saved", names: done.names, scope: done.scope }
              : { status: "rejected" }
            : {
                status:
                  pending?.workspace === workspace.id && pending.project === project.id
                    ? "pending"
                    : "unavailable",
              };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      },
    );
  }
}
