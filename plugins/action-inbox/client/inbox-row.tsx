import { useState } from "react";
import { useTranslation } from "@getpaseo/plugin/client";
import { messages } from "./messages";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  directActions,
  approvalPreviewDetail,
  readToken,
  permissionSummary,
  questionPreview,
  type InboxCard,
  type InboxKind,
  type PermissionAction,
} from "../shared/inbox-model";
import { ApprovalPreview } from "./approval-preview";
import { InboxButton } from "./inbox-controls";
import type { ApprovalState } from "./inbox-approvals";
import { useInboxProgress } from "./use-inbox";

const kinds: Record<
  InboxKind,
  { icon: string; action: "answer" | "openAgent" | "inspect" | "reviewWork" }
> = {
  question: { icon: "MessageCircle", action: "answer" },
  approval: { icon: "ShieldCheck", action: "openAgent" },
  attention: { icon: "MessageCircle", action: "openAgent" },
  failed: { icon: "CircleAlert", action: "inspect" },
  review: { icon: "CheckCheck", action: "reviewWork" },
};

export function InboxRow({
  card,
  theme,
  compact,
  tapToOpen,
  unread,
  readDisabled,
  onToggleRead,
  onOpen,
  approval,
  onRespond,
}: {
  card: InboxCard;
  theme: PluginTheme;
  compact: boolean;
  tapToOpen: boolean;
  unread: boolean | null;
  readDisabled: boolean;
  onToggleRead(): void;
  onOpen?: () => void;
  approval?: ApprovalState;
  onRespond(action: PermissionAction): void;
}) {
  const { t, locale } = useTranslation(messages);
  const progress = useInboxProgress(card);
  const kind = kinds[card.kind];
  const questions =
    card.permission && card.kind === "question" ? questionPreview(card.permission) : [];
  const actions = approvalActions(card);
  const inlineApproval = actions.length > 0;
  const openRow = tapToOpen ? onOpen : undefined;
  const foreground = { color: theme.colors.foreground, fontSize: 14, lineHeight: 20 };
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  const updatedAt = new Date(card.updatedAt);
  const minutes = Math.max(0, Math.floor((Date.now() - updatedAt.getTime()) / 60_000));
  const metadata = [
    {
      labelKey: "metadataAgent",
      icon: "Bot",
      value: card.workspaceName && card.workspaceName !== card.agentTitle ? card.agentTitle : null,
    },
    { labelKey: "metadataProject", icon: "FolderGit2", value: card.projectName },
    { labelKey: "metadataHost", icon: "Server", value: card.hostLabel },
  ] as const;

  function age() {
    if (!Number.isFinite(minutes)) return "";
    if (minutes < 1) return t("now");
    if (minutes < 60) return t("minutesAgo", { count: minutes });
    if (minutes < 1440) return t("hoursAgo", { count: Math.floor(minutes / 60) });
    return t("daysAgo", { count: Math.floor(minutes / 1440) });
  }

  const content = (
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <Icon
          name={kind.icon}
          size={14}
          color={card.kind === "failed" ? theme.colors.statusDanger : theme.colors.foregroundMuted}
        />
        <Text style={muted}>{t(card.progress ? "overdue" : card.kind)}</Text>
        {unread ? (
          <Text style={{ color: theme.colors.accent, fontSize: 11 }}>{t("unread")}</Text>
        ) : null}
        <Text
          accessibilityLabel={
            Number.isFinite(minutes) ? updatedAt.toLocaleString(locale) : card.updatedAt
          }
          style={[muted, { marginLeft: "auto" }]}
        >
          {age()}
        </Text>
      </View>
      <Text style={[foreground, { fontWeight: unread ? "600" : "400" }]}>
        {card.workspaceName ?? card.agentTitle}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2 }}>
        {metadata.map(({ labelKey, icon, value }) =>
          value ? (
            <View
              key={labelKey}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" }}
            >
              <Icon name={icon} size={12} color={theme.colors.foregroundMuted} />
              <Text
                accessibilityLabel={t(labelKey, { name: value })}
                numberOfLines={1}
                style={[muted, { flexShrink: 1 }]}
              >
                {value}
              </Text>
            </View>
          ) : null,
        )}
      </View>
      {card.kind === "question" && card.permission ? (
        <View style={{ gap: 6, paddingTop: 2 }}>
          <Text numberOfLines={3} style={foreground}>
            {questions[0]?.question ??
              card.permission.description ??
              card.permission.title ??
              t("agentQuestion")}
          </Text>
          {questions[0]?.options.length ? (
            <View style={{ gap: 4 }}>
              <Text style={muted}>
                {questions[0].multiSelect ? t("chooseMany") : t("chooseOne")} ·{" "}
                {t("options", { count: questions[0].options.length })}
              </Text>
              {questions[0].options.slice(0, 2).map((option, index) => (
                <Text key={index} numberOfLines={2} style={muted}>
                  • {option.label}
                  {option.description ? ` — ${option.description}` : ""}
                </Text>
              ))}
              {questions[0].options.length > 2 ? (
                <Text style={muted}>
                  {t("moreOptions", { count: questions[0].options.length - 2 })}
                </Text>
              ) : null}
            </View>
          ) : null}
          {questions.length > 1 ? (
            <Text style={muted}>{t("moreQuestions", { count: questions.length - 1 })}</Text>
          ) : null}
        </View>
      ) : null}
      {card.kind === "approval" && card.permission ? (
        <Text numberOfLines={inlineApproval ? undefined : 2} selectable style={foreground}>
          {card.permission.detail?.type === "edit"
            ? t("editFile", {
                file:
                  card.permission.detail.filePath.split(/[\\/]/).pop() ||
                  card.permission.detail.filePath,
              })
            : card.permission.description ||
              permissionSummary(card.permission) ||
              t("reviewInAgent")}
        </Text>
      ) : null}
      {card.kind === "failed" && card.error ? (
        <Text numberOfLines={3} style={foreground}>
          {card.error}
        </Text>
      ) : null}
      {card.kind === "attention" ? <Text style={foreground}>{t("agentWaiting")}</Text> : null}
      {progress ? (
        <View
          style={{
            marginTop: 2,
            paddingLeft: 8,
            borderLeftWidth: 2,
            borderLeftColor: theme.colors.foregroundMuted,
          }}
        >
          <Text
            numberOfLines={2}
            style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}
          >
            <Text style={{ fontWeight: "600" }}>{t("latestUpdate")}</Text>
            {"  "}
            {progress}
          </Text>
        </View>
      ) : null}
    </>
  );
  const readAction = (
    <InboxButton
      theme={theme}
      compact={compact || Boolean(openRow)}
      disabled={readDisabled}
      label={unread ? t("markRead") : t("markUnread")}
      onPress={onToggleRead}
      icon={unread ? "MailOpen" : "Mail"}
      variant="outline"
    >
      {openRow ? undefined : unread ? t("markRead") : t("markUnread")}
    </InboxButton>
  );

  return (
    <View
      testID={`inbox-row-${card.agentId}`}
      style={{
        padding: openRow ? 0 : compact ? 12 : 14,
        gap: openRow ? 0 : 6,
        backgroundColor: unread ? theme.colors.surface1 : theme.colors.surface0,
        borderLeftWidth: 3,
        borderLeftColor: unread ? theme.colors.accent : "transparent",
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      {openRow ? (
        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t("openHint")}
            onPress={openRow}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              padding: 12,
              paddingRight: 64,
              backgroundColor: pressed ? theme.colors.surface2 : undefined,
            })}
          >
            <View style={{ flex: 1, gap: 6 }}>{content}</View>
            <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
          <View
            pointerEvents="box-none"
            style={{ position: "absolute", right: 12, top: 0, bottom: 0, justifyContent: "center" }}
          >
            {readAction}
          </View>
        </View>
      ) : (
        content
      )}
      {!openRow || inlineApproval ? (
        <InboxActions
          card={card}
          actions={actions}
          approval={approval}
          onRespond={onRespond}
          theme={theme}
          compact={compact}
          padded={!!openRow}
        >
          {!openRow && onOpen ? (
            <InboxButton
              theme={theme}
              compact={compact}
              variant={inlineApproval ? "outline" : "solid"}
              icon={inlineApproval ? "ArrowUpRight" : kind.icon}
              onPress={onOpen}
            >
              {card.kind === "approval" && !inlineApproval ? t("reviewRequest") : t(kind.action)}
            </InboxButton>
          ) : null}
          {!openRow ? <View style={{ marginLeft: "auto" }}>{readAction}</View> : null}
        </InboxActions>
      ) : null}
    </View>
  );
}

export function approvalActions(card: InboxCard) {
  return card.kind === "approval" && card.permission ? directActions(card.permission) : [];
}

export function InboxActions({
  card,
  actions,
  theme,
  compact,
  approval,
  onRespond,
  padded,
  priority = false,
  children,
}: {
  card: InboxCard;
  actions: PermissionAction[];
  theme: PluginTheme;
  compact: boolean;
  approval?: ApprovalState;
  onRespond(action: PermissionAction): void;
  padded?: boolean;
  priority?: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation(messages);
  const inlineApproval = actions.length > 0;
  const [rawToken, setRawToken] = useState<string | null>(null);
  const token = inlineApproval ? readToken(card) : null;
  const raw = token !== null && rawToken === token;
  const toggle =
    inlineApproval && card.permission && approvalPreviewDetail(card.permission) ? (
      <InboxButton
        theme={theme}
        compact={compact}
        slim={priority}
        selected={raw}
        label={t(raw ? "hideRaw" : "showRaw")}
        icon={priority ? (raw ? "ChevronUp" : "ChevronDown") : undefined}
        onPress={() => setRawToken(raw ? null : token)}
      >
        {priority ? t("briefDetails") : t(raw ? "hideRaw" : "showRaw")}
      </InboxButton>
    ) : null;
  const pending = approval?.pending ?? null;
  const error = approval?.error;
  return (
    <View
      style={{
        gap: priority ? 4 : 6,
        ...(padded ? { paddingHorizontal: 12, paddingBottom: 12 } : {}),
      }}
    >
      {inlineApproval && card.permission ? (
        <ApprovalPreview
          theme={theme}
          priority={priority}
          raw={raw}
          toggle={priority ? null : toggle}
          permission={card.permission}
        />
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
          {"key" in error ? t(error.key) : t("responseError", { detail: error.detail })}
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: priority ? 8 : 6,
          paddingTop: priority ? 0 : 4,
          justifyContent: priority ? "flex-end" : "flex-start",
        }}
      >
        {priority && toggle && <View style={{ marginRight: "auto" }}>{toggle}</View>}
        {inlineApproval
          ? actions.map((action) => (
              <InboxButton
                key={action.id}
                theme={theme}
                compact={compact}
                slim={priority}
                disabled={pending !== null}
                variant={action.behavior === "allow" ? "solid" : "outline"}
                danger={action.behavior === "deny"}
                icon={action.behavior === "allow" ? "Check" : "X"}
                onPress={() => onRespond(action)}
              >
                {pending === action.id ? t("sending") : (action.label ?? t(action.behavior))}
              </InboxButton>
            ))
          : null}
        {children}
      </View>
    </View>
  );
}
