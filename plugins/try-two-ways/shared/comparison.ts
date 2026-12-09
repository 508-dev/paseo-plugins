import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const snapshot = defineRpc({
  name: "comparison.snapshot",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({ head: commit, clean: z.boolean() }),
});
export const diff = defineRpc({
  name: "comparison.diff",
  input: z.object({ workspaceId: z.string().min(1), base: commit }),
  output: z.object({ tracked: z.string(), untracked: z.string(), truncated: z.boolean() }),
});

const attempt = z.object({
  label: z.enum(["A", "B"]),
  provider: z.string(),
  workspaceId: z.string().optional(),
  agentId: z.string().optional(),
  error: z.string().optional(),
});
export const comparisonResult = z.object({ base: commit, attempts: z.tuple([attempt, attempt]) });
export type ComparisonResult = z.infer<typeof comparisonResult>;
