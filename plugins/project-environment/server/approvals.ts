import { createHash, randomUUID } from "node:crypto";
import type { Approval } from "../shared/environment";
import { workspaceScope, type EnvironmentStore, type ProjectScope, type Variable } from "./store";
import type { ExecutionInput } from "./execute";

export class ApprovalError extends Error {}
const lifetime = 10 * 60 * 1000;

interface Entry {
  request: Approval;
  workspace: string;
  signature: string;
  timeoutMs?: number;
  deciding?: boolean;
}

function fingerprint(
  projectId: string,
  cwd: string,
  command: string,
  timeoutMs: number | undefined,
  variables: Variable[],
) {
  const inputs = variables.map((v) => [
    v.name,
    v.value,
    v.description,
    Boolean(v.askFirst),
    v.accessId,
    v.proxyUrl,
  ]);
  return createHash("sha256")
    .update(JSON.stringify([projectId, cwd, command, timeoutMs, inputs]))
    .digest("hex");
}

export class CommandApprovals {
  private entries = new Map<string, Entry>();
  private prune() {
    for (const [id, entry] of this.entries)
      if (!entry.deciding && entry.request.expiresAt <= Date.now()) this.entries.delete(id);
  }
  get empty() {
    this.prune();
    return this.entries.size === 0;
  }
  list(workspace: string) {
    this.prune();
    return Array.from(this.entries.values())
      .filter((e) => e.workspace === workspace)
      .map((e) => e.request);
  }
  decide(workspace: string, id: string, decision: "once" | "timed" | "deny") {
    this.prune();
    const entry = this.entries.get(id);
    if (!entry || entry.deciding || entry.workspace !== workspace)
      throw new Error("Request expired");
    if (decision === "deny") {
      this.entries.delete(id);
      return;
    }
    if (entry.request.state !== "pending") throw new Error("Request already decided");
    entry.request.state = decision;
    entry.request.expiresAt = Date.now() + lifetime;
  }
  async always(store: EnvironmentStore, project: ProjectScope, id: string, names: string[]) {
    const workspace = await workspaceScope(project);
    this.prune();
    const entry = this.entries.get(id);
    if (
      !entry ||
      entry.deciding ||
      entry.workspace !== workspace.id ||
      entry.request.state !== "pending"
    )
      throw new Error("Request unavailable");
    const request = entry.request;
    if (!names.length || names.some((name) => !request.eligible.includes(name)))
      throw new Error("Invalid selection");
    const signature = (effective: Map<string, Variable>) => {
      const variables = request.names.map((name) => {
        const variable = effective.get(name);
        if (!variable || variable.proxyUrl) throw new Error("Variable unavailable");
        return variable;
      });
      return fingerprint(project.id, request.cwd, request.command, entry.timeoutMs, variables);
    };
    entry.deciding = true;
    try {
      const after = await store.allowAlways(project, [...new Set(names)], (effective) => {
        if (request.expiresAt <= Date.now() || signature(effective) !== entry.signature)
          throw new Error("Request changed");
      });
      entry.signature = signature(after);
      request.remembered = [...new Set(names)];
      request.state = "once";
      request.expiresAt = Date.now() + lifetime;
    } finally {
      entry.deciding = false;
    }
  }
  authorize(workspace: string, scope: ProjectScope, input: ExecutionInput, variables: Variable[]) {
    this.prune();
    const { command, timeoutMs, approvalId } = input;
    const signature = fingerprint(scope.id, scope.cwd, command, timeoutMs, variables);
    if (approvalId) {
      const entry = this.entries.get(approvalId);
      if (!entry || entry.workspace !== workspace || signature !== entry.signature)
        throw new ApprovalError(
          "Approval denied, expired or no longer valid. Do not retry without user consent.",
        );
      if (entry.request.state === "pending")
        throw new ApprovalError("Still pending in Environment. Wait for the user before retrying.");
      if (entry.request.state === "once") this.entries.delete(approvalId);
      return;
    }
    // Reject invisible command controls that could misrepresent what the user approves.
    if (/[\p{Cf}\r]/u.test(command) || command.includes("\0"))
      throw new ApprovalError("Remove hidden control characters before asking for approval.");
    if (this.entries.size >= 128 || this.list(workspace).length >= 16)
      throw new ApprovalError("Too many pending requests. Review access in Environment.");
    const id = randomUUID();
    this.entries.set(id, {
      workspace,
      signature,
      timeoutMs,
      request: {
        id,
        command,
        cwd: scope.cwd,
        names: variables.map((v) => v.name),
        eligible: [
          ...new Set(variables.filter((v) => v.askFirst && !v.proxyUrl).map((v) => v.name)),
        ],
        state: "pending",
        expiresAt: Date.now() + lifetime,
      },
    });
    throw new ApprovalError(
      JSON.stringify({
        kind: "environment.approval",
        approvalId: id,
        message: `Ask the user to review request ${id.slice(0, 8)} in this chat or the workspace Environment panel. After they confirm approval, retry the identical command and variables with the returned approvalId. Do not retry automatically.`,
      }),
    );
  }
}
