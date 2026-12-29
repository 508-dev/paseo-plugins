import { groupsFor } from "./oversight";
import { FollowUp } from "./triage";
import type { HostedPr } from "../shared/next-actions";
import { useEffect, useState } from "react";
import { Pressable, Text, View, ScrollView } from "react-native";
import {
  getPaseoClient,
  useHosts,
  useTranslation,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { messages } from "./messages";
import { InboxButton, InboxFilter, type FilterOption } from "./inbox-controls";
import type { useAgentRows } from "./use-agent-rows";
import { readSteps, sections, type Project, type Section } from "./queue";
import {
  isUnread,
  permissionSummary,
  questionPreview,
  type InboxCard,
} from "../shared/inbox-model";

type Props = Pick<PluginScreenProps, "theme" | "layout">;
type Agents = ReturnType<typeof useAgentRows>;
export function QueueTabs({
  theme,
  layout,
  counts,
  section,
  onChange,
}: Props & {
  counts: Record<Section, number | string>;
  section: Section;
  onChange(s: Section): void;
}) {
  const { t } = useTranslation(messages);
  return (
    <View style={{ flexDirection: "row", width: "100%", gap: layout.compact ? 2 : 16 }}>
      {sections.map((s) => (
        <Pressable
          key={s}
          accessibilityRole="tab"
          accessibilityState={{ selected: s === section }}
          onPress={() => onChange(s)}
          style={{
            flex: layout.compact ? 1 : undefined,
            alignItems: "center",
            justifyContent: "center",
            minHeight: 44,
            borderBottomWidth: 2,
            borderBottomColor: s === section ? theme.colors.accent : "transparent",
          }}
        >
          <Text
            style={{
              textAlign: "center",
              fontSize: layout.compact ? 12 : 14,
              fontWeight: s === section ? "700" : "500",
              color: s === section ? theme.colors.accent : theme.colors.foregroundMuted,
            }}
          >
            {t(s)} {counts[s]}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export function LoopSettings({ agents, theme, layout }: Props & { agents: Agents }) {
  const { t } = useTranslation(messages);
  const hosts = useHosts();
  const [options, setOptions] = useState<FilterOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const online = JSON.stringify(
    hosts.filter((h) => h.status === "online").map((h) => [h.serverId, h.label]),
  );
  useEffect(() => {
    let active = true;
    async function discover() {
      const found: FilterOption[] = [];
      setLoading(true);
      setError(false);
      await Promise.all(
        (JSON.parse(online) as [string, string][]).map(async ([hostId, label]) => {
          try {
            let cursor: string | undefined;
            const seen = new Set<string>();
            do {
              const result = await getPaseoClient(hostId).workspaces.list({
                page: { limit: 100, ...(cursor ? { cursor } : {}) },
              });
              if (!active) return;
              for (const w of result.entries)
                if (readSteps(w.metadata?.pendingHumanActions, hostId, label, w.id) !== null)
                  found.push({
                    value: JSON.stringify([hostId, w.id]),
                    label: w.name,
                    description: label,
                  });
              cursor = result.pageInfo.nextCursor ?? undefined;
              if (cursor && seen.has(cursor)) throw new Error();
              if (cursor) seen.add(cursor);
            } while (cursor && active);
          } catch {
            if (active) setError(true);
          }
        }),
      );
      if (active) {
        setOptions(found);
        setLoading(false);
      }
    }
    void discover();
    return () => {
      active = false;
    };
  }, [online]);
  const pref = agents.preferences;
  if (pref.status !== "ready") return null;
  const source = pref.values.loopSource;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      <InboxFilter
        title={t("loopSource")}
        allLabel={t("loopOff")}
        selectedLabel={t("loopSource")}
        filterTitle={t("loopSource")}
        compact={layout.compact}
        theme={theme}
        value={source ? JSON.stringify([source.hostId, source.workspaceId]) : null}
        options={options}
        onChange={(value) => {
          const [hostId, workspaceId] = value ? JSON.parse(value) : [];
          if (!pref.saving)
            void pref.save(
              { ...pref.values, loopSource: value ? { hostId, workspaceId } : undefined },
              pref.revision,
            );
        }}
      />
      {loading || error || !options.length ? (
        <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
          {t(loading ? "loadingAgents" : error ? "loopError" : "noLoop")}
        </Text>
      ) : null}
    </View>
  );
}

export function ProjectRow({
  theme,
  layout,
  project,
  activeOnly,
  prs,
  cards,
  open,
  expanded,
  toggle,
}: Props & {
  project: Project;
  activeOnly: boolean;
  prs: HostedPr[];
  cards: InboxCard[];
  open?: (id: string) => void;
  expanded: boolean;
  toggle(): void;
}) {
  const { t } = useTranslation(messages);
  const ink = { color: theme.colors.foreground },
    muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  return (
    <View
      style={{ backgroundColor: theme.colors.surface1, borderRadius: 8, paddingHorizontal: 12 }}
    >
      <Pressable
        disabled={activeOnly || !project.workers.length}
        accessibilityRole={!activeOnly && project.workers.length ? "button" : undefined}
        accessibilityState={activeOnly ? undefined : { expanded }}
        onPress={toggle}
        style={{ gap: 6, paddingVertical: 12 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ ...ink, fontWeight: "600", flexShrink: 1 }}>{project.projectName}</Text>
          <Text style={muted}>{project.hostLabel}</Text>
          {!activeOnly && !!project.workers.length && (
            <View style={{ marginLeft: "auto" }}>
              <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={muted.color} />
            </View>
          )}
        </View>
        {!activeOnly && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {sections
              .filter((s) => project.counts[s])
              .map((s) => (
                <Text
                  key={s}
                  style={{
                    ...muted,
                    color:
                      s === "needsYou" && project.counts[s] ? theme.colors.accent : muted.color,
                  }}
                >
                  {t(s)} {project.counts[s]}
                </Text>
              ))}
          </View>
        )}
      </Pressable>
      {(activeOnly || expanded) &&
        groupsFor(project, prs, cards).map((group) => (
          <View key={group.key}>
            {!!group.label && group.label !== project.projectName && (
              <Text style={{ ...muted, paddingVertical: 6, fontWeight: "600" }}>{group.label}</Text>
            )}
            {group.members.map(({ worker: w, state }) => (
              <Pressable
                key={w.agentId}
                disabled={!open}
                onPress={() => open?.(w.agentId)}
                accessibilityRole="button"
                style={{
                  paddingLeft: !activeOnly && w.parent ? 14 : 0,
                  flexDirection: "row",
                  alignItems: "center",
                  minHeight: layout.compact ? 44 : 36,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.border,
                  gap: 6,
                }}
              >
                <Icon
                  name={w.running ? "Activity" : "Bot"}
                  size={14}
                  color={w.running ? theme.colors.accent : muted.color}
                />
                <Text style={{ ...ink, flex: 1 }}>{w.title}</Text>
                <Text style={muted}>
                  {project.managers.some((m) => m.agentId === w.agentId)
                    ? t("manager") + " · "
                    : ""}
                  {state ? t(state) : w.running && !activeOnly ? t("running") : ""}{" "}
                  {open ? "↗" : ""}
                </Text>
              </Pressable>
            ))}
          </View>
        ))}
    </View>
  );
}

export function DecisionRow({
  agents,
  theme,
  layout,
  card,
  showContext,
  expanded,
  hint,
}: Props & {
  agents: Agents;
  card: InboxCard;
  showContext?: () => void;
  expanded: boolean;
  hint?: string;
}) {
  const { t } = useTranslation(messages);
  const p = card.permission;
  const questions = p && card.kind === "question" ? questionPreview(p) : [];
  const detail = p?.detail;
  const title =
    card.ask?.question ||
    questions[0]?.question ||
    p?.description ||
    (detail?.type === "edit"
      ? t("editFile", { file: detail.filePath.split("/").pop() || detail.filePath })
      : p && permissionSummary(p)) ||
    t("agentWaiting");
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(card.updatedAt)) / 60000));
  const age =
    minutes < 1
      ? t("now")
      : minutes < 60
        ? t("minutesAgo", { count: minutes })
        : minutes < 1440
          ? t("hoursAgo", { count: Math.floor(minutes / 60) })
          : t("daysAgo", { count: Math.floor(minutes / 1440) });
  const buttons = { theme, compact: layout.compact };
  const open = agents.openAgent;
  const preview = agents.renderApproval(card);
  const unread = agents.readReady && isUnread(card, agents.read);
  const muted = { fontSize: 12, color: theme.colors.foregroundMuted };
  return (
    <View
      style={{
        padding: 12,
        gap: 7,
        backgroundColor: theme.colors.surface1,
        borderRadius: 8,
        borderLeftWidth: 3,
        borderLeftColor: unread ? theme.colors.accent : theme.colors.border,
      }}
    >
      <View>
        <Pressable
          disabled={!open}
          accessibilityRole={open ? "button" : undefined}
          onPress={() => open?.(card)}
          style={{ gap: 9 }}
        >
          <View style={{ gap: 5, paddingRight: layout.compact ? 50 : 42, minHeight: 44 }}>
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                columnGap: 9,
                rowGap: 5,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  maxWidth: "100%",
                  backgroundColor: theme.colors.surface2,
                  paddingHorizontal: 7,
                  paddingVertical: 3,
                  borderRadius: 5,
                }}
              >
                <Icon name="FolderGit2" size={13} color={theme.colors.accent} />
                <Text
                  accessibilityLabel={t("metadataProject", { name: card.projectName })}
                  style={{
                    fontWeight: "600",
                    fontSize: 13,
                    flexShrink: 1,
                    color: theme.colors.foreground,
                  }}
                >
                  {card.projectName}
                </Text>
              </View>
              {!!card.workspaceName && card.workspaceName !== card.projectName && (
                <Text
                  style={{
                    maxWidth: "100%",
                    fontWeight: "600",
                    fontSize: 15,
                    lineHeight: 20,
                    color: theme.colors.foreground,
                  }}
                >
                  {card.workspaceName}
                </Text>
              )}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" }}
              >
                <Icon name="Server" size={12} color={muted.color} />
                <Text
                  accessibilityLabel={t("metadataHost", { name: card.hostLabel })}
                  style={{ ...muted, flexShrink: 1 }}
                >
                  {card.hostLabel}
                </Text>
                {Number.isFinite(minutes) && <Text style={muted}>· {age}</Text>}
              </View>
              {card.agentTitle !== card.workspaceName && card.agentTitle !== card.projectName && (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    flexGrow: 1,
                    flexBasis: 105,
                    maxWidth: "100%",
                  }}
                >
                  <Icon name="Bot" size={13} color={muted.color} />
                  <Text
                    numberOfLines={1}
                    accessibilityLabel={t("metadataAgent", { name: card.agentTitle })}
                    style={{ ...muted, flex: 1 }}
                  >
                    {card.agentTitle}
                  </Text>
                </View>
              )}
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
            <View style={{ paddingTop: 3 }}>
              <Icon
                name={card.kind === "approval" ? "ShieldCheck" : "MessageCircle"}
                color={theme.colors.accent}
                size={15}
              />
            </View>
            <Text
              style={{
                flex: 1,
                fontSize: 14,
                lineHeight: 21,
                fontWeight: "400",
                color: theme.colors.foreground,
              }}
            >
              {title}
            </Text>
          </View>
        </Pressable>
        <View style={{ position: "absolute", right: 0, top: 0 }}>
          <InboxButton
            {...buttons}
            icon={unread ? "MailOpen" : "Mail"}
            label={t(unread ? "markRead" : "markUnread")}
            disabled={!agents.readReady || agents.preferences.saving}
            onPress={() => void agents.toggleRead(card)}
          />
        </View>
      </View>
      {p?.description && p.description !== title && <Text style={muted}>{p.description}</Text>}
      {!expanded && questions.length > 1 && (
        <Text style={muted}>{t("moreQuestions", { count: questions.length - 1 })}</Text>
      )}
      {expanded &&
        questions.map((q, i) => (
          <View key={i} style={{ gap: 3 }}>
            {i > 0 && <Text style={{ color: theme.colors.foreground }}>{q.question}</Text>}
            {q.options.map((o, j) => (
              <Text key={j} style={muted}>
                • {o.label} {o.description}
              </Text>
            ))}
          </View>
        ))}
      {hint && <Text style={muted}>✦ {hint}</Text>}
      {card.ask && <FollowUp {...buttons} agents={agents} card={card} />}
      {preview}
      <View
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}
      >
        {showContext && (
          <InboxButton {...buttons} slim icon="MessagesSquare" onPress={showContext}>
            {t("context")}
          </InboxButton>
        )}
        {open && !preview && !card.ask && (
          <InboxButton {...buttons} slim variant="solid" onPress={() => open(card)}>
            {t(card.kind === "question" ? "answer" : "reviewRequest")}
          </InboxButton>
        )}
      </View>
    </View>
  );
}
export function ThreadPanel({
  theme,
  card,
  close,
  open,
}: Pick<Props, "theme"> & { card: InboxCard; close(): void; open?: () => void }) {
  const { t } = useTranslation(messages);
  const [texts, setTexts] = useState<string[] | null>(null);
  useEffect(() => {
    let active = true;
    setTexts(null);
    void Promise.resolve()
      .then(() =>
        getPaseoClient(card.hostId)
          .agents.ref(card.agentId)
          .timeline.refetch({ direction: "tail", projection: "projected", limit: 24 }),
      )
      .then((page) => {
        if (active)
          setTexts(
            page.error
              ? []
              : page.entries
                  .flatMap(({ item }) =>
                    item.type === "assistant_message" || item.type === "user_message"
                      ? [item.text]
                      : [],
                  )
                  .slice(-6),
          );
      })
      .catch(() => {
        if (active) setTexts([]);
      });
    return () => {
      active = false;
    };
  }, [card.agentId, card.hostId, card.agentUpdatedAt]);
  const ink = { color: theme.colors.foreground };
  return (
    <View style={{ width: "35%", padding: 12, gap: 8, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={{ ...ink, flex: 1, fontWeight: "600" }}>{card.agentTitle}</Text>
        <InboxButton
          theme={theme}
          compact={false}
          icon="X"
          label={t("closeContext")}
          onPress={close}
        />
      </View>
      <ScrollView contentContainerStyle={{ gap: 12 }}>
        {texts?.length ? (
          texts.map((text, i) => (
            <Text key={i} selectable style={{ ...ink, lineHeight: 20 }}>
              {text}
            </Text>
          ))
        ) : (
          <Text style={ink}>{t(texts ? "noContext" : "loadingAgents")}</Text>
        )}
      </ScrollView>
      {open && (
        <InboxButton theme={theme} compact={false} variant="outline" onPress={open}>
          {t("openAgent")}
        </InboxButton>
      )}
    </View>
  );
}
