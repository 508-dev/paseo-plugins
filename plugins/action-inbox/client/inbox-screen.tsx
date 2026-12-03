import { useState } from "react";
import { FlatList, Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { filterCards, isUnread } from "./inbox-model";
import { InboxButton, InboxFilter, InboxSwitch } from "./inbox-controls";
import { messages } from "./messages";
import type { useAgentRows } from "./use-agent-rows";
export function InboxScreen(
  props: PluginScreenProps & { agents: ReturnType<typeof useAgentRows> },
) {
  const { theme, layout } = props;
  const { t, locale } = useTranslation(messages);
  const {
    inbox,
    preferences,
    readReady,
    read,
    visibility,
    showFailures,
    showSubagents,
    setRead,
    renderAgent,
  } = props.agents;
  const [hostId, setHostId] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const attentionCount = filterCards(inbox.cards, visibility, read).length;
  const unreadCount = filterCards(inbox.cards, { ...visibility, unreadOnly: true }, read).length;
  const filters = { hostId, projectKey, ...visibility };
  const visible = filterCards(inbox.cards, { ...filters, unreadOnly }, read);
  const scopedUnreadCount = filterCards(inbox.cards, { ...filters, unreadOnly: true }, read).length;
  const unreadFailures = readReady
    ? filterCards(
        inbox.cards.filter((card) => card.kind === "failed"),
        { ...filters, unreadOnly: true, showFailures: true },
        read,
      ).length
    : 0;
  const visibilityDisabled = !readReady || preferences.saving;
  const onlineCount = inbox.hosts.filter((host) => host.status === "online").length;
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
  const offline = inbox.hosts.filter((host) => host.status !== "online");
  const filtered = hostId !== null || projectKey !== null || unreadOnly;

  async function setVisibility(key: "showFailures" | "showSubagents", value: boolean) {
    if (preferences.status !== "ready" || preferences.saving) return;
    await preferences.save({ ...preferences.values, [key]: value }, preferences.revision);
  }

  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  return (
    <FlatList
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{
        width: "100%",
        maxWidth: layout.compact ? 904 : 920,
        alignSelf: "center",
        padding: layout.compact ? 12 : 20,
      }}
      data={visible}
      keyExtractor={(card) => card.key}
      windowSize={5}
      renderItem={({ item }) => renderAgent(item)}
      ListHeaderComponent={
        <View style={{ gap: 12, paddingBottom: visible.length ? 12 : 0 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View style={{ gap: 3, flex: 1 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "500" }}>
                {inbox.loading ? t("inbox") : t("attentionCount", { count: attentionCount })}
              </Text>
              <Text style={muted}>
                {readReady
                  ? t("unreadCount", { count: unreadCount })
                  : preferences.status === "loading"
                    ? t("loadingRead")
                    : t("readUnavailable")}{" "}
                · {t("onlineHosts", { count: onlineCount })}
              </Text>
            </View>
            <InboxButton
              theme={theme}
              compact={layout.compact}
              onPress={() => void inbox.refresh()}
              disabled={inbox.refreshing}
              label={t("refresh")}
              icon="RefreshCw"
              variant="outline"
            />
          </View>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <InboxFilter
                title={t("hosts")}
                allLabel={t("allHosts")}
                selectedLabel={t("selectedHost")}
                filterTitle={t("filterHosts")}
                searchLabel={t("searchHosts")}
                value={hostId}
                options={inbox.hosts.map((host) => ({
                  value: host.serverId,
                  label: host.label,
                  description: host.status === "online" ? t("online") : t("offline"),
                }))}
                onChange={(value) => {
                  setHostId(value);
                  setProjectKey(null);
                }}
                theme={theme}
                compact={layout.compact}
              />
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
                  unreadFailures > 0
                    ? t("unreadFailures", { count: unreadFailures })
                    : t("failures")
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
          {offline.length ? (
            <Text style={muted}>
              {t("offlineHosts", { hosts: offline.map((host) => host.label).join(", ") })}
            </Text>
          ) : null}
          {inbox.truncatedHosts.length ? (
            <Text style={muted}>
              {t("truncated", { limit: 1000, hosts: inbox.truncatedHosts.join(", ") })}
            </Text>
          ) : null}
          {inbox.errors.map(({ hostId, host, detail }) => (
            <Text key={hostId} style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              {t("loadAgentsError", { host, detail })}
            </Text>
          ))}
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
          {filtered ? (
            <Text style={muted}>
              {t("shown", { count: visible.length })}
              {hostId
                ? ` · ${inbox.hosts.find((host) => host.serverId === hostId)?.label ?? t("selectedHost")}`
                : ""}
            </Text>
          ) : null}
          {inbox.loading ? <Text style={muted}>{t("loadingAgents")}</Text> : null}
          {!inbox.loading && visible.length === 0 ? (
            <View style={{ paddingVertical: 32, gap: 8, alignItems: "center" }}>
              <Text style={muted}>
                {unreadOnly ? t("noUnread") : filtered ? t("noItems") : t("noAttention")}
              </Text>
              {filtered ? (
                <InboxButton
                  theme={theme}
                  compact={layout.compact}
                  onPress={() => {
                    setHostId(null);
                    setProjectKey(null);
                    setUnreadOnly(false);
                  }}
                >
                  {t("clearFilters")}
                </InboxButton>
              ) : null}
            </View>
          ) : null}
        </View>
      }
    />
  );
}
