import type { PaseoApi } from "@getpaseo/client";
import { type ActionFeedInput, type ActionFeedOutput } from "../shared/action-feed";
import { priorityTier, decision } from "../shared/briefing-model";
import { cardsForAgent, questionPreview, sortCards, type InboxCard } from "../shared/inbox-model";
import {
  actionRows,
  needsAttention,
  watchNeedsAttention,
  type ActionRow,
} from "../shared/next-actions";
import {
  collectPullRequestPages,
  replacePullRequestPage,
  type PullRequestPages,
} from "../shared/pull-request-pages";
import { listPullRequests } from "../shared/pull-requests";
import { callPrWatcher } from "./pull-requests";

const local = { hostId: "local", hostLabel: "local" };
const priorities = ["decision", "watch_blocked", "review", "watching"] as const;
const issueLabels = {
  conflict: "merge conflict",
  failedChecks: "failed checks",
  changesRequested: "changes requested",
};
const guidance = {
  question: ["The agent is waiting for an answer.", "Answer the question in Paseo.", "owner"],
  approval: ["The agent is waiting for approval.", "Inspect the request before deciding.", "owner"],
  attention: ["The agent is waiting for input.", "Open the agent to see what it needs.", "owner"],
  failed: ["The agent run failed.", "Inspect the failure and propose a recovery.", "hermes"],
  review: [
    "The agent finished work that needs review.",
    "Inspect the result and summarize what needs review.",
    "hermes",
  ],
} as const;

function safeText(value: string) {
  const text = value
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "[redacted]")
    .replace(/\b(?:gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|sk-[\w-]{16,})\b/g, "[redacted]")
    .replace(
      /((?:[\w-]*(?:token|password|secret|api[_-]?key)|authorization)["']?\s*[:=]\s*|--(?:api[-_]?key|password|secret|token)\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1[redacted]",
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\p{Cc}/gu, " ")
    .trim();
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

function normalize(row: ActionRow, workspaceId?: string): ActionFeedOutput["items"][number] {
  const tier = priorityTier(row);
  const priority = priorities[tier];
  if ("agent" in row) {
    const card = row.agent;
    const [fallback, nextStep, actor] = guidance[card.kind];
    const question =
      card.kind === "question" && card.permission
        ? questionPreview(card.permission)[0]?.question
        : null;
    return {
      id: row.key,
      kind: card.kind,
      state: decision(row) ? "pending" : "historical",
      priority,
      title: safeText(card.agentTitle),
      reason: safeText(
        card.ask?.question ||
          card.progress?.detail ||
          question ||
          card.permission?.description ||
          card.permission?.title ||
          fallback,
      ),
      nextStep: card.progress ? "Check the reported delay with the agent." : nextStep,
      actor,
      workspaceId: card.workspaceId,
      workspaceName: card.workspaceName ? safeText(card.workspaceName) : null,
      updatedAt: card.updatedAt,
      agentId: card.agentId,
      requestId: card.permission?.id ?? null,
      pullRequestUrl: null,
    };
  }
  const pr = row.pr;
  const workspace = workspaceId
    ? pr.targets.find((target) => target.workspaceId === workspaceId)
    : pr.targets.length === 1
      ? pr.targets[0]
      : null;
  const issues = pr.issues.map((issue) => issueLabels[issue]);
  const watchBlocked = pr.watches.some(watchNeedsAttention);
  if (watchBlocked) issues.push("watch needs attention");
  if (pr.status === "unavailable") issues.push("PR status unavailable");
  return {
    id: row.key,
    kind: "pull_request",
    state: "pending",
    priority,
    title: safeText(pr.title),
    reason: issues.join(", ") || "The pull request needs review.",
    nextStep: watchBlocked
      ? "Inspect the watch and verify the current PR state."
      : tier === 3
        ? "Check the watch before sending a duplicate follow-up."
        : "Check the PR and identify the smallest next step.",
    actor: tier === 3 ? "watcher" : "hermes",
    workspaceId: workspace?.workspaceId ?? workspaceId ?? null,
    workspaceName: workspace ? safeText(workspace.workspaceName) : null,
    updatedAt: row.completion?.updatedAt ?? null,
    agentId: row.completion?.agentId ?? null,
    requestId: null,
    pullRequestUrl: pr.url,
  };
}

async function agentCards(paseo: PaseoApi, workspaceId?: string) {
  const cards: InboxCard[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const result = await paseo.agents.list({
      scope: "active",
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const { agent, project } of result.entries) {
      if (workspaceId && agent.workspaceId !== workspaceId) continue;
      cards.push(
        ...cardsForAgent(agent, {
          ...local,
          projectName: project.projectName,
          projectKey: project.projectKey,
          workspaceName: project.workspaceName,
          branch: project.checkout?.currentBranch,
        }),
      );
    }
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return { cards: sortCards(cards), truncated: Boolean(cursor) };
}

async function pullRequests(workspaceId?: string) {
  let pages: PullRequestPages = new Map();
  let cursor: string | undefined;
  // PR discovery runs GitHub reads. Bound the time and disclose any uncovered workspaces.
  const controller = new AbortController();
  // Paseo gives plugin RPCs 30 seconds on current runtimes.
  const deadline = setTimeout(() => controller.abort(), 18_000);
  let partial = false;
  try {
    for (let page = 0; page < 3; page += 1) {
      const response = await callPrWatcher(
        { operation: "list", workspaceId, cursor, refresh: "background" },
        listPullRequests.output,
        controller.signal,
      );
      if (workspaceId && response.workspaceId !== workspaceId) {
        return { coverage: "unavailable" as const, rows: [] };
      }
      pages = replacePullRequestPage(pages, cursor, response);
      partial ||= Boolean(response.stale);
      cursor = response.nextCursor ?? undefined;
      if (!cursor) break;
    }
  } catch {
    if (pages.size === 0) return { coverage: "unavailable" as const, rows: [] };
    partial = true;
  } finally {
    clearTimeout(deadline);
  }
  const result = collectPullRequestPages(pages);
  return {
    coverage:
      partial || cursor || result.skipped.length ? ("partial" as const) : ("complete" as const),
    rows: result.rows.map((pr) => ({ ...pr, ...local })),
  };
}

export async function readActionFeed(
  { workspaceId, limit, after }: ActionFeedInput,
  { paseo }: { paseo: PaseoApi },
): Promise<ActionFeedOutput> {
  const [agents, prs] = await Promise.all([
    agentCards(paseo, workspaceId),
    pullRequests(workspaceId),
  ]);
  const rows = actionRows(agents.cards, prs.rows.filter(needsAttention), prs.rows).sort(
    (left, right) =>
      priorityTier(left) - priorityTier(right) ||
      (decision(left) && "agent" in left && "agent" in right
        ? left.agent.updatedAt.localeCompare(right.agent.updatedAt)
        : 0),
  );
  const items = [...new Map(rows.map((row) => [row.key, normalize(row, workspaceId)])).values()];
  const position = after ? items.findIndex((item) => item.id === after) : -1;
  if (after && position < 0)
    throw new Error("The priority list changed. Start again without a cursor.");
  const end = position + 1 + limit;
  const pending = items.filter((item) => item.state === "pending").length;
  return {
    version: 1,
    observedAt: new Date().toISOString(),
    workspaceId: workspaceId ?? null,
    coverage: { agents: agents.truncated ? "partial" : "complete", pullRequests: prs.coverage },
    counts: { total: items.length, pending, historical: items.length - pending },
    nextCursor: end < items.length ? items[end - 1].id : null,
    items: items.slice(position + 1, end),
  };
}
