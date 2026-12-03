import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useAgentRows } from "./use-agent-rows";
import { InboxScreen } from "./inbox-screen";
import { PullRequestsScreen } from "./pull-requests-screen";
import { messages } from "./messages";

export function ActionInboxScreen(props: PluginScreenProps) {
  const agents = useAgentRows(props);
  const { t } = useTranslation(messages);
  const [tab, setTab] = useState<"next" | "agents" | "pullRequests">("next");
  const { theme, layout } = props;
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 4,
          paddingHorizontal: layout.compact ? 12 : 20,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        {(["next", "agents", "pullRequests"] as const).map((item) => {
          const selected = tab === item;
          return (
            <Pressable
              key={item}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => {
                setTab(item);
              }}
              style={{
                minHeight: layout.compact ? 44 : 32,
                justifyContent: "center",
                paddingHorizontal: 10,
                borderBottomWidth: 2,
                borderBottomColor: selected ? theme.colors.accent : "transparent",
              }}
            >
              <Text
                style={{
                  color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                  fontWeight: selected ? "600" : "400",
                }}
              >
                {t(
                  item === "next"
                    ? "nextActions"
                    : item === "agents"
                      ? "agentTab"
                      : "pullRequestsTab",
                )}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={{ flex: 1, display: tab === "agents" ? "flex" : "none" }}>
        <InboxScreen {...props} agents={agents} />
      </View>
      <View style={{ flex: 1, display: tab === "agents" ? "none" : "flex" }}>
        <PullRequestsScreen {...props} agents={agents} combined={tab === "next"} />
      </View>
    </View>
  );
}
