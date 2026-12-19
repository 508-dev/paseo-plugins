import { type ReactNode, useEffect, useRef, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { generateBriefing, briefingStatus } from "../shared/briefing";
import type { InboxCard } from "../shared/inbox-model";
import type { ActionRow, HostedPr } from "../shared/next-actions";
import { messages } from "./messages";
import { Icon } from "@getpaseo/plugin/client/ui";
import { InboxButton, InboxSwitch } from "./inbox-controls";

import { candidates, decision, facts, priorityRows } from "../shared/briefing-model";

function workspaceLabel(row: ActionRow) {
  return "agent" in row
    ? row.agent.workspaceName || row.agent.projectName
    : row.pr.repository + " #" + row.pr.number;
}

export function PriorityBriefing({
  rows,
  hostName,
  allHosts,
  generate,
  getStatus,
  enabled,
  ready,
  saving,
  toggle,
  theme,
  compact,
  openAgent,
  openPr,
  renderControls,
}: {
  rows: ActionRow[];
  hostName: string;
  allHosts: boolean;
  getStatus(): Promise<RpcOutput<typeof briefingStatus>>;
  generate(input: RpcInput<typeof generateBriefing>): Promise<RpcOutput<typeof generateBriefing>>;
  enabled: boolean;
  ready: boolean;
  saving: boolean;
  toggle(value: boolean): void;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  openAgent?: (card: InboxCard) => void;
  openPr(pr: HostedPr): void;
  renderControls(row: ActionRow): ReactNode;
}) {
  const { t, locale } = useTranslation(messages);
  const items = candidates(rows);
  const input = { locale, items: items.map(facts) };
  const key = JSON.stringify([hostName, items.map((r) => r.key), input]);
  const [response, setResponse] = useState<{
    key: string;
    picks?: { index: number; sentence: string }[];
    model?: string;
    failed?: boolean;
  }>();
  const [pending, setPending] = useState(false);
  const current = response?.key === key ? response : undefined;
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const attempted = useRef(false);
  const request = useRef({ key, input, generate });
  request.current = { key, input, generate };
  const sequence = useRef(0);
  async function run() {
    const id = ++sequence.current;
    attempted.current = true;
    const snapshot = request.current;
    setPending(true);
    try {
      const result = await snapshot.generate(snapshot.input);
      if (id === sequence.current) setResponse({ key: snapshot.key, ...result });
    } catch {
      if (id === sequence.current) setResponse({ key: snapshot.key, failed: true });
    } finally {
      if (id === sequence.current) setPending(false);
    }
  }
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"));
    return () => sub?.remove();
  }, []);
  useEffect(() => {
    if (!enabled) {
      attempted.current = false;
      return;
    }
    if (!foreground || !ready || !items.length || attempted.current) return;
    const timer = setTimeout(() => {
      if (!attempted.current) void run();
    }, 500);
    return () => clearTimeout(timer);
  }, [enabled, foreground, ready, key, items.length]);
  const [sharing, setSharing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<RpcOutput<typeof briefingStatus> | null>();
  const statusRequest = useRef(getStatus);
  statusRequest.current = getStatus;
  useEffect(() => {
    if (!expanded || pending || !foreground) return;
    let active = true;
    setStatus(undefined);
    void statusRequest.current().then(
      (value) => {
        if (active) setStatus(value);
      },
      () => {
        if (active) setStatus(null);
      },
    );
    return () => {
      active = false;
    };
  }, [expanded, pending, foreground]);
  const failure = status?.lastFailure;
  if (!items.length) return null;
  const waiting = rows.filter(decision).length;
  const buttons = { theme, compact };
  const {
    foreground: ink,
    foregroundMuted,
    surface1,
    surface2,
    border,
    accent,
    statusDanger,
  } = theme.colors;
  const muted = { fontSize: 13, color: foregroundMuted };
  const aiLabel = pending
    ? t("briefGenerating")
    : current?.failed
      ? t("briefUnavailable")
      : current?.picks
        ? t("briefSorted")
        : t("briefSettings");
  return (
    <View
      style={{
        backgroundColor: surface1,
        borderRadius: 10,
        paddingHorizontal: 10,
        paddingVertical: compact ? 0 : 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
        <Text
          accessibilityRole="header"
          style={{ flex: 1, color: ink, fontSize: 15, fontWeight: "600" }}
        >
          {waiting
            ? t("briefWaiting", { count: waiting })
            : rows.every((r) => "agent" in r && r.agent.kind === "review")
              ? t("review") + " · " + rows.length
              : t("briefHeading")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={
            aiLabel === t("briefSettings") ? aiLabel : aiLabel + " · " + t("briefSettings")
          }
          onPress={() => setExpanded((v) => !v)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            minHeight: compact ? 44 : 34,
            gap: 5,
            maxWidth: "55%",
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Icon name="Sparkles" size={14} color={foregroundMuted} />
          <Text style={{ ...muted, flexShrink: 1 }}>{aiLabel}</Text>
          <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={foregroundMuted} />
        </Pressable>
      </View>
      {expanded && (
        <View
          style={{
            gap: 4,
            alignItems: "flex-start",
            padding: 10,
            backgroundColor: surface2,
            borderRadius: 6,
            marginBottom: 6,
          }}
        >
          <Text style={{ ...muted, color: ink, fontWeight: "600" }}>
            {current?.model
              ? t("briefAttribution", { model: current.model })
              : status?.model
                ? t("briefModel", { model: status.model })
                : status === undefined
                  ? "…"
                  : t("briefNoModel")}
          </Text>
          <InboxSwitch
            {...buttons}
            label={t("briefAuto")}
            value={enabled}
            disabled={saving}
            onValueChange={toggle}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: sharing }}
            onPress={() => setSharing((v) => !v)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              minHeight: compact ? 44 : 32,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text style={muted}>{t("briefSharing")}</Text>
            <Icon name={sharing ? "ChevronUp" : "ChevronDown"} size={14} color={foregroundMuted} />
          </Pressable>
          {sharing && (
            <>
              <Text style={muted}>
                {t(allHosts ? "briefDisclosureAll" : "briefDisclosure", { host: hostName })}
              </Text>
            </>
          )}
          {failure && (current?.failed || sharing) && (
            <Text style={muted}>
              {t("briefLastError")} · {new Date(failure.at).toLocaleString(locale)}
              {failure.model && failure.model !== (current?.model ?? status?.model)
                ? " · " + failure.model
                : ""}
              {"\n"}
              {t(
                (
                  {
                    catalog: "briefCatalog",
                    unavailable: "briefNoModel",
                    busy: "briefBusy",
                    timeout: "briefTimeout",
                    login: "briefLogin",
                    limit: "briefLimit",
                    runner: "briefRunner",
                    invalid: "briefInvalid",
                  } as const
                )[failure.reason],
              )}
            </Text>
          )}
          {current?.failed && !failure && (
            <Text accessibilityRole="alert" style={muted}>
              {t("briefFailed")}
            </Text>
          )}
          {!current?.picks && (
            <InboxButton
              slim
              {...buttons}
              variant="outline"
              disabled={pending || !ready || !foreground}
              onPress={() => void run()}
            >
              {t("briefGenerate")}
            </InboxButton>
          )}
        </View>
      )}
      {priorityRows(items, current?.picks).map(({ row, sentence }) => {
        const agent = "agent" in row ? row.agent : null;
        const kind = agent?.kind ?? "pr";
        const icon = {
          question: "MessageCircle",
          attention: "MessageCircle",
          approval: "ShieldCheck",
          review: "CheckCheck",
          failed: "CircleAlert",
          pr: "GitPullRequest",
        }[kind];
        const workspace = workspaceLabel(row);
        const title =
          agent?.permission?.description ||
          sentence ||
          ("agent" in row ? row.agent.agentTitle : row.pr.title);
        const source = "agent" in row ? row.agent : row.pr;
        const duplicate =
          allHosts &&
          rows.some((other) => {
            const peer = "agent" in other ? other.agent : other.pr;
            return peer.hostId !== source.hostId && workspace === workspaceLabel(other);
          });
        const label = duplicate ? workspace + " · " + source.hostLabel : workspace;
        const controls = renderControls(row);
        const action = t(
          (
            {
              question: "answer",
              approval: controls ? "openAgent" : "reviewRequest",
              attention: "openAgent",
              failed: "inspect",
              review: "reviewWork",
              pr: "prOpenLink",
            } as const
          )[kind],
        );
        const open =
          "pr" in row ? () => openPr(row.pr) : openAgent ? () => openAgent(row.agent) : undefined;
        const pull = kind === "pr";
        return (
          <View
            key={row.key}
            style={{
              borderTopWidth: 1,
              borderColor: border,
              ...(pull
                ? { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 4 }
                : {}),
              paddingVertical: pull ? 3 : 0,
            }}
          >
            <Pressable
              accessibilityRole={kind === "pr" ? "link" : "button"}
              disabled={!open}
              accessibilityLabel={[action, label, title].join(" · ")}
              onPress={open}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: compact ? 6 : 10,
                ...(pull ? { flexGrow: 1, flexBasis: compact ? 164 : 320 } : {}),
                paddingHorizontal: 4,
                paddingVertical: compact ? 4 : 6,
                minHeight: compact ? 44 : 38,
                backgroundColor: pressed ? surface2 : "transparent",
              })}
            >
              <Icon
                name={icon}
                size={16}
                color={kind === "failed" ? statusDanger : decision(row) ? accent : foregroundMuted}
              />
              <View
                style={{
                  flex: 1,
                  flexDirection: compact ? "column" : "row",
                  gap: compact ? 2 : 14,
                  alignItems: compact ? "stretch" : "center",
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: ink,
                    fontSize: 14,
                    fontWeight: "600",
                    width: compact ? "100%" : "32%",
                  }}
                >
                  {label}
                </Text>
                <Text
                  numberOfLines={kind === "approval" && controls ? undefined : compact ? 2 : 1}
                  style={{ color: foregroundMuted, fontSize: 14, ...(!compact && { flex: 1 }) }}
                >
                  {title}
                </Text>
              </View>
              {open && (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    maxWidth: compact ? "34%" : "28%",
                  }}
                >
                  {!compact && (
                    <Text
                      style={{
                        color: accent,
                        fontSize: 13,
                        fontWeight: "600",
                        flexShrink: 1,
                        textAlign: "right",
                      }}
                    >
                      {action}
                    </Text>
                  )}
                  <Icon name="ArrowUpRight" size={14} color={accent} />
                </View>
              )}
            </Pressable>
            {controls && (
              <View
                style={
                  pull
                    ? { maxWidth: "100%", marginLeft: "auto", gap: 4 }
                    : { paddingBottom: 5, gap: 4 }
                }
              >
                {controls}
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}
