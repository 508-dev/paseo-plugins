import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readWorkspaceDirectory } from "./catalogue";
import { directoryId } from "./store";
import { delivery, type Delivery } from "../shared/notifications";
import { randomUUID } from "node:crypto";

export type RequestNotice = (workspace: string, kind: "command" | "variable") => void;
export interface NotificationSender {
  send(input: {
    title: string;
    body: string;
    key: string;
    open?: { type: "screen"; screenId: "variables"; params: { reviewWorkspace: string } };
  }): Promise<unknown>;
}
export function requestNotices(
  sender?: NotificationSender,
  service?: PluginHandlerContext["paseo"],
) {
  let latest: Delivery | null = sender ? null : "unsupported";
  let sequence = 0;
  async function dispatch(input: Parameters<NotificationSender["send"]>[0]): Promise<Delivery> {
    if (!sender) return "unsupported";
    try {
      const result = (await sender.send(input)) as { status?: unknown };
      return delivery.safeParse(result?.status).data ?? "failed";
    } catch {
      return "failed";
    }
  }
  const notify: RequestNotice = (workspace, kind) => {
    if (!sender) return;
    const ticket = ++sequence;
    // Never send command text, paths, names, approval IDs, or values to OS push services.
    void (async () => {
      const items = service ? await readWorkspaceDirectory(service).catch(() => []) : [];
      const matches = items.filter((w) => directoryId(w.workspaceDirectory) === workspace);
      const target = matches.length === 1 ? matches[0] : undefined;
      const status = await dispatch({
        title: "Project environment",
        body:
          kind === "command"
            ? "A command needs your approval. Open Environment to review it."
            : "A variable request needs your review. Open Environment to review it.",
        key: randomUUID(),
        ...(target
          ? {
              open: {
                type: "screen" as const,
                screenId: "variables" as const,
                params: { reviewWorkspace: target.id },
              },
            }
          : {}),
      });
      if (ticket === sequence) latest = status;
    })().catch(() => {
      if (ticket === sequence) latest = "failed";
    });
  };
  return Object.assign(notify, {
    check: async (test: boolean) => ({
      status: test
        ? await dispatch({
            title: "Project environment",
            body: "Test notification. No action required.",
            key: "environment-notification-test",
          })
        : latest,
    }),
  });
}
