import { messages } from "./client/messages";
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { VariableCatalogueScreen } from "./client/catalogue";
import { EnvironmentPanel } from "./client/environment";
import { addWorkspaceShortcuts } from "./client/workspace-shortcut";

function CatalogueSidebarItem({
  currentScreen,
  openScreen,
  Control = ui.SidebarRow,
}: PluginSidebarItemProps & { Control?: typeof ui.SidebarRow }) {
  const open = useCallback(() => openScreen({ screenId: "variables" }), [openScreen]);
  return (
    <Control icon="KeyRound" active={currentScreen?.screenId === "variables"} onPress={open} />
  );
}

export default function contribute(client: PluginClientContext) {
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
  // The minimum supported SDK predates footer icons. Only use props shared by both controls.
  const { SidebarFooterIcon } = ui as typeof ui & { SidebarFooterIcon?: typeof ui.SidebarRow };
  const sidebar = client as PluginClientContext & {
    addSidebarFooterIcon?: PluginClientContext["addSidebarHeaderItem"];
  };
  const item = { id: "variables", title: messages.message("variables") };
  const removeItem =
    sidebar.addSidebarFooterIcon && SidebarFooterIcon
      ? sidebar.addSidebarFooterIcon({
          ...item,
          Component: (props) => <CatalogueSidebarItem {...props} Control={SidebarFooterIcon} />,
        })
      : client.addSidebarHeaderItem({ ...item, Component: CatalogueSidebarItem });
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
  const removeShortcuts = addWorkspaceShortcuts(client);
  return () => {
    removeShortcuts();
    return removeItem();
  };
}
