import { type PluginHostProps, useComposers, useTranslation } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { Pressable, type PressableStateCallbackType, Text, View } from "react-native";
import { ReplyInsertError } from "./insert-reply";
import { messages } from "./messages";
import type { Replies } from "./replies";

// React Native Web adds hovered to the pressable state.
type RowState = PressableStateCallbackType & { hovered?: boolean };

export function ReplyPicker({
  replies,
  inline = false,
  agentId,
  theme,
  layout,
}: Pick<PluginHostProps, "theme" | "layout"> & {
  replies: Replies;
  inline?: boolean;
  agentId: string;
}) {
  const state = useSyncExternalStore(replies.subscribe, () => replies.snapshot(agentId));
  const [composer] = useComposers({ agentId });
  const toast = useToast();
  const { t } = useTranslation(messages);
  const hasDraft = Boolean(composer?.prompt.length);

  useLayoutEffect(() => {
    if (inline && hasDraft) replies.dismiss(agentId);
  }, [agentId, hasDraft, inline, replies]);

  if (!state || (inline && (!composer || hasDraft))) return null;

  const note = {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
    paddingHorizontal: 6,
    paddingVertical: 4,
  };
  const text = { flex: 1, color: theme.colors.foreground, fontSize: 13, lineHeight: 18 };
  const row = {
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    gap: 6,
    paddingVertical: layout.compact ? 7 : 3,
    paddingHorizontal: 6,
    borderRadius: 4,
  };

  return (
    <View
      style={inline ? { paddingHorizontal: 6, paddingBottom: 6 } : { width: 260, maxWidth: "100%" }}
    >
      {inline ? <Text style={note}>{t("suggestedReplies")}</Text> : null}
      {hasDraft ? <Text style={note}>{t("clearDraft")}</Text> : null}
      {state.kind === "error" ? (
        <View>
          <Text accessibilityRole="alert" style={note}>
            {state.detail ? t("generationDetail", { detail: state.detail }) : t("generationFailed")}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={state.retrying}
            onPress={() => replies.retry(agentId, state)}
            style={row}
          >
            <Text style={text}>
              {state.retrying ? t("retryingSuggestions") : t("retrySuggestions")}
            </Text>
          </Pressable>
        </View>
      ) : (
        state.replies.map((reply) => (
          <Pressable
            key={reply}
            accessibilityRole="button"
            accessibilityLabel={t("insertDraft", { reply })}
            disabled={!composer || hasDraft}
            onPress={async () => {
              try {
                await replies.accept(agentId, state, reply);
              } catch (error) {
                toast.error(
                  error instanceof ReplyInsertError
                    ? t(error.key)
                    : error instanceof Error && error.message
                      ? t("insertDetail", { detail: error.message })
                      : t("insertFailed"),
                );
              }
            }}
            style={(press: RowState) => [
              row,
              (press.pressed || press.hovered) && !hasDraft
                ? { backgroundColor: theme.colors.surface2 }
                : null,
            ]}
          >
            <View style={{ flexShrink: 0, height: 18, justifyContent: "center" }}>
              <Icon
                name={inline ? "CornerDownRight" : "MessageSquareReply"}
                size={12}
                color={theme.colors.foregroundMuted}
              />
            </View>
            <Text style={text}>{reply}</Text>
          </Pressable>
        ))
      )}
    </View>
  );
}
