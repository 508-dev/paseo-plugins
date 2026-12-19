import { messages } from "./client/messages";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { useTranslation, useSettings } from "@getpaseo/plugin/client";
import { Text } from "react-native";
import { ActionInboxScreen } from "./client/action-inbox-screen";
import { useInbox } from "./client/use-inbox";
import { filterCards } from "./client/inbox-model";
import { inboxPreferences } from "./shared/preferences";

// The minimum supported SDK predates footer icons. Both exports come from the app.
type FooterIcon = ComponentType<{
  icon: "Inbox";
  active: boolean;
  onPress(): void;
  badge?: { text: string; accessibilityLabel: string };
}>;

export function InboxItem({
  currentScreen,
  openScreen,
  theme,
  Footer,
}: PluginSidebarItemProps & { Footer?: FooterIcon }) {
  const { t, locale } = useTranslation(messages);
  const inbox = useInbox();
  const preferences = useSettings(inboxPreferences);
  const count =
    preferences.status === "ready"
      ? filterCards(
          inbox.cards,
          {
            showFailures: preferences.values.showFailures,
            showSubagents: preferences.values.showSubagents,
            unreadOnly: true,
          },
          preferences.values.readTokens,
        ).length
      : 0;
  const badge =
    count > 0
      ? {
          text: count > 99 ? "99+" : new Intl.NumberFormat(locale).format(count),
          accessibilityLabel: t("unreadItems", { count }),
        }
      : undefined;
  const active = currentScreen?.screenId === "inbox";
  const open = () => openScreen({ screenId: "inbox" });
  if (Footer) return <Footer icon="Inbox" active={active} badge={badge} onPress={open} />;
  return (
    <ui.SidebarRow
      icon="Inbox"
      active={active}
      label={t("inbox")}
      trailing={
        badge ? (
          <Text
            accessibilityLabel={badge.accessibilityLabel}
            style={{ color: theme.colors.accent, fontSize: 12, paddingHorizontal: 6 }}
          >
            {badge.text}
          </Text>
        ) : undefined
      }
      onPress={open}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "inbox", title: messages.message("inbox"), Component: ActionInboxScreen });
  const { SidebarFooterIcon } = ui as typeof ui & { SidebarFooterIcon?: FooterIcon };
  const sidebar = client as PluginClientContext & {
    addSidebarFooterIcon?: PluginClientContext["addSidebarHeaderItem"];
  };
  const item = { id: "inbox", title: messages.message("inbox") };
  const removeItem =
    sidebar.addSidebarFooterIcon && SidebarFooterIcon
      ? sidebar.addSidebarFooterIcon({
          ...item,
          Component: (props) => <InboxItem {...props} Footer={SidebarFooterIcon} />,
        })
      : client.addSidebarHeaderItem({ ...item, Component: InboxItem });
  client.addCommandCenterItem({
    id: "open-inbox",
    title: messages.message("openInbox"),
    icon: "Inbox",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "inbox" });
    },
  });
  return removeItem;
}
