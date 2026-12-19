import { watchNeedsAttention, type ActionRow } from "./next-actions";

export function decision(row: ActionRow) {
  return "agent" in row && ["question", "approval", "attention"].includes(row.agent.kind);
}

// A watch can handle routine PR issues. Never assume an unhealthy watch will follow up.
export function priorityTier(row: ActionRow) {
  if (decision(row)) return 0;
  if ("agent" in row) return 2;
  const { status, watches, issues } = row.pr;
  if (watches.some(watchNeedsAttention)) return 1;
  if (status !== "unavailable" && issues.length && watches.some((w) => w.status === "watching"))
    return 3;
  return 2;
}

export function candidates(rows: ActionRow[]) {
  const waiting = rows
    .filter(decision)
    .sort((a, b) =>
      "agent" in a && "agent" in b ? a.agent.updatedAt.localeCompare(b.agent.updatedAt) : 0,
    );
  const others = rows.filter((r) => !decision(r)).sort((a, b) => priorityTier(a) - priorityTier(b));
  // Reserve room for PR blockers even during a burst of approval requests.
  return [...waiting.slice(0, Math.max(8, 12 - others.length)), ...others].slice(0, 12);
}

export function facts(row: ActionRow) {
  if ("pr" in row)
    return {
      kind: "pr" as const,
      workspace: row.pr.repository.slice(0, 80),
      title: row.pr.title.slice(0, 120),
      state: [row.pr.status, ...row.pr.issues, ...new Set(row.pr.watches.map((w) => w.status))]
        .join(", ")
        .slice(0, 100),
    };
  const a = row.agent;
  return {
    kind: a.kind,
    workspace: (a.workspaceName || a.projectName).slice(0, 80),
    title: a.agentTitle.slice(0, 120),
    state: (a.permission?.detail?.type || a.kind).slice(0, 100),
  };
}

export function priorityRows(items: ActionRow[], picks?: { index: number; sentence: string }[]) {
  // Rank within a tier only. Include omitted rows so model picks can't crowd out decisions.
  const ranked = new Map(picks?.map(({ index, sentence }, rank) => [index, { rank, sentence }]));
  const limit = Math.min(
    3,
    Math.max(picks?.length ?? 3, items.filter((row) => priorityTier(row) < 2).length),
  );
  return items
    .map((row, index) => ({ row, choice: ranked.get(index) }))
    .sort(
      (a, b) =>
        priorityTier(a.row) - priorityTier(b.row) ||
        (a.choice?.rank ?? items.length) - (b.choice?.rank ?? items.length),
    )
    .slice(0, limit)
    .map(({ row, choice }) => ({ row, sentence: choice?.sentence ?? "" }));
}
