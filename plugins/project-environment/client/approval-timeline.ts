import type { PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import { z } from "zod";

export const approvalItem = z.object({ approvalId: z.string().uuid() });
const result = approvalItem.extend({ kind: z.literal("environment.approval") });
const blocks = z.tuple([z.object({ type: z.literal("text"), text: z.string() })]);

// Providers expose MCP failures as content blocks, plain text, or an error message.
// Only the broker's typed request reference crosses into the timeline renderer.
function requestId(output: unknown) {
  const wrapped = z.object({ content: z.unknown() }).safeParse(output);
  const content = wrapped.success ? wrapped.data.content : output;
  const parsed = blocks.safeParse(content);
  const text = parsed.success ? parsed.data[0].text : content;
  if (typeof text !== "string" || text.length > 2048) return;
  try {
    const request = result.safeParse(JSON.parse(text));
    if (request.success) return request.data.approvalId;
  } catch {
    // Ordinary tool output.
  }
}

export const transformApproval: PluginTimelineTransformerContribution<"tool_call">["transform"] = ({
  item,
  phase,
}) => {
  if (phase !== "complete" || (item.status !== "failed" && item.status !== "completed")) return;
  if (
    ![
      "project_environment_run",
      "project_environment.project_environment_run",
      "mcp__project_environment__project_environment_run",
    ].includes(item.name)
  )
    return;
  const error = z.object({ message: z.string() }).safeParse(item.error);
  const approvalId =
    (item.detail.type === "unknown" && requestId(item.detail.output)) ||
    requestId(error.success ? error.data.message : item.error);
  if (!approvalId) return;
  return {
    items: [{ type: "plugin", kind: "environment-approval", version: 1, data: { approvalId } }],
  };
};
