import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { actionFeed } from "../shared/action-feed";

const id = z.literal("actions.list.v1");
const input = actionFeed.input.strict();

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
          "Ranked pending decisions, PR attention and review history. Follow nextCursor with after.",
        inputSchema: z.toJSONSchema(input, { io: "input" }),
        outputSchema: z.toJSONSchema(actionFeed.output),
      },
    ],
  };
}

export const queryRead = defineRpc({
  name: "reads.query.v1",
  input: z.strictObject({ id, input }),
  output: z.object({ id, data: actionFeed.output }),
});
