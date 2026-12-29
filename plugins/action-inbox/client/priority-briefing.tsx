import { type ReactNode, useEffect, useRef, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { generateBriefing, briefingStatus } from "../shared/briefing";

import type { ActionRow } from "../shared/next-actions";
import { messages } from "./messages";
import { Icon } from "@getpaseo/plugin/client/ui";
import { InboxButton, InboxSwitch } from "./inbox-controls";

import { candidates, facts } from "../shared/briefing-model";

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
  children,
  summary,
  onHints,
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
  children: ReactNode;
  summary: string;
  onHints(hints: Map<string, string>): void;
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
    if (!expanded || pending || !foreground || !ready) return;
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
  }, [expanded, pending, foreground, ready]);
  const failure = status?.lastFailure;
  useEffect(() => {
    const hints = new Map<string, string>();
    for (const pick of current?.picks ?? []) {
      const row = items[pick.index];
      if (row) hints.set(row.key, pick.sentence);
    }
    onHints(hints);
  }, [current, key, onHints]);
  const buttons = { theme, compact };
  const { foreground: ink, foregroundMuted, surface1, surface2 } = theme.colors;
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
          {summary}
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
          {children}
          {!current?.picks && !!items.length && (
            <InboxButton
              slim
              {...buttons}
              variant="outline"
              disabled={pending || !ready || !foreground || !items.length}
              onPress={() => void run()}
            >
              {t("briefGenerate")}
            </InboxButton>
          )}
        </View>
      )}
    </View>
  );
}
