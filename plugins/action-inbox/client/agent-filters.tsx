import { Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { filterCards, isUnread, type InboxCard } from "../shared/inbox-model";
import { InboxButton, InboxFilter, InboxSwitch } from "./inbox-controls";
import { messages } from "./messages";
import type { useAgentRows } from "./use-agent-rows";

export function AgentFilters({
  theme,
  layout,
  agents,
  hostId,
  projectKey,
  setProjectKey,
  unreadOnly,
  setUnreadOnly,
  visible,
}: PluginScreenProps & {
  agents: ReturnType<typeof useAgentRows>;
  hostId: string | null;
  projectKey: string | null;
  setProjectKey(value: string | null): void;
  unreadOnly: boolean;
  setUnreadOnly(value: boolean): void;
  visible: InboxCard[];
}) {
  const { t, locale } = useTranslation(messages);
  const { inbox, preferences, readReady, read, visibility, showFailures, showSubagents, setRead } =
    agents;
  const filters = { hostId, projectKey, ...visibility };
  const scopedUnreadCount = filterCards(inbox.cards, { ...filters, unreadOnly: true }, read).length;
  const unreadFailures = readReady
    ? filterCards(
        inbox.cards.filter((card) => card.kind === "failed"),
        { ...filters, unreadOnly: true, showFailures: true },
        read,
      ).length
    : 0;
  const visibilityDisabled = !readReady || preferences.saving;
  const projects = [
    ...new Map(
      inbox.cards
        .filter((card) => !hostId || card.hostId === hostId)
        .map((card) => [
          card.projectKey,
          { value: card.projectKey, label: card.projectName, description: card.hostLabel },
        ]),
    ).values(),
  ].sort((a, b) => a.label.localeCompare(b.label, locale));
  async function setVisibility(key: "showFailures" | "showSubagents", value: boolean) {
    if (preferences.status !== "ready" || preferences.saving) return;
    await preferences.save({ ...preferences.values, [key]: value }, preferences.revision);
  }

  return (
    <>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <InboxFilter
            title={t("projects")}
            allLabel={t("allProjects")}
            selectedLabel={t("selectedProject")}
            filterTitle={t("filterProjects")}
            searchLabel={t("searchProjects")}
            value={projectKey}
            options={projects}
            onChange={setProjectKey}
            theme={theme}
            compact={layout.compact}
          />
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
              !readReady || preferences.saving || !visible.some((card) => isUnread(card, read))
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
