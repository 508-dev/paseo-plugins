import { useState } from "react";
import { Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { InboxButton } from "./inbox-controls";
import { approvalPreviewDetail, permissionDetails, type Permission } from "./inbox-model";
import { messages } from "./messages";

export function ApprovalPreview({
  permission,
  theme,
  compact,
}: {
  permission: Permission;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const { t } = useTranslation(messages);
  const [raw, setRaw] = useState(false);
  const detail = approvalPreviewDetail(permission);
  const code = { fontFamily: "monospace", fontSize: 13, color: theme.colors.foreground };
  return (
    <View style={{ gap: 6, padding: 10, borderRadius: 6, backgroundColor: theme.colors.surface2 }}>
      {!raw && detail?.type === "edit" && (
        <>
          <Text selectable style={code}>
            {detail.filePath}
          </Text>
          <Text selectable style={code}>
            {detail.unifiedDiff?.split("\n").map((line, i, lines) => (
              <Text
                key={i}
                style={{
                  color: line.startsWith("+")
                    ? theme.colors.statusSuccess
                    : line.startsWith("-")
                      ? theme.colors.statusDanger
                      : line.startsWith("@@")
                        ? theme.colors.foregroundMuted
                        : theme.colors.foreground,
                }}
              >
                {line}
                {i + 1 < lines.length ? "\n" : ""}
              </Text>
            ))}
          </Text>
        </>
      )}
      {!raw && detail?.type === "shell" && (
        <>
          <Text selectable style={code}>
            {detail.command}
          </Text>
          {detail.cwd && (
            <Text selectable style={{ color: theme.colors.foregroundMuted }}>
              {t("workingDirectory")} · {detail.cwd}
            </Text>
          )}
        </>
      )}
      {(!detail || raw) && (
        <Text selectable style={code}>
          {permissionDetails(permission)}
        </Text>
      )}
      {detail && (
        <View style={{ alignItems: "flex-start" }}>
          <InboxButton theme={theme} compact={compact} selected={raw} onPress={() => setRaw(!raw)}>
            {t(raw ? "hideRaw" : "showRaw")}
          </InboxButton>
        </View>
      )}
    </View>
  );
}
