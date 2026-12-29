import { quietReady } from "./oversight";
import type { Outcome } from "../shared/oversight";
import { priorityTier } from "../shared/briefing-model";
import type { InboxCard } from "../shared/inbox-model";
import {
  actionRows,
  needsAttention,
  prKey,
  type HostedPr,
  type ActionRow,
} from "../shared/next-actions";

export const sections = ["needsYou", "blocked", "running", "toReview"] as const;
export type Section = (typeof sections)[number];
export interface Location {
  hostId: string;
  hostLabel: string;
  projectKey: string;
  projectName: string;
}
export interface Worker extends Location {
  workspaceName?: string | null;
  progress?: Outcome;
  branch?: string | null;
  agentId: string;
  workspaceId: string | null;
  title: string;
  parent: string | null;
  running: boolean;
}
export interface Step extends Location {
  key: string;
  description: string;
  url: string;
}
export interface Project extends Location {
  key: string;
  workers: Worker[];
  managers: Worker[];
  counts: Record<Section, number>;
}
export type QueueRow = ActionRow | { key: string; step: Step } | { key: string; project: Project };
export function isDecision(card: InboxCard) {
  return card.kind === "question" || card.kind === "approval" || card.kind === "attention";
}
export function decisions(cards: InboxCard[]) {
  return [...new Map(cards.filter(isDecision).map((c) => [c.key, c])).values()].sort(
    (a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.key.localeCompare(b.key),
  );
}

export function readSteps(data: unknown, hostId: string, hostLabel: string, workspace: string) {
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  const steps = new Map<string, Step>();
  for (const tuple of items) {
    if (
      !Array.isArray(tuple) ||
      tuple.length !== 3 ||
      !tuple.every((x) => typeof x === "string" && x.trim())
    )
      continue;
    const [projectName, description, raw] = tuple.map((x) => x.trim());
    if (!/^https:\/\//i.test(raw) || projectName.length > 200 || description.length > 4000)
      continue;
    try {
      const url = new URL(raw);
      if (url.username || url.password || url.protocol !== "https:") continue;
      const key = JSON.stringify(["loop", hostId, workspace, projectName, description, url.href]);
      steps.set(key, {
        key,
        hostId,
        hostLabel,
        projectName,
        projectKey: JSON.stringify([hostId, "loop", workspace, projectName]),
        description,
        url: url.href,
      });
    } catch {
      continue;
    }
  }
  return [...steps.values()];
}

export function buildQueue(
  cards: InboxCard[],
  workers: Worker[],
  steps: Step[],
  prs: HostedPr[],
  host: string | null,
  projectKey: string | null,
  showSubagents: boolean,
  stale: { steps: boolean; prs: ReadonlyMap<string, number> } = { steps: false, prs: new Map() },
) {
  const projects = new Map<string, Project>();
  const workspaces = new Map<string, Set<string>>();
  function group(l: Location) {
    let project = projects.get(l.projectKey);
    if (!project) {
      project = {
        hostId: l.hostId,
        hostLabel: l.hostLabel,
        projectKey: l.projectKey,
        projectName: l.projectName,
        key: "project:" + l.projectKey,
        workers: [],
        managers: [],
        counts: { needsYou: 0, blocked: 0, running: 0, toReview: 0 },
      };
      projects.set(l.projectKey, project);
    }
    return project;
  }
  const here = (l: { hostId: string }) => !host || l.hostId === host;
  const match = (l: Location) => here(l) && (!projectKey || projectKey === l.projectKey);
  const visible = cards.filter(
    (c) => here(c) && (showSubagents || !c.isSubagent || !!c.progress || isDecision(c)),
  );
  const results: Record<Section, QueueRow[]> = {
    needsYou: [],
    blocked: [],
    running: [],
    toReview: [],
  };
  const waiting = new Set(
    cards.filter(isDecision).map((c) => JSON.stringify([c.hostId, c.agentId])),
  );
  for (const w of workers.filter(here)) {
    const project = group(w);
    const running = w.running && !waiting.has(JSON.stringify([w.hostId, w.agentId]));
    project.workers.push({ ...w, running });
    if (running) project.counts.running++;
    if (w.workspaceId) {
      const k = JSON.stringify([w.hostId, w.workspaceId]);
      const keys = workspaces.get(k) ?? new Set<string>();
      keys.add(w.projectKey);
      workspaces.set(k, keys);
    }
  }
  for (const c of [...decisions(visible), ...visible.filter((c) => !isDecision(c))]) {
    const section = c.kind === "failed" ? "blocked" : c.kind === "review" ? "toReview" : "needsYou";
    group(c).counts[section]++;
    if (match(c)) results[section].push({ agent: c, key: c.key });
  }
  for (const step of steps.filter(here)) {
    const project = group(step);
    if (!stale.steps) project.counts.needsYou++;
    if (match(step)) results.needsYou.push({ step, key: step.key });
  }
  const filteredPrs: HostedPr[] = [];
  const completions = new Map(
    actionRows(visible, prs).flatMap((row) =>
      "pr" in row && row.completion ? [[row.key, row.completion] as const] : [],
    ),
  );
  for (const pr of prs.filter(here)) {
    const keys = new Set(
      [...pr.targets, ...pr.watches].flatMap((t) =>
        t.workspaceId
          ? [...(workspaces.get(JSON.stringify([pr.hostId, t.workspaceId])) ?? [])]
          : [],
      ),
    );
    if (!keys.size)
      keys.add(
        group({
          hostId: pr.hostId,
          hostLabel: pr.hostLabel,
          projectName: pr.repository,
          projectKey: JSON.stringify([pr.hostId, "repo", pr.repository]),
        }).projectKey,
      );
    const included = !projectKey || keys.has(projectKey);
    if (included) filteredPrs.push(pr);
    if (needsAttention(pr) || quietReady(pr, Date.now())) {
      if (!stale.prs.has(pr.hostId)) for (const k of keys) projects.get(k)!.counts.blocked++;
      if (included)
        results.blocked.push({ key: prKey(pr), pr, completion: completions.get(prKey(pr)) });
    }
  }
  for (const project of projects.values()) {
    const parents = new Set(project.workers.map((w) => w.parent).filter(Boolean));
    project.managers = project.workers.filter((w) => parents.has(w.agentId));
    if (match(project) && project.counts.running)
      results.running.push({
        key: project.key,
        project: { ...project, workers: project.workers.filter((w) => w.running) },
      });
  }
  results.running.sort(
    (a, b) =>
      ("project" in b ? b.project.counts.running : 0) -
      ("project" in a ? a.project.counts.running : 0),
  );
  const directory = [...projects.values()]
    .filter(match)
    .map((project) => ({ key: project.key, project }));
  return { results, projects: [...projects.values()], directory, filteredPrs };
}

export function highlights(rows: QueueRow[], stale: (row: QueueRow) => unknown) {
  return rows
    .filter(
      (row): row is ActionRow =>
        ("agent" in row || "pr" in row) && !stale(row) && priorityTier(row) < 3,
    )
    .sort((a, b) => priorityTier(a) - priorityTier(b))
    .slice(0, 3);
}
