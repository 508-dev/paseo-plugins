import type { RequestNotice } from "./notifications";
import { requestDeadline } from "../shared/expiry";
import { createHash, randomUUID } from "node:crypto";
import type { Approval } from "../shared/environment";
import { workspaceScope, type EnvironmentStore, type ProjectScope, type Variable } from "./store";
import type { ExecutionInput } from "./execute";

export class ApprovalError extends Error {}
export class ApprovalRequired extends ApprovalError {
  constructor(readonly approvalId: string) {
    super("Command requires approvalId");
  }
}
const grantLifetime = 10 * 60 * 1000;

interface Entry {
  request: Approval;
  workspace: string;
  signature: string;
  timeoutMs?: number;
  deciding?: boolean;
  settle?: (outcome: "once" | "timed" | "denied" | "expired" | "canceled") => void;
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
    v.reference,
    v.connection,
    v.account,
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
  constructor(
    private deadline: () => number = requestDeadline,
    private notify?: RequestNotice,
  ) {}
  private entries = new Map<string, Entry>();
  private prune() {
    for (const [id, entry] of this.entries)
      if (entry.request.expiresAt <= Date.now()) {
        entry.settle?.("expired");
        this.entries.delete(id);
      }
  }
  wait(id: string, signal: AbortSignal): Promise<"once" | "timed"> {
    this.prune();
    const entry = this.entries.get(id);
    if (!entry || entry.settle || entry.request.state !== "pending")
      throw new ApprovalError("Approval unavailable");
    return new Promise((resolve, reject) => {
      const cancel = () => entry.settle?.("canceled");
      const timer = setTimeout(
        () => entry.settle?.("expired"),
        entry.request.expiresAt - Date.now(),
      );
      entry.settle = (outcome) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        delete entry.settle;
        if (outcome === "once" || outcome === "timed") resolve(outcome);
        else {
          this.entries.delete(id);
          reject(
            new ApprovalError(
              `Approval ${outcome}. Command did not run. Do not retry without user consent.`,
            ),
          );
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  discard(id: string) {
    this.entries.delete(id);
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
      entry.settle?.("denied");
      this.entries.delete(id);
      return;
    }
    if (entry.request.state !== "pending") throw new Error("Request already decided");
    entry.request.state = decision;
    entry.request.expiresAt = Date.now() + grantLifetime;
    entry.settle?.(decision);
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
        if (
          this.entries.get(id) !== entry ||
          request.expiresAt <= Date.now() ||
          signature(effective) !== entry.signature
        )
          throw new Error("Request changed");
      });
      this.prune();
      // Persistence succeeded even if the waiting command was canceled during the write.
      if (this.entries.get(id) !== entry) return;
      entry.signature = signature(after);
      request.remembered = [...new Set(names)];
      request.state = "once";
      request.expiresAt = Date.now() + grantLifetime;
      entry.settle?.("once");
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
        expiresAt: this.deadline(),
      },
    });
    this.notify?.(workspace, "command");
    throw new ApprovalRequired(id);
  }
}
