import { FollowUp, useTriage, OutcomeSummary } from "./triage";
import { limitFailure, quietReady, outcomes } from "./oversight";
import { highlights, buildQueue, type Section, type QueueRow } from "./queue";
import { QueueTabs, LoopSettings, ThreadPanel, ProjectRow, DecisionRow } from "./queue-views";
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
import { needsAttention, prKey, watchNeedsAttention, type HostedPr } from "../shared/next-actions";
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
  questionPreview,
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

type InboxView = "attention" | "projects" | "agents" | "pullRequests";
// Native navigation may recreate the screen. Retain only local view state, never request bodies.
const sessions = new Map<
  string,
  {
    view: InboxView;
    section: Section;
    project: string | null;
    host: string | null;
    selected: string | null;
    offset: number;
    expanded: string | null;
    unread: boolean;
    onlyAttention: boolean;
  }
>();
export function ActionInboxScreen(props: PluginScreenProps) {
  const { theme, layout, host, navigation } = props;
  const { t } = useTranslation(messages);
  const hosts = useHosts();
  const agents = useAgentRows(props);
  const saved = useRef(sessions.get(host.id)).current;
  const [view, setView] = useState<InboxView>(saved?.view ?? "attention");
  const [section, setSection] = useState<Section>(saved?.section ?? "needsYou");
  const [selected, setSelected] = useState<string | null>(saved?.selected ?? null);
  const [expanded, setExpanded] = useState<string | null>(saved?.expanded ?? null);
  const [hints, setHints] = useState(new Map<string, string>());
  const listRef = useRef<FlatList<QueueRow>>(null);
  const offset = useRef(saved?.offset ?? 0);
  const restore = useRef(saved?.offset ?? 0);
  const [projectKey, setProjectKey] = useState<string | null>(saved?.project ?? null);
  const [unreadOnly, setUnreadOnly] = useState(saved?.unread ?? false);
  const showAgents = view !== "pullRequests";
  const showPrs = view !== "agents";
  const list = useRpc(listPullRequests);
  const localStatus = useRpc(briefingStatus);
  const localBrief = useRpc(generateBriefing);
  const localAction = useRpc(pullRequestAction);
  const [hostFilter, setHostFilter] = useState<string | null>(saved?.host ?? null);
  const briefingScope = JSON.stringify([host.id, hostFilter]);
  const [onlyAttention, setOnlyAttention] = useState(saved?.onlyAttention ?? false);
  useEffect(() => {
    sessions.set(host.id, {
      view,
      section,
      selected,
      expanded,
      host: hostFilter,
      project: projectKey,
      offset: offset.current,
      unread: unreadOnly,
      onlyAttention,
    });
  }, [
    host.id,
    view,
    section,
    selected,
    expanded,
    hostFilter,
    projectKey,
    unreadOnly,
    onlyAttention,
  ]);
  function resetScroll() {
    restore.current = 0;
    offset.current = 0;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    setSelected(null);
  }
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
  const savedPrs = useRef(new Map<string, { prs: HostedPr[]; at: number }>());
  useEffect(() => {
    for (const [id, state] of states) {
      const h = hosts.find((h) => h.serverId === id);
      if (
        h?.status === "online" &&
        state.pages.size &&
        !state.loading &&
        !state.error &&
        ![...state.pages.values()].some((page) => page.stale)
      )
        savedPrs.current.set(id, {
          at: Date.now(),
          prs: collectPullRequestPages(state.pages).rows.map((pr) => ({
            ...pr,
            hostId: id,
            hostLabel: h.label,
          })),
        });
    }
    for (const id of savedPrs.current.keys())
      if (!hosts.some((h) => h.serverId === id)) savedPrs.current.delete(id);
  }, [states, hosts]);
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
  const stalePrs = new Map<string, number>();
  for (const h of scoped) {
    const previous = savedPrs.current.get(h.serverId);
    const state = states.get(h.serverId);
    if (
      state?.pages.size &&
      (state.error || [...state.pages.values()].some((page) => page.stale))
    ) {
      stalePrs.set(h.serverId, previous?.at ?? Date.now());
    }
    if (previous && (h.status !== "online" || !state?.pages.size)) {
      rows.push(...previous.prs);
      stalePrs.set(h.serverId, previous.at);
    }
  }
  const loading = groups.some((g) => !g.state || g.state.loading);
  async function act(id: string, input: RpcInput<typeof pullRequestAction>) {
    if (
      stalePrs.has(id) ||
      agents.inbox.stale.has(id) ||
      !hosts.some((h) => h.serverId === id && h.status === "online")
    )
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

  const { inbox } = agents;
  const { results, projects, directory, filteredPrs } = buildQueue(
    inbox.cards,
    inbox.workers,
    inbox.steps,
    rows,
    hostFilter,
    projectKey,
    agents.showSubagents,
    { steps: inbox.stepsStale, prs: stalePrs },
  );
  const attention = filteredPrs.filter(needsAttention);
  function staleAt(row: QueueRow) {
    if ("step" in row) return inbox.stepsStale ? inbox.stepsAt : undefined;
    if ("pr" in row) return stalePrs.get(row.pr.hostId) ?? inbox.stale.get(row.pr.hostId);
    return inbox.stale.get(("project" in row ? row.project : row.agent).hostId);
  }
  function count(key: Section) {
    return results[key].reduce(
      (n, row) => n + (staleAt(row) ? 0 : "project" in row ? row.project.counts.running : 1),
      0,
    );
  }
  const counts = {
    needsYou: count("needsYou"),
    blocked: count("blocked"),
    running: count("running"),
    toReview: count("toReview"),
  };
  const decisions = results.needsYou.filter((row) => "agent" in row && !staleAt(row));
  const approvals = decisions.filter(
    (row) => "agent" in row && row.agent.kind === "approval",
  ).length;
  const focused =
    section === "needsYou" && view === "attention" && !layout.compact
      ? decisions.find((r) => r.key === selected)
      : null;
  const inputs = decisions.flatMap((row) =>
    "agent" in row && !row.agent.ask && (!row.agent.isSubagent || agents.showSubagents)
      ? [row]
      : [],
  );
  const sourceOnline =
    online.some((h) => h.serverId === (hostFilter ?? host.id)) ||
    (!hostFilter && hosts.some((h) => h.serverId === host.id && h.status === "online"));
  const home = view === "attention" && section === "needsYou";
  const fallback = home && !results.needsYou.length && !inbox.loading && !inbox.stepsLoading;
  const prView = view === "pullRequests" || (view === "attention" && section === "blocked");
  const incomplete =
    !scoped.length ||
    !!offline.length ||
    scoped.some(
      (h) =>
        inbox.stale.has(h.serverId) ||
        inbox.truncatedHosts.includes(h.label) ||
        inbox.errors.some((e) => e.hostId === h.serverId),
    );
  const partialPr =
    !!limited.length ||
    groups.some(
      (g) => g.state?.error || g.skipped.length || g.cursor || stalePrs.has(g.host.serverId),
    );
  const countLabel = (n: number, partial: boolean, pending: boolean) =>
    !n && (partial || pending) ? "–" : partial || pending ? n + "+" : n;
  const labels = {
    running: countLabel(counts.running, incomplete, inbox.loading),
    blocked: countLabel(counts.blocked, incomplete || partialPr, inbox.loading || loading),
    toReview: countLabel(counts.toReview, incomplete, inbox.loading),
    needsYou: countLabel(
      counts.needsYou,
      incomplete || inbox.stepsFailed,
      inbox.loading || inbox.stepsLoading,
    ),
  };
  const picks = fallback ? highlights(results.blocked, staleAt) : [];
  const active = fallback ? results.running.filter((row) => !staleAt(row)) : [];
  const [detailsHost, setDetailsHost] = useState<string | null>(null);
  const summary =
    !results.needsYou.length && (inbox.loading || inbox.stepsLoading)
      ? t("loadingAgents")
      : fallback
        ? incomplete || inbox.stepsFailed
          ? t("partialQueue")
          : t("caughtUp")
        : approvals
          ? t("pendingApprovals", { total: approvals })
          : decisions.length
            ? t("briefWaiting", { count: decisions.length })
            : t("needsYou") + " · " + counts.needsYou;
  const managed = rows.find((pr) => prKey(pr) === managedUrl);
  const invalidSelection =
    selection &&
    (!online.some((h) => h.serverId === selection.pullRequest.hostId) ||
      !!staleAt({ pr: selection.pullRequest, key: prKey(selection.pullRequest) }));
  const invalidWatch = managedUrl && (!managed || !!staleAt({ pr: managed, key: managedUrl }));
  useEffect(() => {
    if (invalidSelection) setSelection(null);
    if (invalidWatch) setManagedUrl(null);
  }, [invalidSelection, invalidWatch]);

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
  const sourceRows: QueueRow[] = fallback
    ? [...picks, ...active]
    : view === "projects"
      ? directory
      : view === "attention"
        ? results[section]
        : view === "agents"
          ? filteredAgents.map((agent) => ({ key: agent.key, agent }))
          : (onlyAttention ? attention : filteredPrs).map((pr) => ({ key: prKey(pr), pr }));
  const scope = JSON.stringify([view, section, hostFilter, projectKey]);
  const triage = useTriage(
    sourceRows,
    scope,
    agents,
    listRef,
    staleAt,
    buttons,
    view === "attention" && section === "toReview",
  );
  const data = triage.rows;
  const recent = outcomes(
    directory.flatMap((r) => (staleAt(r) ? [] : r.project.workers)),
    Date.now(),
  );
  // A restored list can first lay out shorter, read-only rows. Wait for live
  // data, then reapply the offset while FlatList measures variable-height cells.
  const [contentHeight, setContentHeight] = useState(0);
  const restoringData =
    (showAgents && inbox.loading) ||
    (showPrs && (view === "pullRequests" || section === "blocked") && loading);
  useEffect(() => {
    if (!restore.current || restoringData || !contentHeight) return;
    listRef.current?.scrollToOffset({ offset: restore.current, animated: false });
    const done = setTimeout(() => {
      restore.current = 0;
    }, 180);
    return () => clearTimeout(done);
  }, [contentHeight, restoringData, data.length]);
  function openPr(pr: HostedPr) {
    void openExternalUrl(pr.url).catch((failure) => setError(String(failure)));
  }
  function prControls(pr: HostedPr, priority = false) {
    const fix = sent[prKey(pr)];
    const open = () => openPr(pr);
    const attempt = fix ? undefined : direct[prKey(pr)];
    const compactReceipt = priority && layout.compact && fix && navigation;
    return (
      <>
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
              icon={pr.watches.some(watchNeedsAttention) ? "CircleAlert" : "Bell"}
              danger={pr.watches.some(watchNeedsAttention)}
              onPress={() => setManagedUrl(prKey(pr))}
            >
              {pr.watches.length > 1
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
        {view === "attention" && (
          <QueueTabs
            {...props}
            section={section}
            counts={labels}
            onChange={(s) => {
              resetScroll();
              setSection(s);
            }}
          />
        )}
        <InboxFilter
          {...buttons}
          title={t("inboxView")}
          filterTitle={t("inboxView")}
          selectedLabel={t("inboxView")}
          allLabel={t("queue")}
          value={view === "attention" ? null : view}
          options={[
            { value: "projects", label: t("projects") },
            { value: "agents", label: t("agentTab") },
            { value: "pullRequests", label: t("pullRequestsTab") },
          ]}
          onChange={(value) => {
            resetScroll();
            setView(
              value === "projects" || value === "agents" || value === "pullRequests"
                ? value
                : "attention",
            );
          }}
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
            resetScroll();
            setHostFilter(id);
            setProjectKey(null);
          }}
          options={hosts.map((h) => ({
            value: h.serverId,
            label: h.label,
            description: t(h.status === "online" ? "online" : "offline"),
          }))}
        />
        <InboxFilter
          {...buttons}
          title={t("projects")}
          allLabel={t("allProjects")}
          selectedLabel={t("selectedProject")}
          filterTitle={t("filterProjects")}
          searchLabel={t("searchProjects")}
          value={projectKey}
          options={projects
            .map((p) => ({ value: p.projectKey, label: p.projectName, description: p.hostLabel }))
            .sort((a, b) => a.label.localeCompare(b.label))}
          onChange={(id) => {
            resetScroll();
            setProjectKey(id);
          }}
        />
        <View style={{ marginLeft: "auto" }}>
          <InboxButton
            {...buttons}
            icon="RefreshCw"
            variant="outline"
            label={t("refresh")}
            onPress={() => {
              if (showPrs) for (const g of groups) feed.refresh(g.host.serverId, undefined, true);
              void agents.inbox.refresh();
            }}
          />
        </View>
      </View>
      {view !== "projects" && (sourceRows.length > 0 || triage.enabled) && (
        <View
          style={{
            width: "100%",
            maxWidth: 920,
            alignSelf: "center",
            paddingHorizontal: layout.compact ? 12 : 20,
          }}
        >
          {triage.toolbar}
        </View>
      )}
      <View style={{ flexDirection: "row", flex: 1 }}>
        <FlatList<QueueRow>
          ref={listRef}
          onScrollToIndexFailed={({ averageItemLength, index }) =>
            listRef.current?.scrollToOffset({ offset: averageItemLength * index, animated: false })
          }
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          scrollEventThrottle={64}
          onScroll={(event) => {
            if (restore.current) return;
            offset.current = event.nativeEvent.contentOffset.y;
            const state = sessions.get(host.id);
            if (state) state.offset = offset.current;
          }}
          onScrollBeginDrag={() => {
            restore.current = 0;
          }}
          onContentSizeChange={(_, height) => {
            if (restore.current) setContentHeight(height);
          }}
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
              {data.some((r) => staleAt(r)) && (
                <Text style={muted}>
                  {t("stale")} · {data.filter((r) => staleAt(r)).length}
                </Text>
              )}
              {home && inbox.stepsFailed && <Text style={muted}>{t("loopError")}</Text>}
              <View
                style={{
                  display: view === "attention" && section === "needsYou" ? "flex" : "none",
                }}
              >
                <PriorityBriefing
                  key={briefingScope}
                  enabled={
                    agents.preferences.status === "ready" &&
                    automaticBriefing(agents.preferences.values)
                  }
                  ready={
                    view === "attention" &&
                    section === "needsYou" &&
                    sourceOnline &&
                    !agents.inbox.loading
                  }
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
                  rows={inputs}
                  summary={summary}
                  onHints={setHints}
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
                >
                  {view === "attention" && section === "needsYou" && (
                    <LoopSettings agents={agents} {...props} />
                  )}
                </PriorityBriefing>
              </View>
              {home && (
                <OutcomeSummary
                  {...buttons}
                  reports={recent}
                  incomplete={
                    incomplete || partialPr || inbox.stepsFailed || loading || inbox.loading
                  }
                  decisions={counts.needsYou}
                  blocked={counts.blocked}
                  limits={
                    results.blocked.filter(
                      (row) => !staleAt(row) && "agent" in row && limitFailure(row.agent),
                    ).length
                  }
                  open={
                    navigation?.openAgent
                      ? (serverId, agentId) => navigation.openAgent({ serverId, agentId })
                      : undefined
                  }
                  review={() => {
                    resetScroll();
                    setSection("blocked");
                  }}
                />
              )}
              {view === "agents" && (
                <AgentFilters
                  {...props}
                  agents={agents}
                  hostId={hostFilter}
                  projectKey={projectKey}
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
              {showAgents && !home && agents.inbox.loading && (
                <Text style={muted}>{t("loadingAgents")}</Text>
              )}
              {showAgents && agents.inbox.truncatedHosts.length > 0 && (
                <Text style={muted}>
                  {t("truncated", { limit: 1000, hosts: agents.inbox.truncatedHosts.join(", ") })}
                </Text>
              )}
              <HostCoverage
                {...buttons}
                offline={offline}
                limited={prView || fallback ? limited : []}
                alwaysShow={!!hostFilter || !data.length}
              />
              {(prView || fallback) &&
                groups
                  .filter(
                    (g) => (prView && (g.state?.loading || g.skipped.length)) || g.state?.error,
                  )
                  .map((g) => (
                    <View key={g.host.serverId}>
                      {prView && g.state?.loading && (
                        <Text style={muted}>
                          {g.host.label} · {t("prLoading")}
                        </Text>
                      )}
                      {g.state?.error && (
                        <>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              flexWrap: "wrap",
                            }}
                          >
                            <Text style={{ ...muted, flex: 1 }}>
                              {t("prOffline", { host: g.host.label })}
                            </Text>
                            <InboxButton
                              {...buttons}
                              slim
                              onPress={() =>
                                setDetailsHost(
                                  detailsHost === g.host.serverId ? null : g.host.serverId,
                                )
                              }
                            >
                              {t(detailsHost === g.host.serverId ? "hideDetails" : "briefDetails")}
                            </InboxButton>
                            <InboxButton
                              {...buttons}
                              slim
                              variant="outline"
                              onPress={() => feed.refresh(g.host.serverId, undefined, true)}
                            >
                              {t("retryHost")}
                            </InboxButton>
                          </View>
                          {detailsHost === g.host.serverId && (
                            <Text selectable style={muted}>
                              {g.state.error}
                            </Text>
                          )}
                        </>
                      )}
                      {prView && g.skipped.length > 0 && (
                        <Text style={muted}>
                          {g.host.label} · {t("prSkipped", { workspaces: g.skipped.join(", ") })}
                        </Text>
                      )}
                    </View>
                  ))}
              {!!picks.length && (
                <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>
                  {t("worthLook")}
                </Text>
              )}
              {(prView || home) && error ? (
                <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
                  {error}
                </Text>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            !home &&
            !(prView && (loading || error || groups.some((g) => g.state?.error))) &&
            !(showAgents && agents.inbox.loading) ? (
              <View style={{ alignItems: "flex-start", gap: 8 }}>
                <Text style={muted}>
                  {t(
                    view === "pullRequests"
                      ? onlyAttention
                        ? "prNothingActionable"
                        : "prEmpty"
                      : view === "agents" && unreadOnly
                        ? "noUnread"
                        : "noItems",
                  )}
                </Text>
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
              {fallback && counts.toReview > 0 && (
                <InboxButton
                  {...buttons}
                  variant="outline"
                  icon="CheckCheck"
                  onPress={() => {
                    resetScroll();
                    setSection("toReview");
                  }}
                >
                  {t("toReview")} · {labels.toReview} →
                </InboxButton>
              )}
              {prView &&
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
          renderItem={({ item, index }) => {
            const renderRow = () => {
              const at = staleAt(item);
              if (at) {
                const owner =
                  "agent" in item
                    ? item.agent
                    : "step" in item
                      ? item.step
                      : "project" in item
                        ? item.project
                        : item.pr;
                const title =
                  "agent" in item
                    ? item.agent.ask?.question ||
                      item.agent.progress?.detail ||
                      (item.agent.permission &&
                        questionPreview(item.agent.permission)[0]?.question) ||
                      item.agent.permission?.description ||
                      item.agent.permission?.title ||
                      item.agent.agentTitle
                    : "step" in item
                      ? item.step.description
                      : "project" in item
                        ? item.project.projectName
                        : item.pr.title;
                return (
                  <View style={{ gap: 5, padding: 12, backgroundColor: theme.colors.surface1 }}>
                    <Text style={{ color: theme.colors.foreground }}>{title}</Text>
                    <Text style={muted}>
                      {owner.hostLabel} · {t("stale")} · {new Date(at).toLocaleString()}
                    </Text>
                  </View>
                );
              }
              if ("step" in item)
                return (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() =>
                      void openExternalUrl(item.step.url).catch((e) => setError(String(e)))
                    }
                    style={{
                      padding: 12,
                      gap: 6,
                      backgroundColor: theme.colors.surface1,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={{ fontWeight: "600", color: theme.colors.foreground }}>
                      {item.step.description} ↗
                    </Text>
                    <Text style={muted}>
                      {item.step.projectName} · {item.step.hostLabel} · Loop ·{" "}
                      {new URL(item.step.url).hostname}
                    </Text>
                  </Pressable>
                );
              if ("project" in item)
                return (
                  <View style={{ gap: 8 }}>
                    {fallback && item === active[0] && (
                      <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>
                        {t("running")} · {labels.running}
                      </Text>
                    )}
                    <ProjectRow
                      {...props}
                      activeOnly={view !== "projects"}
                      project={item.project}
                      prs={filteredPrs}
                      cards={inbox.cards}
                      expanded={expanded === item.key}
                      toggle={() => setExpanded(expanded === item.key ? null : item.key)}
                      open={
                        navigation?.openAgent
                          ? (id) =>
                              navigation.openAgent({ serverId: item.project.hostId, agentId: id })
                          : undefined
                      }
                    />
                  </View>
                );
              if ("agent" in item)
                return item.agent.ask || (home && !fallback) ? (
                  <DecisionRow
                    {...props}
                    agents={agents}
                    card={item.agent}
                    expanded={layout.compact && decisions.length === 1}
                    hint={hints.get(item.key)}
                    showContext={
                      layout.compact
                        ? undefined
                        : () => setSelected(selected === item.key ? null : item.key)
                    }
                  />
                ) : (
                  <View>
                    {agents.renderAgent(item.agent)}
                    {(item.agent.progress || limitFailure(item.agent)) && (
                      <FollowUp
                        key={item.agent.updatedAt}
                        {...buttons}
                        agents={agents}
                        card={item.agent}
                      />
                    )}
                  </View>
                );
              const { pr, completion } = item;
              const open = () => openPr(pr);
              const statusText = pr.issues.length
                ? pr.issues.map((issue) => t(issueKeys[issue])).join(" · ")
                : t(statusKeys[pr.status]);
              const quietNote = quietReady(pr, Date.now()) ? t("quietReady") : null;
              const workspaceStyle = {
                color: theme.colors.foreground,
                fontWeight: "600" as const,
                fontSize: 15,
              };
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
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    {pr.targets.length ? (
                      pr.targets.map(({ workspaceId, workspaceName }) =>
                        navigation?.openWorkspace && workspaceId ? (
                          <Pressable
                            key={workspaceId}
                            accessibilityRole="link"
                            accessibilityLabel={t("openWorkspace", {
                              name: workspaceName,
                              host: pr.hostLabel,
                            })}
                            onPress={() =>
                              navigation.openWorkspace({
                                serverId: pr.hostId,
                                workspaceId,
                                ...("supportsFocusHost" in navigation &&
                                navigation.supportsFocusHost === true
                                  ? { focusHost: true }
                                  : {}),
                              })
                            }
                            style={({ pressed }) => ({
                              maxWidth: "100%",
                              minHeight: layout.compact ? 44 : 32,
                              justifyContent: "center",
                              opacity: pressed ? 0.65 : 1,
                            })}
                          >
                            <Text
                              style={{
                                ...workspaceStyle,
                                color: theme.colors.accent,
                                textDecorationLine: "underline",
                              }}
                            >
                              {workspaceName}
                            </Text>
                          </Pressable>
                        ) : (
                          <Text key={workspaceId} style={workspaceStyle}>
                            {workspaceName}
                          </Text>
                        ),
                      )
                    ) : (
                      <Text style={workspaceStyle}>{pr.repository}</Text>
                    )}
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
                  <Pressable
                    accessibilityRole="link"
                    accessibilityLabel={[
                      t("prOpenLink"),
                      pr.repository + "#" + pr.number,
                      pr.title,
                      statusText,
                      quietNote,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    onPress={open}
                    style={({ pressed }) => ({ gap: 4, opacity: pressed ? 0.65 : 1 })}
                  >
                    <Text style={{ color: theme.colors.foreground }}>{pr.title}</Text>
                    {quietNote && <Text style={muted}>{quietNote}</Text>}
                    <Text style={muted}>
                      {pr.repository}#{pr.number}
                    </Text>
                    <Text
                      style={
                        pr.issues.length
                          ? { color: theme.colors.statusDanger, fontSize: 13 }
                          : muted
                      }
                    >
                      {statusText}
                    </Text>
                  </Pressable>
                  {completion && <CompletionSummary card={completion} {...props} />}
                  {prControls(pr, view === "attention" && layout.compact)}
                </View>
              );
            };
            return (
              <View>
                {triage.controls(item, index)}
                {renderRow()}
              </View>
            );
          }}
        />
        {focused && "agent" in focused && (
          <ThreadPanel
            key={focused.key}
            theme={theme}
            card={focused.agent}
            close={() => setSelected(null)}
            open={agents.openAgent ? () => agents.openAgent?.(focused.agent) : undefined}
          />
        )}
      </View>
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
      {managed && !staleAt({ pr: managed, key: prKey(managed) }) && !selection ? (
        <WatchModal
          {...buttons}
          pr={managed}
          onClose={() => setManagedUrl(null)}
          onAdd={() => choose(managed, "watch")}
          onRestart={async (id) => {
            const { watch } = await act(managed.hostId, { operation: "resume", id });
            if (watch)
              feed.update(managed.hostId, (row) => ({
                ...row,
                watches: row.watches.map((item) => (item.id === id ? watch : item)),
              }));
          }}
          onStop={(id) => stopWatch(managed, id)}
        />
      ) : null}
      {selection && !staleAt({ pr: selection.pullRequest, key: prKey(selection.pullRequest) }) ? (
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
