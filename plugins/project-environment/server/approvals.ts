import { createHash, randomUUID } from "node:crypto";
import type { Approval } from "../shared/environment";
import type { ProjectScope, Variable } from "./store";
import type { ExecutionInput } from "./execute";

export class ApprovalError extends Error {}
const lifetime = 10 * 60 * 1000;

interface Entry {
  request: Approval;
  workspace: string;
  signature: string;
}

export class CommandApprovals {
  private entries = new Map<string, Entry>();
  private prune() {
    for (const [id, entry] of this.entries)
      if (entry.request.expiresAt <= Date.now()) this.entries.delete(id);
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
    if (!entry || entry.workspace !== workspace) throw new Error("Request expired");
    if (decision === "deny") {
      this.entries.delete(id);
      return;
    }
    if (entry.request.state !== "pending") throw new Error("Request already decided");
    entry.request.state = decision;
    entry.request.expiresAt = Date.now() + lifetime;
  }
  authorize(workspace: string, scope: ProjectScope, input: ExecutionInput, variables: Variable[]) {
    this.prune();
    const { command, timeoutMs, approvalId } = input;
    const signature = createHash("sha256")
      .update(JSON.stringify([scope.id, scope.cwd, command, timeoutMs, variables]))
      .digest("hex");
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
      request: {
        id,
        command,
        cwd: scope.cwd,
        names: variables.map((v) => v.name),
        state: "pending",
        expiresAt: Date.now() + lifetime,
      },
    });
    throw new ApprovalError(
      `Ask the user to review request ${id.slice(0, 8)} in the workspace Environment panel. After approval, retry the identical command and variables with approvalId ${id}. Do not retry automatically.`,
    );
  }
}
