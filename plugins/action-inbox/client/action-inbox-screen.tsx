import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import {
  openExternalUrl,
  useAgent,
  useHosts,
  type AgentRef,
  useAgents,
  useRpc,
  useTranslation,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import * as pluginClient from "@getpaseo/plugin/client";
import type { PluginRpcContract, RpcInput, RpcOutput } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  listPullRequests,
  pullRequestAction,
  type InboxPullRequest,
} from "../shared/pull-requests";
import { HostCoverage, InboxButton, InboxFilter, InboxSwitch } from "./inbox-controls";
import { messages } from "./messages";
import { completeFixScan, collectPullRequestPages } from "../shared/pull-request-pages";
import { createHostPrFeed } from "./host-pr-feed";
import {
  actionRows,
  inlineResumeWatch,
  needsAttention,
  prKey,
  watchNeedsAttention,
  type HostedPr,
  type ActionRow,
} from "../shared/next-actions";
import { useAgentRows } from "./use-agent-rows";
import { automaticBriefing } from "../shared/preferences";
import { generateBriefing, briefingStatus } from "../shared/briefing";
import { PriorityBriefing } from "./priority-briefing";
import { AgentFilters } from "./agent-filters";
import { useInboxProgress } from "./use-inbox";
import {
  canReceivePrFix,
  matchesFixRetry,
  isMainFixCandidate,
  filterCards,
  type InboxCard,
} from "../shared/inbox-model";

type CallHost = <C extends PluginRpcContract>(
  id: string,
  contract: C,
  input: RpcInput<C>,
) => Promise<RpcOutput<C>>;
const callHost = (pluginClient as typeof pluginClient & { callHostRpc?: CallHost }).callHostRpc;
type Selection = {
  pullRequest: HostedPr;
  operation: "watch" | "fix";
  retry?: DirectFix;
  messageId: string;
};

type Target = HostedPr["targets"][number];
type Recipient = { agentId: string; name: string; target: Target; steer: boolean };
type DirectFix = {
  messageId: string;
  recipient: Recipient;
  status: "pending" | "unknown" | "refused";
  reason?: string;
};
function newMessageId() {
  return `pr-inbox-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const issueKeys = {
  conflict: "prConflict",
  failedChecks: "prFailedChecks",
  changesRequested: "prChangesRequested",
} as const;
const statusKeys = {
  open: "prOpen",
  closed: "prClosed",
  draft: "prDraft",
  checking: "prChecking",
  awaitingReview: "prAwaitingReview",
  ready: "prReady",
  unavailable: "prUnavailable",
} as const;
const watchKeys = {
  watching: "prWatching",
  closed: "prClosed",
  uncertain: "prUncertain",
  paused: "prPaused",
} as const;

function canAddWatch(pr: InboxPullRequest) {
  return pr.targets.length > 0 && pr.status !== "closed" && pr.status !== "unavailable";
}

type InboxView = "attention" | "agents" | "pullRequests";
export function ActionInboxScreen(props: PluginScreenProps) {
  const { theme, layout, host, navigation } = props;
  const { t } = useTranslation(messages);
  const hosts = useHosts();
  const agents = useAgentRows(props);
  const [view, setView] = useState<InboxView>("attention");
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const showAgents = view !== "pullRequests";
  const showPrs = view !== "agents";
  const list = useRpc(listPullRequests);
  const localStatus = useRpc(briefingStatus);
  const localBrief = useRpc(generateBriefing);
  const localAction = useRpc(pullRequestAction);
  const [hostFilter, setHostFilter] = useState<string | null>(null);
  const briefingScope = JSON.stringify([host.id, hostFilter]);
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [error, setError] = useState("");
  const local = useRef({ id: host.id, list, t });
  local.current = { id: host.id, list, t };
  const [feed] = useState(() =>
    createHostPrFeed(async (id, cursor, refresh) => {
      const input = { cursor, refresh };
      if (callHost) return callHost(id, listPullRequests, input);
      if (id === local.current.id) return local.current.list(input);
      throw new Error(local.current.t("prUpgradeClient"));
    }),
  );
  const fallbackHost = callHost ? null : host.id;
  useEffect(() => () => feed.setHosts([]), [feed, fallbackHost]);
  useEffect(() => {
    feed.setHosts(
      hosts
        .filter(
          (h) => h.status === "online" && (fallbackHost === null || h.serverId === fallbackHost),
        )
        .map((h) => h.serverId),
    );
  }, [feed, hosts, fallbackHost]);
  const states = useSyncExternalStore(feed.subscribe, feed.snapshot, feed.snapshot);
  const scoped = hosts.filter((h) => !hostFilter || h.serverId === hostFilter);
  const online = scoped.filter((h) => h.status === "online");
  const groups = online
    .filter((h) => fallbackHost === null || h.serverId === fallbackHost)
    .map((h) => {
      const state = states.get(h.serverId);
      return { host: h, state, ...collectPullRequestPages(state?.pages ?? new Map()) };
    });
  const verifiedHosts = new Set(
    groups
      .filter(
        ({ state, host }) =>
          state &&
          !state.loading &&
          !state.error &&
          completeFixScan(state.pages) &&
          !agents.inbox.loading &&
          !agents.inbox.errors.some((e) => e.hostId === host.serverId) &&
          !agents.inbox.truncatedHosts.includes(host.label),
      )
      .map((g) => g.host.serverId),
  );
  const offline = scoped.filter((h) => h.status !== "online").map((h) => h.label);
  const limited =
    showPrs && fallbackHost !== null
      ? online.filter((h) => h.serverId !== fallbackHost).map((h) => h.label)
      : [];
  const rows = groups.flatMap((g) =>
    g.rows.map((pr) => ({ ...pr, hostId: g.host.serverId, hostLabel: g.host.label })),
  );
  const loading = groups.some((g) => !g.state || g.state.loading);
  async function act(id: string, input: RpcInput<typeof pullRequestAction>) {
    if (!hosts.some((h) => h.serverId === id && h.status === "online"))
      throw new Error(t("offline"));
    if (callHost) return callHost(id, pullRequestAction, input);
    if (id === host.id) return localAction(input);
    throw new Error(t("prUpgradeClient"));
  }
  const [selection, setSelection] = useState<Selection | null>(null);
  const [sent, setSent] = useState<Record<string, { agentId: string; name: string }>>({});
  const [managedUrl, setManagedUrl] = useState<string | null>(null);
  const buttons = { theme, compact: layout.compact };
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  async function stopWatch(pr: HostedPr, id: string) {
    await act(pr.hostId, { operation: "stop", id });
    feed.update(pr.hostId, (row) => ({
      ...row,
      watches: row.watches.filter((watch) => watch.id !== id),
    }));
  }

  const [resumes, setResumes] = useState<Record<string, { pending: boolean; error?: string }>>({});
  const resuming = useRef(new Set<string>());
  async function resumeWatch(pr: HostedPr, id: string) {
    const { watch } = await act(pr.hostId, { operation: "resume", id });
    if (!watch || watch.id !== id || watch.status !== "watching")
      throw new Error(t("resumeFailed"));
    feed.update(pr.hostId, (row) => ({
      ...row,
      watches: row.watches.map((item) => (item.id === id ? watch : item)),
    }));
  }
  async function resumeInline(pr: HostedPr, id: string) {
    const key = JSON.stringify([pr.hostId, id]);
    if (resuming.current.has(key)) return;
    resuming.current.add(key);
    setResumes((prev) => ({ ...prev, [key]: { pending: true } }));
    try {
      await resumeWatch(pr, id);
      setResumes((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    } catch (failure) {
      setResumes((prev) => ({
        ...prev,
        [key]: {
          pending: false,
          error: failure instanceof Error ? failure.message : String(failure),
        },
      }));
    } finally {
      resuming.current.delete(key);
    }
  }

  const [direct, setDirect] = useState<Record<string, DirectFix>>({});
  const sending = useRef(new Set<string>());
  function choose(pr: HostedPr, operation: Selection["operation"]) {
    setSelection({ pullRequest: pr, operation, messageId: newMessageId() });
  }

  async function submitAction(request: Selection, { agentId, name, target, steer }: Recipient) {
    const input = {
      agentId,
      workspaceId: target.workspaceId,
      expectedBranch: target.expectedBranch,
      pullRequest: request.pullRequest.url,
    };
    const result = await act(
      request.pullRequest.hostId,
      request.operation === "watch"
        ? { ...input, operation: "watch" }
        : { ...input, operation: "fix", messageId: request.messageId, steer },
    );
    if (result.watch) {
      const watch = result.watch;
      feed.update(request.pullRequest.hostId, (row) =>
        row.url.toLowerCase() === request.pullRequest.url.toLowerCase()
          ? {
              ...row,
              watches: [...row.watches.filter((item) => item.id !== watch.id), watch],
            }
          : row,
      );
    }
    if (request.operation === "fix") {
      setSent((previous) => ({
        ...previous,
        [prKey(request.pullRequest)]: { agentId, name },
      }));
    }
  }

  async function sendDirect(pr: HostedPr, recipient: Recipient, retry?: DirectFix) {
    const key = prKey(pr);
    if (sending.current.has(key) || sent[key]) return;
    sending.current.add(key);
    const messageId = retry?.messageId ?? newMessageId();
    const record = (status: DirectFix["status"], reason?: string) =>
      setDirect((prev) => ({ ...prev, [key]: { messageId, recipient, status, reason } }));
    record("pending");
    try {
      const result = await act(pr.hostId, {
        operation: "directFix",
        messageId,
        agentId: recipient.agentId,
        workspaceId: recipient.target.workspaceId,
        expectedBranch: recipient.target.expectedBranch,
        pullRequest: pr.url,
      });
      if (result.delivery === "sent") {
        setSent((prev) => ({
          ...prev,
          [key]: { agentId: recipient.agentId, name: recipient.name },
        }));
      } else {
        // A refused retry cannot establish whether the original message arrived.
        record(!retry && result.delivery === "refused" ? "refused" : "unknown", result.reason);
      }
    } catch {
      record("unknown");
    } finally {
      sending.current.delete(key);
    }
  }

  const attention = rows.filter(needsAttention);
  const managed = rows.find((pr) => prKey(pr) === managedUrl);

  const filteredAgents = filterCards(
    agents.inbox.cards,
    {
      ...agents.visibility,
      hostId: hostFilter,
      projectKey: view === "agents" ? projectKey : null,
      unreadOnly: view === "agents" && unreadOnly,
    },
    agents.read,
  );
  const data: ActionRow[] =
    view === "attention"
      ? actionRows(filteredAgents, attention, rows)
      : view === "agents"
        ? filteredAgents.map((agent) => ({ key: agent.key, agent }))
        : (onlyAttention ? attention : rows).map((pr) => ({ key: prKey(pr), pr }));
  function openPr(pr: HostedPr) {
    void openExternalUrl(pr.url).catch((failure) => setError(String(failure)));
  }
  function prControls(pr: HostedPr, priority = false) {
    const fix = sent[prKey(pr)];
    const paused = inlineResumeWatch(pr);
    const resume = paused && resumes[JSON.stringify([pr.hostId, paused.id])];
    const open = () => openPr(pr);
    const attempt = fix ? undefined : direct[prKey(pr)];
    const compactReceipt = priority && layout.compact && fix && navigation;
    return (
      <>
        {resume?.error && (
          <Text
            accessibilityRole="alert"
            style={{ color: theme.colors.statusDanger, fontSize: 13 }}
          >
            {resume.error}
          </Text>
        )}
        {attempt && attempt.status !== "pending" && (
          <Text
            accessibilityRole="alert"
            style={{ color: theme.colors.statusDanger, fontSize: 13 }}
          >
            {attempt.status === "unknown"
              ? t("prDeliveryUnknown", { agent: attempt.recipient.name })
              : t("prNotSent")}{" "}
            {attempt.reason}
          </Text>
        )}
        {fix && !compactReceipt ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
            <Text accessibilityLiveRegion="polite" style={muted}>
              {t("prFixSent", { agent: fix.name })}
            </Text>
            {navigation ? (
              <InboxButton
                {...buttons}
                slim={priority}
                onPress={() => navigation.openAgent({ agentId: fix.agentId, serverId: pr.hostId })}
              >
                {t("openAgent")}
              </InboxButton>
            ) : null}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {compactReceipt && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("prFixSent", { agent: fix.name }) + " · " + t("openAgent")}
              onPress={() => navigation.openAgent({ agentId: fix.agentId, serverId: pr.hostId })}
              style={({ pressed }) => ({
                minHeight: 44,
                maxWidth: 136,
                justifyContent: "center",
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Text
                numberOfLines={1}
                accessibilityLiveRegion="polite"
                style={{ color: theme.colors.accent, fontSize: 13, fontWeight: "600" }}
              >
                {t("briefFixSent", { agent: fix.name })} ↗
              </Text>
            </Pressable>
          )}
          {pr.issues.length > 0 &&
          pr.targets.length > 0 &&
          pr.status !== "draft" &&
          pr.status !== "closed" ? (
            <FixButton
              {...buttons}
              pr={pr}
              priority={priority}
              cards={agents.inbox.cards}
              sent={!!fix}
              iconOnly={!!compactReceipt}
              pending={attempt?.status === "pending"}
              onFix={(recipient) => {
                if (attempt?.status === "unknown")
                  setSelection({
                    pullRequest: pr,
                    operation: "fix",
                    retry: attempt,
                    messageId: attempt.messageId,
                  });
                else if (recipient && !fix && !attempt && verifiedHosts.has(pr.hostId))
                  void sendDirect(pr, recipient);
                else choose(pr, "fix");
              }}
            />
          ) : null}
          {pr.watches.length > 0 ? (
            <InboxButton
              {...buttons}
              slim={priority}
              variant="outline"
              disabled={resume?.pending}
              label={
                paused && priority && layout.compact
                  ? t("prPaused") + " · " + t("prWatchSettings")
                  : undefined
              }
              icon={pr.watches.some(watchNeedsAttention) ? "CircleAlert" : "Bell"}
              danger={pr.watches.some(watchNeedsAttention)}
              onPress={() => setManagedUrl(prKey(pr))}
            >
              {paused && priority && layout.compact
                ? null
                : pr.watches.length > 1
                  ? `${t("prWatching")} · ${pr.watches.length}`
                  : pr.watches.some(watchNeedsAttention)
                    ? t(watchKeys[pr.watches[0].status])
                    : t("prWatching")}
            </InboxButton>
          ) : canAddWatch(pr) ? (
            <InboxButton
              {...buttons}
              slim={priority}
              variant="outline"
              icon="Bell"
              label={t("prWatch")}
              onPress={() => choose(pr, "watch")}
            >
              {priority ? null : t("prWatch")}
            </InboxButton>
          ) : null}
          {paused && (
            <InboxButton
              {...buttons}
              slim={priority}
              icon="Play"
              variant="outline"
              disabled={resume?.pending}
              onPress={() => void resumeInline(pr, paused.id)}
            >
              {t(resume?.pending ? "resumingWatch" : "resumeWatch")}
            </InboxButton>
          )}
          {!priority && (
            <InboxButton {...buttons} icon="ExternalLink" label={t("prOpenLink")} onPress={open}>
              {layout.compact ? null : t("prOpenLink")}
            </InboxButton>
          )}
        </View>
      </>
    );
  }
  return (
    <>
      <View
        style={{
          alignSelf: "center",
          width: "100%",
          maxWidth: 920,
          paddingHorizontal: layout.compact ? 12 : 20,
          paddingTop: layout.compact ? 12 : 20,
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
        }}
      >
        <InboxFilter
          {...buttons}
          title={t("inboxView")}
          filterTitle={t("inboxView")}
          selectedLabel={t("inboxView")}
          allLabel={t("prNeedsAttention")}
          value={view === "attention" ? null : view}
          options={[
            { value: "agents", label: t("agentTab") },
            { value: "pullRequests", label: t("pullRequestsTab") },
          ]}
          onChange={(value) =>
            setView(value === "agents" || value === "pullRequests" ? value : "attention")
          }
        />
        <InboxFilter
          {...buttons}
          title={t("hosts")}
          allLabel={t("allHosts")}
          selectedLabel={t("selectedHost")}
          filterTitle={t("filterHosts")}
          searchLabel={t("searchHosts")}
          value={hostFilter}
          onChange={(id) => {
            setHostFilter(id);
            setProjectKey(null);
          }}
          options={hosts.map((h) => ({
            value: h.serverId,
            label: h.label,
            description: t(h.status === "online" ? "online" : "offline"),
          }))}
        />
        <View style={{ marginLeft: "auto" }}>
          <InboxButton
            {...buttons}
            icon="RefreshCw"
            variant="outline"
            label={t("refresh")}
            onPress={() => {
              if (showPrs) for (const g of groups) feed.refresh(g.host.serverId, undefined, true);
              if (showAgents) void agents.inbox.refresh();
            }}
          />
        </View>
      </View>
      <FlatList
        windowSize={view === "agents" ? 5 : undefined}
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={{
          padding: layout.compact ? 12 : 20,
          gap: 10,
          width: "100%",
          maxWidth: 920,
          alignSelf: "center",
        }}
        data={data}
        extraData={sent}
        keyExtractor={(row) => row.key}
        ListHeaderComponent={
          <View style={{ gap: 8 }}>
            {view === "attention" && (
              <PriorityBriefing
                key={briefingScope}
                enabled={
                  agents.preferences.status === "ready" &&
                  automaticBriefing(agents.preferences.values)
                }
                ready={!loading && !agents.inbox.loading}
                saving={agents.preferences.status !== "ready" || agents.preferences.saving}
                toggle={(value) => {
                  const pref = agents.preferences;
                  if (pref.status === "ready" && !pref.saving)
                    void pref.save(
                      {
                        ...pref.values,
                        autoBriefing: value,
                        briefingScopes: {},
                      },
                      pref.revision,
                    );
                }}
                rows={data}
                allHosts={!hostFilter}
                hostName={hostFilter ? (scoped[0]?.label ?? hostFilter) : host.label}
                getStatus={() => {
                  if (!hostFilter || hostFilter === host.id) return localStatus({});
                  if (!callHost) return Promise.reject(new Error(t("prUpgradeClient")));
                  return callHost(hostFilter, briefingStatus, {});
                }}
                generate={(input) => {
                  if (!hostFilter || hostFilter === host.id) return localBrief(input);
                  if (!callHost) return Promise.reject(new Error(t("prUpgradeClient")));
                  return callHost(hostFilter, generateBriefing, input);
                }}
                theme={theme}
                compact={layout.compact}
                openAgent={agents.openAgent}
                openPr={openPr}
                renderControls={(row) =>
                  "pr" in row
                    ? prControls(row.pr, true)
                    : row.agent.kind === "approval"
                      ? agents.renderApproval(row.agent)
                      : null
                }
              />
            )}
            {view === "agents" && (
              <AgentFilters
                {...props}
                agents={agents}
                hostId={hostFilter}
                projectKey={projectKey}
                setProjectKey={setProjectKey}
                unreadOnly={unreadOnly}
                setUnreadOnly={setUnreadOnly}
                visible={filteredAgents}
              />
            )}
            {view === "pullRequests" && (
              <View style={{ alignItems: "flex-start" }}>
                <InboxSwitch
                  {...buttons}
                  label={t("prNeedsAttention")}
                  value={onlyAttention}
                  onValueChange={setOnlyAttention}
                />
              </View>
            )}
            {showAgents &&
              agents.inbox.errors.map((e) => (
                <Text key={e.hostId} style={muted}>
                  {t("loadAgentsError", { host: e.host, detail: e.detail })}
                </Text>
              ))}
            {showAgents && agents.inbox.loading && <Text style={muted}>{t("loadingAgents")}</Text>}
            {showAgents && agents.inbox.truncatedHosts.length > 0 && (
              <Text style={muted}>
                {t("truncated", { limit: 1000, hosts: agents.inbox.truncatedHosts.join(", ") })}
              </Text>
            )}
            <HostCoverage
              {...buttons}
              offline={offline}
              limited={limited}
              alwaysShow={!!hostFilter || !data.length}
            />
            {showPrs &&
              groups
                .filter((g) => g.state?.loading || g.state?.error || g.skipped.length)
                .map((g) => (
                  <View key={g.host.serverId}>
                    {g.state?.loading && (
                      <Text style={muted}>
                        {g.host.label} · {t("prLoading")}
                      </Text>
                    )}
                    {g.state?.error && (
                      <Text accessibilityRole="alert" style={muted}>
                        {g.host.label} · {g.state.error}
                      </Text>
                    )}
                    {g.skipped.length > 0 && (
                      <Text style={muted}>
                        {g.host.label} · {t("prSkipped", { workspaces: g.skipped.join(", ") })}
                      </Text>
                    )}
                  </View>
                ))}
            {showPrs && error ? (
              <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
                {error}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !(showPrs && (loading || error || groups.some((g) => g.state?.error))) &&
          !(showAgents && agents.inbox.loading) ? (
            <View style={{ alignItems: "flex-start", gap: 8 }}>
              {!offline.length && !limited.length && (
                <Text style={muted}>
                  {t(
                    view === "agents" && unreadOnly
                      ? "noUnread"
                      : view === "agents" && (projectKey || hostFilter)
                        ? "noItems"
                        : showAgents
                          ? "noAttention"
                          : onlyAttention
                            ? "prNothingActionable"
                            : "prEmpty",
                  )}
                </Text>
              )}
              {view === "agents" && (hostFilter || projectKey || unreadOnly) && (
                <InboxButton
                  {...buttons}
                  onPress={() => {
                    setHostFilter(null);
                    setProjectKey(null);
                    setUnreadOnly(false);
                  }}
                >
                  {t("clearFilters")}
                </InboxButton>
              )}
            </View>
          ) : null
        }
        ListFooterComponent={
          <View>
            {showPrs &&
              groups
                .filter((g) => g.cursor)
                .map((g) => (
                  <InboxButton
                    key={g.host.serverId}
                    {...buttons}
                    variant="outline"
                    disabled={g.state?.loading}
                    onPress={() => feed.refresh(g.host.serverId, g.cursor!)}
                  >
                    {t("prMore")} · {g.host.label}
                  </InboxButton>
                ))}
          </View>
        }
        renderItem={({ item }) => {
          if ("agent" in item) return agents.renderAgent(item.agent);
          const { pr, completion } = item;
          const open = () => openPr(pr);
          const rowLink = layout.compact || layout.platform !== "web";
          return (
            <View
              style={{
                padding: 12,
                gap: 6,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Pressable
                accessibilityRole={rowLink ? "link" : undefined}
                disabled={!rowLink}
                onPress={open}
                style={{ gap: 4 }}
              >
                <View
                  style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}
                >
                  <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 15 }}>
                    {pr.targets.map((target) => target.workspaceName).join(", ") || pr.repository}
                  </Text>
                  <Text
                    style={{
                      ...muted,
                      backgroundColor: theme.colors.surface2,
                      paddingHorizontal: 6,
                      borderRadius: 4,
                    }}
                  >
                    {pr.hostLabel}
                  </Text>
                </View>
                <Text style={{ color: theme.colors.foreground }}>{pr.title}</Text>
                <Text style={muted}>
                  {pr.repository}#{pr.number}
                </Text>
                <Text
                  style={
                    pr.issues.length ? { color: theme.colors.statusDanger, fontSize: 13 } : muted
                  }
                >
                  {pr.issues.length
                    ? pr.issues.map((issue) => t(issueKeys[issue])).join(" · ")
                    : t(statusKeys[pr.status])}
                </Text>
              </Pressable>
              {completion && <CompletionSummary card={completion} {...props} />}
              {prControls(pr)}
            </View>
          );
        }}
      />
      {agents.receipt && (
        <View
          style={{
            backgroundColor: theme.colors.surface2,
            paddingHorizontal: 16,
            paddingVertical: 8,
          }}
        >
          <Text
            accessibilityLiveRegion="polite"
            numberOfLines={2}
            style={{ color: theme.colors.foreground }}
          >
            <Text style={{ fontWeight: "600" }}>{t(agents.receipt.label)}</Text> ·{" "}
            {agents.receipt.item}
          </Text>
        </View>
      )}
      {managed && !selection ? (
        <WatchModal
          {...buttons}
          pr={managed}
          onClose={() => setManagedUrl(null)}
          onAdd={() => choose(managed, "watch")}
          onRestart={(id) => resumeWatch(managed, id)}
          onStop={(id) => stopWatch(managed, id)}
        />
      ) : null}
      {selection ? (
        <RecipientModal
          selection={selection}
          inboxCards={agents.inbox.cards}
          {...buttons}
          sentBefore={Boolean(sent[prKey(selection.pullRequest)])}
          hostId={selection.pullRequest.hostId}
          onClose={() => setSelection(null)}
          onSubmit={async (agentId, name, target, steer) => {
            if (selection.retry)
              await sendDirect(selection.pullRequest, selection.retry.recipient, selection.retry);
            else await submitAction(selection, { agentId, name, target, steer });
            setSelection(null);
          }}
        />
      ) : null}
    </>
  );
}

function CompletionSummary({
  card,
  theme,
  layout,
  navigation,
}: PluginScreenProps & { card: InboxCard }) {
  const progress = useInboxProgress(card);
  const { t } = useTranslation(messages);
  return (
    <View style={{ gap: 2, alignItems: "flex-start" }}>
      {progress && (
        <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted }}>
          {t("latestUpdate")} · {progress}
        </Text>
      )}
      {navigation && (
        <InboxButton
          theme={theme}
          compact={layout.compact}
          label={t("openAgent")}
          onPress={() => navigation.openAgent({ serverId: card.hostId, agentId: card.agentId })}
        >
          {card.agentTitle}
        </InboxButton>
      )}
    </View>
  );
}

function WatchModal({
  pr,
  theme,
  compact,
  onClose,
  onAdd,
  onRestart,
  onStop,
}: {
  pr: HostedPr;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onClose(): void;
  onAdd(): void;
  onRestart(id: string): Promise<void>;
  onStop(id: string): Promise<void>;
}) {
  const { t } = useTranslation(messages);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  async function changeWatch(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <Modal
      title={t("prWatchSettings")}
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 10 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{pr.title}</Text>
        {pr.watches.length === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("prNoWatches")}</Text>
        ) : null}
        {pr.watches.map((watch) => (
          <WatchRow
            key={watch.id}
            hostId={pr.hostId}
            watch={watch}
            theme={theme}
            compact={compact}
            pending={pending}
            onRestart={() => void changeWatch(() => onRestart(watch.id))}
            onStop={() => void changeWatch(() => onStop(watch.id))}
          />
        ))}
        {error ? (
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
            {error}
          </Text>
        ) : null}
        {canAddWatch(pr) ? (
          <InboxButton
            theme={theme}
            compact={compact}
            variant="outline"
            icon="Plus"
            disabled={pending}
            onPress={onAdd}
          >
            {t(pr.watches.length ? "prWatchAnother" : "prWatch")}
          </InboxButton>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}

function WatchRow({
  hostId,
  watch,
  theme,
  compact,
  pending,
  onRestart,
  onStop,
}: {
  hostId: string;
  watch: InboxPullRequest["watches"][number];
  theme: PluginScreenProps["theme"];
  compact: boolean;
  pending: boolean;
  onRestart(): void;
  onStop(): void;
}) {
  const { t } = useTranslation(messages);
  const refs = useAgents({ hosts: [hostId], where: (a) => a.id === watch.agentId });
  const title = useAgent(refs[0] ?? "", (agent) => agent.title) || watch.agentId.slice(0, 8);
  return (
    <View style={{ gap: 3 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.colors.foreground }}>{title}</Text>
          <Text
            style={{
              color: watchNeedsAttention(watch)
                ? theme.colors.statusDanger
                : theme.colors.foregroundMuted,
              fontSize: 13,
            }}
          >
            {t(watchKeys[watch.status])}
          </Text>
        </View>
        {watch.status === "paused" && watch.canResume && (
          <InboxButton
            theme={theme}
            compact={compact}
            disabled={pending}
            variant="outline"
            onPress={onRestart}
          >
            {t("resumeWatch")}
          </InboxButton>
        )}
        <InboxButton
          theme={theme}
          compact={compact}
          label={t("prStopWatchFor", { agent: title })}
          disabled={pending}
          onPress={onStop}
        >
          {t("prStopWatch")}
        </InboxButton>
      </View>
      {watch.lastError ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{watch.lastError}</Text>
      ) : null}
    </View>
  );
}

function FixButton({
  pr,
  cards,
  theme,
  compact,
  priority,
  sent,
  iconOnly,
  pending,
  onFix,
}: {
  pr: HostedPr;
  cards: readonly InboxCard[];
  theme: PluginScreenProps["theme"];
  compact: boolean;
  priority: boolean;
  sent: boolean;
  iconOnly: boolean;
  pending: boolean;
  onFix(recipient?: Recipient): void;
}) {
  const { t } = useTranslation(messages);
  const recipients = useAgents({
    hosts: [pr.hostId],
    where: (agent) => isMainFixCandidate(agent, pr, cards),
  });
  const only = recipients.length === 1 ? recipients[0] : undefined;
  const agent = useAgent(only ?? "");
  function press() {
    // Running agents need explicit steering consent. Never send from a render or effect.
    if (
      !sent &&
      agent &&
      agent.id === only?.id &&
      agent.status === "idle" &&
      isMainFixCandidate(agent, pr, cards)
    ) {
      const target = pr.targets.find((t) => t.workspaceId === agent.workspaceId);
      if (target)
        return onFix({
          target,
          agentId: agent.id,
          name: agent.title || agent.id.slice(0, 8),
          steer: false,
        });
    }
    onFix();
  }
  const label = pending ? "sending" : sent ? "prFixAgain" : "prFix";
  return (
    <InboxButton
      theme={theme}
      compact={compact}
      slim={priority}
      variant={sent ? "ghost" : "solid"}
      icon={iconOnly ? "RotateCw" : undefined}
      disabled={pending}
      label={t(label)}
      onPress={press}
    >
      {iconOnly ? null : t(label === "prFix" && priority && compact ? "briefFix" : label)}
    </InboxButton>
  );
}

function RecipientModal({
  selection,
  inboxCards,
  sentBefore,
  hostId,
  theme,
  compact,
  onClose,
  onSubmit,
}: {
  selection: Selection;
  inboxCards: readonly InboxCard[];
  sentBefore: boolean;
  hostId: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onClose(): void;
  onSubmit(
    agentId: string,
    name: string,
    target: InboxPullRequest["targets"][number],
    steer: boolean,
  ): Promise<void>;
}) {
  const { t } = useTranslation(messages);
  const { pullRequest, operation, retry } = selection;
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const matchesWorkspace = (agent: PluginAgentSnapshot) =>
    agent.status !== "closed" &&
    (!retry || matchesFixRetry(agent, pullRequest.hostId, retry.recipient)) &&
    pullRequest.targets.some((target) => target.workspaceId === agent.workspaceId) &&
    (operation === "fix" ||
      !pullRequest.watches.some(
        (watch) => watch.agentId === agent.id && watch.status !== "closed",
      ));
  const agents = useAgents({ hosts: [hostId], where: matchesWorkspace });
  const eligible = useAgents({
    hosts: [hostId],
    where: (agent) =>
      matchesWorkspace(agent) && (operation === "watch" || canReceivePrFix(agent, inboxCards)),
  });
  const selectedRef =
    eligible.find((agent) => agent.id === chosen) ??
    (chosen === null && eligible.length === 1 ? eligible[0] : undefined);
  const selected = useAgent(selectedRef ?? "");
  const selectedTarget = pullRequest.targets.find(
    (target) => target.workspaceId === selected?.workspaceId,
  );
  const steer = operation === "fix" && selected?.status === "running";
  const button =
    operation === "fix" ? t(sentBefore || retry ? "prFixAgain" : "prFix") : t("prWatch");
  async function submit() {
    if (!selected || !selectedTarget || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await onSubmit(selected.id, selected.title || selected.id.slice(0, 8), selectedTarget, steer);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      title={button}
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 10 }}>
        <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>
          {pullRequest.title} · {pullRequest.hostLabel}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {t(operation === "fix" ? "prFixHint" : "prWatchHint")}
        </Text>
        {retry && (
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
            {t("prDeliveryUnknown", { agent: retry.recipient.name })}
          </Text>
        )}
        {operation === "fix" ? (
          <Text style={{ color: theme.colors.foreground }}>
            {t("prFixIssues", {
              issues: pullRequest.issues.map((issue) => t(issueKeys[issue])).join(" · "),
            })}
          </Text>
        ) : null}
        {eligible.length > 0 ? (
          <Text style={{ color: theme.colors.foreground }}>{t("prChooseAgent")}</Text>
        ) : (
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("prNoAgents")}</Text>
        )}
        {agents.map((agent) => {
          const unavailable = !eligible.some((item) => item.id === agent.id);
          return (
            <RecipientOption
              key={agent.id}
              agentRef={agent}
              targets={pullRequest.targets}
              selected={selected?.id === agent.id}
              onSelect={() => setChosen(agent.id)}
              theme={theme}
              compact={compact}
              unavailable={unavailable}
              disabled={busy || unavailable}
            />
          );
        })}
        {steer && <Text style={{ color: theme.colors.foregroundMuted }}>{t("prSteerHint")}</Text>}
        {error ? (
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
            {error}
          </Text>
        ) : null}
        <InboxButton
          theme={theme}
          compact={compact}
          variant="solid"
          disabled={busy || !selectedTarget}
          onPress={() => void submit()}
        >
          {busy ? t("sending") : steer ? t("prSteer") : button}
        </InboxButton>
      </Modal.Content>
    </Modal>
  );
}

function RecipientOption({
  agentRef,
  targets,
  onSelect,
  unavailable,
  ...props
}: {
  agentRef: AgentRef;
  targets: InboxPullRequest["targets"];
  selected: boolean;
  disabled: boolean;
  unavailable: boolean;
  onSelect(): void;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const { t } = useTranslation(messages);
  const agent = useAgent(agentRef, ({ title, workspaceId }) => ({ title, workspaceId }));
  const target = targets.find((item) => item.workspaceId === agent?.workspaceId);
  return target ? (
    <InboxButton {...props} variant="outline" onPress={onSelect}>
      {`${agent?.title || agentRef.id.slice(0, 8)} · ${target.workspaceName}${unavailable ? ` · ${t("prAgentUnavailable")}` : ""}`}
    </InboxButton>
  ) : null;
}
