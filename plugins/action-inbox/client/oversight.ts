import { readToken, type InboxCard } from "../shared/inbox-model";
import { prKey, type HostedPr } from "../shared/next-actions";
import type { Project, QueueRow, Worker } from "./queue";

export type Snooze = {
  until: number;
  revision: string;
  condition: "tomorrow" | "changed" | "checks";
};
export function fingerprint(value: string) {
  let key = 0xcbf29ce484222325n;
  for (let i = 0; i < value.length; i++)
    key = BigInt.asUintN(64, (key ^ BigInt(value.charCodeAt(i))) * 0x100000001b3n);
  return key.toString(16);
}
export function stamp(row: QueueRow) {
  if ("agent" in row)
    return row.agent.ask ? fingerprint(JSON.stringify(row.agent.ask)) : readToken(row.agent);
  if ("pr" in row) {
    const p = row.pr;
    return fingerprint(JSON.stringify([p.head, p.updatedAt, p.status, p.issues, p.watches]));
  }
  return fingerprint(row.key);
}
export function snooze(row: QueueRow, condition: Snooze["condition"], now = new Date()): Snooze {
  const day = new Date(now);
  day.setDate(day.getDate() + 1);
  day.setHours(8, 0, 0, 0);
  return {
    condition,
    revision: stamp(row),
    until: condition === "tomorrow" ? day.getTime() : now.getTime() + 7 * 86400000,
  };
}
export function resting(row: QueueRow, entry: Snooze | undefined, now: number) {
  if (!entry || entry.until <= now || "project" in row) return false;
  if ("agent" in row && (row.agent.kind === "approval" || row.agent.kind === "attention"))
    return false;
  if ("pr" in row && entry.condition === "checks")
    return (
      row.pr.status === "checking" &&
      !row.pr.issues.length &&
      !row.pr.watches.some((w) => w.status === "paused" || w.status === "uncertain" || w.lastError)
    );
  return stamp(row) === entry.revision;
}
export function limitFailure(card: InboxCard) {
  return (
    card.kind === "failed" &&
    /(?:usage|rate|[0-9]+[- ]hour) limit|quota exceeded|too many requests/i.test(card.error ?? "")
  );
}
export function groupsFor(project: Project, prs: HostedPr[], cards: InboxCard[]) {
  // Connected components never cross a host or project boundary.
  const parent = new Map(project.workers.map((w) => [w.agentId, w.agentId]));
  function root(id: string) {
    while (parent.get(id) && parent.get(id) !== id) id = parent.get(id)!;
    return id;
  }
  const keys = new Map<string, string>();
  const links = new Map<string, Set<string>>();
  for (const w of project.workers) {
    const keysForWorker = [JSON.stringify(["agent", w.agentId])];
    if (w.parent) keysForWorker.push(JSON.stringify(["agent", w.parent]));
    if (w.workspaceId) keysForWorker.push(JSON.stringify(["workspace", w.workspaceId]));
    const matched = prs.filter(
      (pr) =>
        pr.hostId === w.hostId &&
        pr.targets.some((t) => t.workspaceId === w.workspaceId && t.expectedBranch === w.branch),
    );
    if (matched.length === 1) {
      keysForWorker.push(JSON.stringify(["pr", prKey(matched[0])]));
      links.set(w.agentId, new Set([matched[0].repository + "#" + matched[0].number]));
    }
    for (const key of keysForWorker) {
      const first = keys.get(key);
      if (first) parent.set(root(w.agentId), root(first));
      else keys.set(key, w.agentId);
    }
  }
  const groups = new Map<string, { workers: Worker[]; names: Set<string>; links: Set<string> }>();
  for (const w of project.workers) {
    const id = root(w.agentId);
    const group = groups.get(id) ?? {
      workers: [] as Worker[],
      names: new Set<string>(),
      links: new Set<string>(),
    };
    group.workers.push(w);
    if (w.workspaceName) group.names.add(w.workspaceName);
    for (const link of links.get(w.agentId) ?? []) group.links.add(link);
    groups.set(id, group);
  }
  const states = new Map(
    cards
      .filter((c) => c.projectKey === project.projectKey)
      .map((c) => [c.agentId, c.progress ? ("overdue" as const) : c.kind]),
  );
  return [...groups].map(([key, g]) => ({
    key,
    label: [...g.names, ...g.links].join(" · "),
    members: g.workers
      .sort((a, b) => Number(!!a.parent) - Number(!!b.parent))
      .map((worker) => ({ worker, state: states.get(worker.agentId) })),
  }));
}

// Inactivity is a signal for review, never proof that a merge was requested.
export function quietReady(pr: HostedPr, now: number) {
  return (
    pr.status === "ready" &&
    !pr.issues.length &&
    !pr.watches.length &&
    !!pr.updatedAt &&
    now - Date.parse(pr.updatedAt) >= 30 * 60000
  );
}
export function outcomes(workers: Worker[], now: number) {
  return workers
    .flatMap((w) =>
      w.progress && Date.parse(w.progress.at) <= now && now - Date.parse(w.progress.at) < 86400000
        ? [{ worker: w, report: w.progress }]
        : [],
    )
    .sort((a, b) => b.report.at.localeCompare(a.report.at));
}
