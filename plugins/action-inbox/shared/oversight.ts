import { z } from "zod";
import type { PaseoAgent, PaseoAgentHandle } from "@getpaseo/client";
import type { InboxCard } from "./inbox-model";

const line = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine((value) => Array.from(value).every((char) => char.charCodeAt(0) >= 32));
const choice = z.object({
  question: z.string().trim().min(1).max(1000),
  options: z.array(line).min(2).max(5),
  recommended: z.number().int().nonnegative().optional(),
  unblocks: line,
});
export const decision = choice
  .extend({ revision: z.string().uuid(), at: z.string().datetime() })
  .refine(
    (v) => new Set(v.options).size === v.options.length && (v.recommended ?? 0) < v.options.length,
  );
const progress = z.object({
  stage: z.enum(["awaitingMerge", "awaitingDeploy", "limited", "merged", "deployed", "resumed"]),
  detail: line,
  dueAt: z.string().datetime({ offset: true }).optional(),
});
export const outcome = progress.extend({ at: z.string().datetime() });
export const reportInput = z
  .object({
    operation: z.enum(["ask", "resolve", "progress", "clear"]),
    decision: choice.optional(),
    outcome: progress.optional(),
    revision: z.string().uuid().optional(),
  })
  .strict();
export type Decision = z.infer<typeof decision>;
export type Outcome = z.infer<typeof outcome>;
export const askKey = "actionInboxDecisionV1";
export const progressKey = "actionInboxOutcomeV1";
export function reports(agent: Pick<PaseoAgent, "metadata">) {
  return {
    ask: decision.safeParse(agent.metadata?.[askKey]).data,
    progress: outcome.safeParse(agent.metadata?.[progressKey]).data,
  };
}
export function overdue(value: Outcome, now: number) {
  if (!["awaitingMerge", "awaitingDeploy", "limited"].includes(value.stage)) return false;
  return now >= (value.dueAt ? Date.parse(value.dueAt) : Date.parse(value.at) + 30 * 60000);
}
export function reportCards(
  agent: PaseoAgent,
  base: Omit<InboxCard, "permission" | "kind" | "key">,
  now: number,
) {
  const { ask, progress } = reports(agent);
  const rows: InboxCard[] = [];
  if (ask)
    rows.push({
      ...base,
      key: JSON.stringify([base.hostId, agent.id, "ask", ask.revision]),
      updatedAt: ask.at,
      kind: "question",
      permission: null,
      ask,
    });
  if (
    progress &&
    overdue(progress, now) &&
    agent.status !== "running" &&
    !ask &&
    !agent.pendingPermissions.length &&
    agent.attentionReason !== "permission" &&
    agent.status !== "error" &&
    agent.attentionReason !== "error"
  )
    rows.push({
      ...base,
      key: JSON.stringify([base.hostId, agent.id, "late"]),
      updatedAt: progress.at,
      kind: "failed",
      permission: null,
      progress,
    });
  return rows;
}
export async function recheck(card: InboxCard, handle: PaseoAgentHandle) {
  const current = (await handle.refresh())?.agent;
  if (
    !current ||
    current.id !== card.agentId ||
    current.workspaceId !== card.workspaceId ||
    current.archivedAt ||
    current.background ||
    current.activeTurn ||
    current.pendingPermissions.length ||
    current.attentionReason === "permission"
  )
    return null;
  return current;
}
export async function reply(card: InboxCard, handle: PaseoAgentHandle, index: number) {
  const current = await recheck(card, handle);
  const live = current && reports(current).ask;
  if (
    !current ||
    !["idle", "error"].includes(current.status) ||
    !live ||
    JSON.stringify(live) !== JSON.stringify(card.ask) ||
    !live.options[index]
  )
    return false;
  await handle.send(
    `My choice for Action Inbox decision ${live.revision} is option ${index + 1}: ${JSON.stringify(live.options[index])}. This answers only this question. Respect all existing permissions. Resolve that revision with inbox_report.`,
    { messageId: live.revision },
  );
  return true;
}
export async function archiveFinished(card: InboxCard, handle: PaseoAgentHandle) {
  if (card.kind !== "review") return false;
  const current = await recheck(card, handle);
  if (
    !current ||
    current.status !== "idle" ||
    current.updatedAt !== card.agentUpdatedAt ||
    current.attentionReason !== "finished" ||
    !current.requiresAttention ||
    reports(current).ask ||
    ["awaitingMerge", "awaitingDeploy", "limited"].includes(
      reports(current).progress?.stage ?? "",
    ) ||
    (current.attentionTimestamp ?? current.updatedAt) !== card.updatedAt
  )
    return false;
  await handle.archive();
  return true;
}
