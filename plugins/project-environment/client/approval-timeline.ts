import type { PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import { z } from "zod";

export const approvalItem = z.object({ approvalId: z.string().uuid() });
export const proposalItem = z.object({ proposalId: z.string().uuid() });
const result = z.discriminatedUnion("kind", [
  approvalItem.extend({ kind: z.literal("environment.approval") }),
  proposalItem.extend({ kind: z.literal("environment.proposal") }),
]);
const blocks = z.tuple([z.object({ type: z.literal("text"), text: z.string() })]);

// Providers expose MCP failures as content blocks, plain text, or an error message.
// Only the broker's typed request reference crosses into the timeline renderer.
function reference(output: unknown) {
  const wrapped = z.object({ content: z.unknown() }).safeParse(output);
  const content = wrapped.success ? wrapped.data.content : output;
  const parsed = blocks.safeParse(content);
  const text = parsed.success ? parsed.data[0].text : content;
  if (typeof text !== "string" || text.length > 2048) return;
  try {
    const request = result.safeParse(JSON.parse(text));
    if (request.success) return request.data;
  } catch {
    // Ordinary tool output.
  }
}

export const transformApproval: PluginTimelineTransformerContribution<"tool_call">["transform"] = ({
  item,
  phase,
}) => {
  if (phase !== "complete" || (item.status !== "failed" && item.status !== "completed")) return;
  const tool = item.name.replace(/^(?:project_environment\.|mcp__project_environment__)/, "");
  if (tool !== "project_environment_run" && tool !== "project_environment_propose_variable") return;
  const error = z.object({ message: z.string() }).safeParse(item.error);
  const request =
    (item.detail.type === "unknown" && reference(item.detail.output)) ||
    reference(error.success ? error.data.message : item.error);
  if (!request) return;
  if (request.kind === "environment.proposal") {
    if (tool !== "project_environment_propose_variable") return;
    return {
      items: [
        {
          type: "plugin",
          kind: "variable-proposal",
          version: 1,
          data: { proposalId: request.proposalId },
        },
      ],
    };
  }
  if (tool !== "project_environment_run") return;
  return {
    items: [
      {
        type: "plugin",
        kind: "environment-approval",
        version: 1,
        data: { approvalId: request.approvalId },
      },
    ],
  };
};
