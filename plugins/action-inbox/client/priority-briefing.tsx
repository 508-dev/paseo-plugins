import { useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { generateBriefing } from "../shared/briefing";
import type { ActionRow } from "./next-actions";
import { messages } from "./messages";
import { InboxButton, InboxSwitch } from "./inbox-controls";

import { candidates, decision, facts } from "./briefing-model";

export function PriorityBriefing({
  rows,
  hostName,
  allHosts,
  generate,
  enabled,
  ready,
  saving,
  toggle,
  theme,
  compact,
  focus,
}: {
  rows: ActionRow[];
  hostName: string;
  allHosts: boolean;
  generate(input: RpcInput<typeof generateBriefing>): Promise<RpcOutput<typeof generateBriefing>>;
  enabled: boolean;
  ready: boolean;
  saving: boolean;
  toggle(value: boolean): void;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  focus(key: string): void;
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
  if (!items.length) return null;
  const picks = current?.picks ?? items.slice(0, 2).map((_, index) => ({ index, sentence: "" }));
  const waiting = rows.filter(decision).length;
  const oldest = items.find(decision);
  const otherDecision = oldest && !picks.some((p) => decision(items[p.index])) ? oldest : null;
  const buttons = { theme, compact };
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
        gap: 6,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "600" }}
      >
        {t("briefHeading")}
      </Text>
      <Text style={{ color: theme.colors.foreground }}>
        {t("briefWaiting", { count: waiting })}
      </Text>
      {picks.map((pick) => {
        const row = items[pick.index];
        const label =
          "agent" in row
            ? t(row.agent.kind) + " · " + (row.agent.workspaceName || row.agent.projectName)
            : row.pr.repository + " #" + row.pr.number;
        return (
          <View key={row.key} style={{ alignItems: "flex-start" }}>
            {pick.sentence ? (
              <Text style={{ color: theme.colors.foreground }}>{pick.sentence}</Text>
            ) : null}
            <InboxButton {...buttons} variant="outline" onPress={() => focus(row.key)}>
              {label}
            </InboxButton>
          </View>
        );
      })}
      {otherDecision && (
        <View style={{ alignItems: "flex-start" }}>
          <InboxButton {...buttons} variant="outline" onPress={() => focus(otherDecision.key)}>
            {t("reviewRequest")}
          </InboxButton>
        </View>
      )}
      {current?.failed && (
        <Text accessibilityRole="alert" style={{ color: theme.colors.foregroundMuted }}>
          {t("briefFailed")}
        </Text>
      )}
      <View style={{ alignItems: "flex-start" }}>
        <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>
          {t(allHosts ? "briefDisclosureAll" : "briefDisclosure", { host: hostName })}
        </Text>
        <InboxSwitch
          {...buttons}
          label={t("briefAuto")}
          value={enabled}
          disabled={saving}
          onValueChange={toggle}
        />
        {pending && (
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("briefGenerating")}</Text>
        )}
        {!current?.picks && (
          <InboxButton
            {...buttons}
            variant="outline"
            disabled={pending || !ready || !foreground}
            onPress={() => void run()}
          >
            {t("briefGenerate")}
          </InboxButton>
        )}
      </View>
      {current?.picks && (
        <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
          {t("briefAttribution", { model: current.model ?? "" })}
        </Text>
      )}
    </View>
  );
}
