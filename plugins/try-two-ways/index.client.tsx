import type { PluginClientContribution } from "@getpaseo/plugin/client";
import { ComparisonPanel } from "./client/comparison-panel";

const contribute: PluginClientContribution = (client) => {
  const removePanel = client.addWorkspacePanel({
    id: "comparison",
    title: "Try two ways",
    icon: "GitCompare",
    Component: ComparisonPanel,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-comparison",
    title: "Try two ways",
    icon: "GitCompare",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("comparison");
    },
  });
  return () => {
    removeCommand();
    removePanel();
  };
};

export default contribute;
