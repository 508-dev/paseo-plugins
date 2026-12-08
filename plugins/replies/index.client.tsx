import { messages } from "./client/messages";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { GenerationSettings } from "./client/generation-settings";
import { observeAgents } from "./client/agents";
import { contributeReplies } from "./client/reply-surfaces";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: "generation",
    title: messages.message("generation"),
    icon: "Settings",
    Component: GenerationSettings,
  });
  const agents = observeAgents(client);
  try {
    const stopReplies = contributeReplies(client, agents);
    return () => {
      agents.stop();
      return stopReplies();
    };
  } catch (error) {
    agents.stop();
    throw error;
  }
}
