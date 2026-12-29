import { messages } from "./client/messages";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useTranslation } from "@getpaseo/plugin/client";
import { Text } from "react-native";
import { ActionInboxScreen } from "./client/action-inbox-screen";
import { useInbox } from "./client/use-inbox";
import { decisions } from "./client/queue";

export function InboxItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const { t, locale } = useTranslation(messages);
  const inbox = useInbox();
  const count =
    decisions(inbox.cards.filter((c) => !inbox.stale.has(c.hostId))).length +
    (inbox.stepsStale ? 0 : inbox.steps.length);
  return (
    <SidebarRow
      icon="Inbox"
      active={currentScreen?.screenId === "inbox"}
      label={t("inbox")}
      trailing={
        count > 0 ? (
          <Text
            accessibilityLabel={t("needsYou") + " " + count}
            style={{ color: theme.colors.accent, fontSize: 12, paddingHorizontal: 6 }}
          >
            {count > 99 ? "99+" : new Intl.NumberFormat(locale).format(count)}
          </Text>
        ) : undefined
      }
      onPress={() => openScreen({ screenId: "inbox" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "inbox", title: messages.message("inbox"), Component: ActionInboxScreen });
  client.addSidebarHeaderItem({
    id: "inbox",
    title: messages.message("inbox"),
    Component: InboxItem,
  });
  client.addCommandCenterItem({
    id: "open-inbox",
    title: messages.message("openInbox"),
    icon: "Inbox",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "inbox" });
    },
  });
  return () => {};
}
