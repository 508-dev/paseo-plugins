import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const inboxPreferences = defineSettings({
  id: "inbox",
  scope: "device",
  version: 1,
  schema: z.object({
    snoozes: z
      .record(
        z.string(),
        z.object({
          until: z.number(),
          revision: z.string(),
          condition: z.enum(["tomorrow", "changed", "checks"]),
        }),
      )
      .optional(),
    loopSource: z.object({ hostId: z.string(), workspaceId: z.string() }).optional(),
    readTokens: z.record(z.string(), z.string()).default({}),
    autoBriefing: z.boolean().optional(),
    briefingScopes: z.record(z.string(), z.boolean()).default({}),
    showFailures: z.boolean().default(false),
    showSubagents: z.boolean().default(false),
  }),
});

// A previous preview saved per-filter preferences. Carry any opt-out forward
// until the user explicitly chooses a device-wide setting.
export function automaticBriefing(values: z.infer<typeof inboxPreferences.schema>) {
  return values.autoBriefing ?? !Object.values(values.briefingScopes).includes(false);
}
