import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from "@getpaseo/plugin/client";
import { messages } from "./messages";
import { ReplyPicker } from "./reply-picker";
import type { Replies } from "./replies";

interface AgentPill {
  workspaceId: string;
  count: number;
  registration: PluginButtonRegistration<PluginText>;
}

export function contributeReplyPills(client: PluginClientContext, replies: Replies) {
  const pills = new Map<string, AgentPill>();
  const label = (count: number) =>
    count > 0 ? messages.message("repliesCount", { count }) : messages.message("repliesRetry");

  function RepliesMenu(target: PluginButtonContentProps) {
    if (target.context !== "agent") return null;
    return <ReplyPicker {...target} replies={replies} />;
  }

  const unsubscribe = replies.subscribe((agentId) => {
    const state = replies.snapshot(agentId);
    const workspaceId = replies.workspace(agentId);
    let pill = pills.get(agentId);
    if (pill && (!state || pill.workspaceId !== workspaceId)) {
      pill.registration.remove();
      pills.delete(agentId);
      pill = undefined;
    }
    if (!state || !workspaceId) return;

    const count = state.kind === "ready" ? state.replies.length : 0;
    if (!pill) {
      const registration = client.addComposerPill({
        id: "replies",
        workspaceId,
        agentId,
        button: {
          title: messages.message("pickReply"),
          icon: "MessageSquareReply",
          label: label(count),
          behavior: { kind: "popover", Content: RepliesMenu },
        },
      });
      pills.set(agentId, { workspaceId, count, registration });
    } else if (pill.count !== count) {
      pill.registration.update({ label: label(count) });
      pill.count = count;
    }
  });

  return () => {
    unsubscribe();
    for (const { registration } of pills.values()) registration.remove();
    pills.clear();
  };
}
