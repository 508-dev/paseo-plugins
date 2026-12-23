import { ChatProposal, WorkspaceProposals } from "./client/proposals";
import { ChatApproval } from "./client/access";
import { approvalItem, proposalItem, transformApproval } from "./client/approval-timeline";
import { messages } from "./client/messages";
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { VariableCatalogueScreen } from "./client/catalogue";
import { EnvironmentPanel } from "./client/environment";
import { addWorkspaceShortcuts } from "./client/workspace-shortcut";

function CatalogueSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: "variables" }), [openScreen]);
  return (
    <SidebarRow icon="KeyRound" active={currentScreen?.screenId === "variables"} onPress={open} />
  );
}

export default function contribute(client: PluginClientContext) {
  // The pinned SDK predates chat footers. Older apps still render direct MCP results inline.
  const withFooter = client as PluginClientContext & {
    addChatFooterItem?(item: { id: string; Component: typeof WorkspaceProposals }): () => void;
  };
  const hasFooter = typeof withFooter.addChatFooterItem === "function";
  withFooter.addChatFooterItem?.({ id: "environment-proposals", Component: WorkspaceProposals });
  client.addTimelineRenderer({
    kind: "environment-approval",
    version: 1,
    schema: approvalItem,
    Component: ChatApproval,
  });
  client.addTimelineRenderer({
    kind: "variable-proposal",
    version: 1,
    schema: proposalItem,
    Component: ChatProposal,
  });
  client.addTimelineTransformer({
    id: "environment-approval",
    query: { itemType: "tool_call" },
    transform(input) {
      const result = transformApproval(input);
      if (hasFooter && result?.items[0]?.kind === "variable-proposal") return;
      return result;
    },
  });
  const catalogueSearches = new Map<string, string>();

  function CatalogueScreen(props: PluginScreenProps) {
    const hostId = props.host.id;
    const searchKey = JSON.stringify([hostId, props.params.project]);
    const openEditor = useCallback(
      (workspaceId: string) => client.openPanel("environment", { workspaceId }),
      [],
    );
    const saveSearch = useCallback(
      (query: string) => {
        catalogueSearches.set(searchKey, query);
      },
      [searchKey],
    );
    return (
      <VariableCatalogueScreen
        key={searchKey}
        {...props}
        openEditor={openEditor}
        openScreen={client.openScreen}
        initialSearch={catalogueSearches.get(searchKey) ?? ""}
        onSearchChange={saveSearch}
      />
    );
  }
  client.addScreen({
    id: "variables",
    title: messages.message("variables"),
    Component: CatalogueScreen,
  });
  client.addSidebarHeaderItem({
    id: "variables",
    title: messages.message("variables"),
    Component: CatalogueSidebarItem,
  });
  client.addCommandCenterItem({
    id: "search-variables",
    title: messages.message("searchEnvironment"),
    icon: "Search",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "variables" });
    },
  });
  client.addWorkspacePanel({
    id: "environment",
    title: messages.message("environment"),
    icon: "KeyRound",
    context: "workspace",
    Component: EnvironmentPanel,
  });
  client.addCommandCenterItem({
    id: "open-environment",
    title: messages.message("projectEnvironment"),
    icon: "KeyRound",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("environment");
    },
  });
  return addWorkspaceShortcuts(client);
}
