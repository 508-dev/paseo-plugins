import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readWorkspaceDirectory } from "./catalogue";
import { directoryId } from "./store";
import { randomUUID } from "node:crypto";

export type RequestNotice = (workspace: string, kind: "command" | "variable") => void;
export interface NotificationSender {
  send(input: {
    title: string;
    body: string;
    key: string;
    open?: { type: "workspace"; workspaceId: string };
  }): Promise<unknown>;
}
export function requestNotices(
  sender?: NotificationSender,
  service?: PluginHandlerContext["paseo"],
): RequestNotice {
  return (workspace, kind) => {
    if (!sender) return;
    // Never send command text, paths, names, approval IDs, or values to OS push services.
    void (async () => {
      const items = service ? await readWorkspaceDirectory(service).catch(() => []) : [];
      const target = items.find((w) => directoryId(w.workspaceDirectory) === workspace);
      await sender.send({
        title: "Project environment",
        body:
          kind === "command"
            ? "A command needs your approval. Open Environment to review it."
            : "A variable request needs your review. Open Environment to review it.",
        key: randomUUID(),
        ...(target ? { open: { type: "workspace" as const, workspaceId: target.id } } : {}),
      });
    })().catch(() => {}); // Notification delivery must never block or decide the request.
  };
}
