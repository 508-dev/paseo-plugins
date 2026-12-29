import { Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { filterCards, isUnread, type InboxCard } from "../shared/inbox-model";
import { InboxButton, InboxSwitch } from "./inbox-controls";
import { messages } from "./messages";
import type { useAgentRows } from "./use-agent-rows";

export function AgentFilters({
  theme,
  layout,
  agents,
  hostId,
  projectKey,
  unreadOnly,
  setUnreadOnly,
  visible,
}: PluginScreenProps & {
  agents: ReturnType<typeof useAgentRows>;
  hostId: string | null;
  projectKey: string | null;
  unreadOnly: boolean;
  setUnreadOnly(value: boolean): void;
  visible: InboxCard[];
}) {
  const { t } = useTranslation(messages);
  const { inbox, preferences, readReady, read, visibility, showFailures, showSubagents, setRead } =
    agents;
  const filters = { hostId, projectKey, ...visibility };
  const live = inbox.cards.filter((c) => !inbox.stale.has(c.hostId));
  const scopedUnreadCount = filterCards(live, { ...filters, unreadOnly: true }, read).length;
  const unreadFailures = readReady
    ? filterCards(
        live.filter((card) => card.kind === "failed"),
        { ...filters, unreadOnly: true, showFailures: true },
        read,
      ).length
    : 0;
  const visibilityDisabled = !readReady || preferences.saving;
  async function setVisibility(key: "showFailures" | "showSubagents", value: boolean) {
    if (preferences.status !== "ready" || preferences.saving) return;
    await preferences.save({ ...preferences.values, [key]: value }, preferences.revision);
  }

  return (
    <>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <InboxSwitch
            label={
              unreadFailures > 0 ? t("failuresCount", { count: unreadFailures }) : t("failures")
            }
            accessibilityLabel={
              unreadFailures > 0 ? t("unreadFailures", { count: unreadFailures }) : t("failures")
            }
            disabled={visibilityDisabled}
            value={showFailures}
            onValueChange={(value) => void setVisibility("showFailures", value)}
            theme={theme}
            compact={layout.compact}
          />
          <InboxSwitch
            label={t("showSubagents")}
            disabled={visibilityDisabled}
            value={showSubagents}
            onValueChange={(value) => void setVisibility("showSubagents", value)}
            theme={theme}
            compact={layout.compact}
          />
        </View>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 4,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 2 }}>
            <InboxButton
              theme={theme}
              compact={layout.compact}
              selected={!unreadOnly}
              onPress={() => setUnreadOnly(false)}
            >
              {t("all")}
            </InboxButton>
            <InboxButton
              theme={theme}
              compact={layout.compact}
              selected={unreadOnly}
              disabled={!readReady}
              onPress={() => setUnreadOnly(true)}
            >
              {readReady ? t("unreadTab", { count: scopedUnreadCount }) : t("unread")}
            </InboxButton>
          </View>
          <InboxButton
            theme={theme}
            compact={layout.compact}
            disabled={
              !readReady ||
              preferences.saving ||
              !visible.some((card) => !inbox.stale.has(card.hostId) && isUnread(card, read))
            }
            onPress={() => void setRead(visible, true)}
            label={t("markVisible")}
            icon="CheckCheck"
            variant="outline"
          >
            {t("markAll")}
          </InboxButton>
        </View>
      </View>
      {preferences.status === "error" ||
      preferences.status === "invalid" ||
      preferences.saveError ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {preferences.saveError ? t("savePreferencesError") : t("loadPreferencesError")}
          </Text>
          <InboxButton
            theme={theme}
            compact={layout.compact}
            onPress={() => void preferences.reload()}
          >
            {t("reloadPreferences")}
          </InboxButton>
        </View>
      ) : null}
    </>
  );
}
