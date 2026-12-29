import { randomUUID } from "node:crypto";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { askKey, progressKey, decision, reportInput, reports } from "../shared/oversight";

// Serialize a session's concurrent tool calls so a late resolve cannot clear a new decision.
const pending = new Set<string>();
export const report = defineAgentTool({
  name: "inbox_report",
  description:
    "Report to Action Inbox for this agent only. ask: one outstanding human decision with options, optional zero-based recommended index and unblocks. Never request credentials or bypass native permission prompts. Wait for the human's reply, then resolve with its revision. progress: report an outcome stage, detail and optional ISO dueAt for expected merge, deploy or quota reset. Update when complete. clear removes the outcome only.",
  input: reportInput,
  async execute(input, { agent, paseo }) {
    if (pending.has(agent.id)) return { isError: true, text: "Retry after the previous report." };
    pending.add(agent.id);
    try {
      const handle = paseo.agents.ref(agent.id);
      const at = new Date().toISOString();
      if (input.operation === "progress" && input.outcome) {
        await handle.setMetadata({ [progressKey]: { ...input.outcome, at } });
      } else if (input.operation === "clear") {
        await handle.setMetadata({ [progressKey]: null });
      } else {
        const current = (await handle.refresh())?.agent;
        if (!current || current.archivedAt) return { isError: true, text: "Agent unavailable." };
        const existing = reports(current).ask;
        if (input.operation === "ask" && input.decision) {
          if (existing)
            return { isError: true, text: "Decision already pending: " + existing.revision };
          const value = decision.parse({ ...input.decision, at, revision: randomUUID() });
          await handle.setMetadata({ [askKey]: value });
          return { text: "Awaiting human reply. Revision " + value.revision };
        }
        if (input.operation !== "resolve" || !existing || existing.revision !== input.revision)
          return { isError: true, text: "Missing report or stale revision." };
        await handle.setMetadata({ [askKey]: null });
      }
      return { text: "Action Inbox updated." };
    } finally {
      pending.delete(agent.id);
    }
  },
});
