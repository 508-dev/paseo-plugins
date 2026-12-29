import { useEffect, useRef, useState, type RefObject } from "react";
import { View, Text, type FlatList } from "react-native";
import { getPaseoClient, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { TextInput, copyText } from "@getpaseo/plugin/client/ui";
import { archiveFinished, recheck, reply, reports } from "../shared/oversight";
import { readToken, type InboxCard } from "../shared/inbox-model";
import { InboxButton } from "./inbox-controls";
import { messages } from "./messages";
import { fingerprint, limitFailure, resting, snooze, stamp, type Snooze } from "./oversight";
import type { QueueRow } from "./queue";
import type { useAgentRows } from "./use-agent-rows";

type Agents = ReturnType<typeof useAgentRows>;
type Buttons = { theme: PluginScreenProps["theme"]; compact: boolean };
export function FollowUp({
  card,
  agents,
  ...buttons
}: Buttons & { card: InboxCard; agents: Agents }) {
  const { t } = useTranslation(messages);
  const [choice, setChoice] = useState<number>();
  const [status, setStatus] = useState<
    "sending" | "answered" | "outdated" | "unknownSend" | "copied"
  >();
  const lock = useRef(false);
  const ask = card.ask;
  const ink = { color: buttons.theme.colors.foreground, fontSize: 14 };
  const muted = { color: buttons.theme.colors.foregroundMuted, fontSize: 13 };
  const resume = card.progress?.stage === "limited" || limitFailure(card);
  const prompt = resume
    ? "Check whether the usage limit has cleared and continue the previously authorized task. Respect all prior limits and approvals."
    : "Check the reported delivery status and report the outcome via inbox_report. Do not merge or deploy based on this message.";
  async function send() {
    if (lock.current || agents.inbox.stale.has(card.hostId)) return;
    lock.current = true;
    setStatus("sending");
    try {
      const handle = getPaseoClient(card.hostId).agents.ref(card.agentId);
      if (ask) {
        if (choice === undefined || !(await reply(card, handle, choice))) {
          lock.current = false;
          setStatus("outdated");
          return;
        }
      } else {
        const current = await recheck(card, handle);
        if (
          !current ||
          current.updatedAt !== card.agentUpdatedAt ||
          !["idle", "error"].includes(current.status) ||
          (reports(current).ask && !resume) ||
          (card.progress &&
            JSON.stringify(reports(current).progress) !== JSON.stringify(card.progress))
        ) {
          lock.current = false;
          setStatus("outdated");
          return;
        }
        await handle.send(
          reports(current).ask
            ? "Check whether the usage limit has cleared. Keep the outstanding question open and wait for my answer before continuing."
            : prompt,
          {
            messageId: "action-inbox-" + fingerprint(card.key + readToken(card)),
          },
        );
      }
      setStatus("answered");
    } catch {
      setStatus("unknownSend");
    } finally {
      await agents.inbox.refreshHost(card.hostId);
    }
  }
  return (
    <View style={{ gap: 6, padding: ask ? 0 : 10 }}>
      {ask && (
        <Text style={muted}>
          {t("unblocks")} · {ask.unblocks}
        </Text>
      )}
      {card.progress && (
        <Text style={ink}>
          {t(card.progress.stage)} · {card.progress.detail}
        </Text>
      )}
      {ask &&
        !lock.current &&
        ask.options.map((option, i) => (
          <InboxButton
            key={option}
            {...buttons}
            icon={choice === i ? "Check" : undefined}
            selected={choice === i}
            variant="outline"
            onPress={() => setChoice(i)}
          >
            {option + (i === ask.recommended ? " · " + t("recommended") : "")}
          </InboxButton>
        ))}
      {!lock.current && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {ask && agents.openAgent && (
            <InboxButton {...buttons} onPress={() => agents.openAgent?.(card)}>
              {t("openAgent")}
            </InboxButton>
          )}
          {!ask && (
            <InboxButton
              {...buttons}
              icon="Copy"
              onPress={() =>
                void copyText(
                  [
                    card.workspaceName,
                    card.agentTitle,
                    card.progress?.detail ?? t("limited"),
                    prompt,
                  ]
                    .filter(Boolean)
                    .join("\n"),
                ).then(
                  () => setStatus("copied"),
                  () => setStatus("outdated"),
                )
              }
            >
              {t("handoff")}
            </InboxButton>
          )}
          <InboxButton
            {...buttons}
            variant="solid"
            disabled={!!ask && choice === undefined}
            onPress={() => void send()}
          >
            {t(ask ? "sendChoice" : resume ? "resumeWork" : "checkDelivery")}
          </InboxButton>
        </View>
      )}
      {status && (
        <Text accessibilityLiveRegion="polite" style={muted}>
          {t(status)}
        </Text>
      )}
    </View>
  );
}

export function useTriage(
  source: QueueRow[],
  scope: string,
  agents: Agents,
  list: RefObject<FlatList<QueueRow> | null>,
  stale: (r: QueueRow) => unknown,
  buttons: Buttons,
  canArchive: boolean,
) {
  const { t } = useTranslation(messages);
  const pref = agents.preferences;
  const records = pref.status === "ready" ? (pref.values.snoozes ?? {}) : {};
  const now = Date.now();
  const [enabled, enable] = useState(false);
  const [show, showAll] = useState(false);
  const [focus, setFocus] = useState("");
  const [checked, check] = useState<Record<string, string>>({});
  const [confirmedSelection, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState("");
  const saving = useRef(false);
  const oldIndex = useRef(0);
  const rows = show
    ? source
    : source.filter((r) => !!stale(r) || !resting(r, records[fingerprint(r.key)], now));
  const idx = rows.findIndex((r) => r.key === focus);
  const index = idx >= 0 ? idx : Math.min(oldIndex.current, Math.max(0, rows.length - 1));
  const current = rows[index];
  const selected = rows.flatMap((row) =>
    "agent" in row && row.agent.kind === "review" && checked[row.key] === stamp(row) && !stale(row)
      ? [row.agent]
      : [],
  );
  const selection = JSON.stringify(selected.map((c) => [c.key, readToken(c)]));
  const confirm = confirmedSelection === selection;
  useEffect(() => {
    setConfirm("");
  }, [selection]);
  useEffect(() => {
    setFocus("");
    oldIndex.current = 0;
    check({});
    showAll(false);
    notify("");
    setConfirm("");
  }, [scope]);
  function move(i: number) {
    if (!rows.length) return;
    const next = Math.min(rows.length - 1, Math.max(0, i));
    oldIndex.current = next;
    setFocus(rows[next].key);
    list.current?.scrollToIndex({ index: next, animated: false, viewPosition: 0 });
  }
  useEffect(() => {
    if (enabled && current && idx < 0) move(index);
    else if (idx >= 0) oldIndex.current = idx;
  }, [enabled, current?.key, idx, focus, index]);
  async function change(row: QueueRow, condition?: Snooze["condition"]) {
    if (pref.status !== "ready" || pref.saving || saving.current) return;
    saving.current = true;
    try {
      const next = Object.fromEntries(
        Object.entries(records).filter(([, s]) => s.until > Date.now()),
      );
      const key = fingerprint(row.key);
      if (condition) next[key] = snooze(row, condition);
      else delete next[key];
      if (!(await pref.save({ ...pref.values, snoozes: next }, pref.revision)))
        notify(t("savePreferencesError"));
    } finally {
      saving.current = false;
    }
  }
  async function archive() {
    if (!confirm || saving.current) return;
    saving.current = true;
    setBusy(true);
    let count = 0;
    try {
      for (const c of selected) {
        try {
          if (await archiveFinished(c, getPaseoClient(c.hostId).agents.ref(c.agentId))) count++;
        } catch {
          /* verify remaining rows independently */
        }
      }
      notify(t("archived") + " · " + count + " / " + selected.length);
      await Promise.all(
        [...new Set(selected.map((c) => c.hostId))].map((id) => agents.inbox.refreshHost(id)),
      );
    } finally {
      setConfirm("");
      check({});
      saving.current = false;
      setBusy(false);
    }
  }
  const hidden = source.filter((r) => resting(r, records[fingerprint(r.key)], now)).length;
  const toolbar = (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
      <InboxButton
        {...buttons}
        slim
        icon="ListChecks"
        selected={enabled}
        onPress={() => {
          enable(!enabled);
          check({});
          setConfirm("");
          setFocus(current?.key ?? "");
          notify("");
        }}
      >
        {t("triage")}
      </InboxButton>
      {!!hidden && (
        <InboxButton {...buttons} slim selected={show} onPress={() => showAll(!show)}>
          {t("snoozed") + " · " + hidden}
        </InboxButton>
      )}
      {enabled && (
        <>
          {!buttons.compact && (
            <TextInput
              accessibilityLabel={t("keys")}
              autoFocus
              value=""
              placeholder="J / K"
              placeholderTextColor={buttons.theme.colors.foregroundMuted}
              style={{ width: 58, color: buttons.theme.colors.foreground }}
              onChangeText={(key) => {
                if (/^[jk]$/i.test(key)) move(index + (key.toLowerCase() === "j" ? 1 : -1));
              }}
            />
          )}
          <InboxButton
            {...buttons}
            icon="ChevronUp"
            label={t("previous")}
            disabled={!index}
            onPress={() => move(index - 1)}
          />
          <Text style={{ color: buttons.theme.colors.foreground }}>
            {rows.length ? index + 1 : 0}/{rows.length}
          </Text>
          <InboxButton
            {...buttons}
            icon="ChevronDown"
            label={t("nextItem")}
            disabled={index >= rows.length - 1}
            onPress={() => move(index + 1)}
          />
          {canArchive && selected.length > 0 && (
            <InboxButton
              {...buttons}
              danger
              variant="outline"
              disabled={busy}
              onPress={() => (confirm ? void archive() : setConfirm(selection))}
            >
              {t(confirm ? "confirmArchive" : "archive") + " · " + selected.length}
            </InboxButton>
          )}
        </>
      )}
      {!!notice && <Text style={{ color: buttons.theme.colors.foreground }}>{notice}</Text>}
    </View>
  );
  function controls(row: QueueRow, i: number) {
    if (!enabled || stale(row) || "project" in row) return null;
    const active = resting(row, records[fingerprint(row.key)], now);
    const native =
      "agent" in row && (row.agent.kind === "approval" || row.agent.kind === "attention");
    return (
      <View
        style={{
          flexDirection: "row",
          gap: 5,
          alignItems: "center",
          flexWrap: "wrap",
          borderTopWidth: index === i ? 2 : 0,
          borderTopColor: buttons.theme.colors.accent,
        }}
      >
        <InboxButton {...buttons} slim selected={index === i} onPress={() => move(i)}>
          {"#" + (i + 1)}
        </InboxButton>
        {canArchive && "agent" in row && row.agent.kind === "review" && (
          <InboxButton
            {...buttons}
            slim
            disabled={busy}
            selected={checked[row.key] === stamp(row)}
            onPress={() =>
              check({ ...checked, [row.key]: checked[row.key] === stamp(row) ? "" : stamp(row) })
            }
          >
            {t("select")}
          </InboxButton>
        )}
        {active ? (
          <InboxButton {...buttons} slim onPress={() => void change(row)}>
            {t("wake")}
          </InboxButton>
        ) : (
          !native && (
            <>
              <InboxButton
                {...buttons}
                slim
                icon="Clock"
                onPress={() => void change(row, "tomorrow")}
              >
                {t("tomorrow")}
              </InboxButton>
              {"pr" in row && (
                <InboxButton {...buttons} slim onPress={() => void change(row, "changed")}>
                  {t("untilChanged")}
                </InboxButton>
              )}
              {"pr" in row && row.pr.status === "checking" && !row.pr.issues.length && (
                <InboxButton {...buttons} slim onPress={() => void change(row, "checks")}>
                  {t("untilChecks")}
                </InboxButton>
              )}
            </>
          )
        )}
      </View>
    );
  }
  return { rows, toolbar, controls, enabled, hidden };
}

export function OutcomeSummary({
  reports,
  decisions,
  blocked,
  limits,
  incomplete,
  open,
  review,
  ...buttons
}: Buttons & {
  reports: ReturnType<typeof import("./oversight").outcomes>;
  decisions: number;
  blocked: number;
  limits: number;
  incomplete: boolean;
  open?: (host: string, id: string) => void;
  review: () => void;
}) {
  const { t } = useTranslation(messages);
  const [expanded, toggle] = useState(false);
  if (!reports.length && !blocked) return null;
  const totals = new Map<string, number>();
  for (const { report } of reports) totals.set(report.stage, (totals.get(report.stage) ?? 0) + 1);
  const muted = { fontSize: 13, color: buttons.theme.colors.foregroundMuted };
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 6, gap: 5 }}>
      <Text style={{ color: buttons.theme.colors.foreground, fontSize: 14, lineHeight: 20 }}>
        {t("briefOutcomes", { decisions, blocked })}{" "}
        {limits ? t("limitCount", { total: limits }) : ""}
      </Text>
      {!!reports.length && (
        <Text style={muted}>
          {t("lastDay")} ·{" "}
          {[...totals]
            .map(([stage, n]) => t(stage as (typeof reports)[number]["report"]["stage"]) + " " + n)
            .join(" · ")}
        </Text>
      )}
      {incomplete && <Text style={muted}>{t("partialReport")}</Text>}
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        {!!blocked && (
          <InboxButton {...buttons} slim variant="outline" onPress={review}>
            {t("reviewBlocks")}
          </InboxButton>
        )}
        {!!reports.length && (
          <InboxButton
            {...buttons}
            slim
            icon={expanded ? "ChevronUp" : "ChevronDown"}
            onPress={() => toggle(!expanded)}
          >
            {t("reports")}
          </InboxButton>
        )}
      </View>
      {expanded &&
        reports.map(({ worker, report }) => (
          <View
            key={JSON.stringify([worker.hostId, worker.agentId])}
            style={{
              gap: 4,
              borderTopWidth: 1,
              borderTopColor: buttons.theme.colors.border,
              paddingVertical: 6,
            }}
          >
            <Text style={muted}>
              {worker.projectName} · {worker.hostLabel} · {worker.title} ·{" "}
              {new Date(report.at).toLocaleString()}
            </Text>
            <Text style={{ color: buttons.theme.colors.foreground }}>
              {t(report.stage)} · {report.detail}
            </Text>
            {open && (
              <InboxButton {...buttons} slim onPress={() => open(worker.hostId, worker.agentId)}>
                {t("openAgent")}
              </InboxButton>
            )}
          </View>
        ))}
    </View>
  );
}
