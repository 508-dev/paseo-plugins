import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const actionFeed = defineRpc({
  name: "actions.list.v1",
  input: z.object({
    workspaceId: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(100).default(15),
    after: z.string().min(1).max(2_048).optional(),
  }),
  output: z.object({
    version: z.literal(1),
    observedAt: z.string(),
    workspaceId: z.string().nullable(),
    coverage: z.object({
      agents: z.enum(["complete", "partial"]),
      pullRequests: z.enum(["complete", "partial", "unavailable"]),
    }),
    counts: z.object({ total: z.number(), pending: z.number(), historical: z.number() }),
    nextCursor: z.string().nullable(),
    items: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["question", "approval", "attention", "failed", "review", "pull_request"]),
        state: z.enum(["pending", "historical"]),
        priority: z.enum(["decision", "watch_blocked", "review", "watching"]),
        title: z.string(),
        reason: z.string(),
        nextStep: z.string(),
        actor: z.enum(["owner", "hermes", "watcher"]),
        workspaceId: z.string().nullable(),
        workspaceName: z.string().nullable(),
        updatedAt: z.string().nullable(),
        agentId: z.string().nullable(),
        requestId: z.string().nullable(),
        pullRequestUrl: z.string().nullable(),
      }),
    ),
  }),
});

export type ActionFeedInput = z.output<typeof actionFeed.input>;
export type ActionFeedOutput = z.output<typeof actionFeed.output>;
