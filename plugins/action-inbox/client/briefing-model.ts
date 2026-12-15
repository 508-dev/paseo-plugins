import type { ActionRow } from "./next-actions";

export function decision(row: ActionRow) {
  return "agent" in row && ["question", "approval", "attention"].includes(row.agent.kind);
}

export function candidates(rows: ActionRow[]) {
  const waiting = rows
    .filter(decision)
    .sort((a, b) =>
      "agent" in a && "agent" in b ? a.agent.updatedAt.localeCompare(b.agent.updatedAt) : 0,
    );
  const others = rows.filter((r) => !decision(r));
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
  const selected =
    picks?.map(({ index, sentence }) => ({ row: items[index], sentence })) ??
    items.slice(0, 3).map((row) => ({ row, sentence: "" }));
  const oldest = items.find(decision);
  if (oldest && !selected.some(({ row }) => decision(row))) {
    selected.unshift({ row: oldest, sentence: "" });
  }
  return selected.sort((a, b) => Number(decision(b.row)) - Number(decision(a.row))).slice(0, 3);
}
