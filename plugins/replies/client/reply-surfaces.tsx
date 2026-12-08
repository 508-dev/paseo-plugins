import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext, PluginHostProps } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import type { Agents } from "./agents";
import { ReplyPicker } from "./reply-picker";
import { contributeReplyPills } from "./reply-pills";
import { createReplies } from "./replies";

interface SectionProps extends PluginHostProps {
  agentId: string;
  workspaceId: string;
}

// Optional runtime capability from getpaseo/paseo#9520. The stable SDK has no declaration for it.
interface ClientWithSections extends PluginClientContext {
  addComposerSection?(contribution: {
    id: string;
    Component: ComponentType<SectionProps>;
  }): PluginCleanup;
}

export function contributeReplies(client: ClientWithSections, agents: Agents) {
  const addSection = client.addComposerSection;
  const inline = typeof addSection === "function";
  const replies = createReplies(client, agents, inline);
  let remove: PluginCleanup;

  try {
    remove = inline
      ? addSection.call(client, {
          id: "suggested-replies",
          Component: (props) => <ReplyPicker {...props} replies={replies} inline />,
        })
      : contributeReplyPills(client, replies);
  } catch (error) {
    replies.stop();
    throw error;
  }

  return () => {
    replies.stop();
    return remove();
  };
}
