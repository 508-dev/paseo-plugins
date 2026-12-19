import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { WatchRecord } from "./state.js";

const id = z.literal("watches.summary.v1");
const input = z.strictObject({ workspaceId: z.string().min(1).max(200).optional() });
const count = z.number().int().nonnegative();
const output = z.strictObject({
  workspaceId: z.string().nullable(),
  watching: count,
  paused: count,
  uncertain: count,
  closed: count,
  withErrors: count,
});

export const describeReads = defineRpc({
  name: "reads.describe.v1",
  input: z.strictObject({}),
  output: z.object({
    reads: z.array(
      z.object({
        id,
        description: z.string(),
        inputSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.record(z.string(), z.unknown()),
      }),
    ),
  }),
});

export function describe() {
  return {
    reads: [
      {
        id: id.value,
        description:
          "Counts by watch status and number with errors. Workspace filters match explicitly linked watches only.",
        inputSchema: z.toJSONSchema(input, { io: "input" }),
        outputSchema: z.toJSONSchema(output),
      },
    ],
  };
}

export const queryRead = defineRpc({
  name: "reads.query.v1",
  input: z.strictObject({ id, input }),
  output: z.object({ id, data: output }),
});

export function summarize(
  watches: Pick<WatchRecord, "status" | "workspaceId" | "lastError">[],
  workspaceId?: string,
) {
  const data = {
    workspaceId: workspaceId ?? null,
    watching: 0,
    paused: 0,
    uncertain: 0,
    closed: 0,
    withErrors: 0,
  };
  for (const watch of watches) {
    if (workspaceId !== undefined && workspaceId !== watch.workspaceId) continue;
    data[watch.status]++;
    if (watch.lastError) data.withErrors++;
  }
  return data;
}
