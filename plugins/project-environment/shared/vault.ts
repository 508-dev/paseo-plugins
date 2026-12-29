import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { variableName, variableTarget } from "./environment";

// Explicit field references only. No interpolation, files with query options, or templates.
export const vaultName = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\p{L}\p{N}_. -]+$/u)
  .refine((v) => v.trim() === v && ![".", ".."].includes(v));
export const reference = z
  .string()
  .max(1024)
  .refine((v) => {
    if (!v.startsWith("op://")) return false;
    const parts = v.slice(5).split("/");
    return (
      [3, 4].includes(parts.length) && parts.every((part) => vaultName.safeParse(part).success)
    );
  });
const common = z.object({ target: variableTarget, name: variableName });
export const vaultChange = defineRpc({
  name: "environment.vault",
  input: z.discriminatedUnion("action", [
    common
      .extend({ action: z.literal("link"), description: z.string().max(500), reference })
      .strict(),
    common.extend({ action: z.literal("review"), vault: vaultName }).strict(),
    common
      .extend({
        action: z.literal("move"),
        vault: vaultName,
        revision: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
    common
      .extend({
        action: z.literal("edit"),
        description: z.string().max(500),
        previous: z.boolean(),
        askFirst: z.boolean(),
      })
      .strict(),
  ]),
  output: z.object({
    status: z.enum(["saved", "review", "failed", "uncertain", "missing", "conflict"]),
    revision: z.string().optional(),
    destination: z.object({ id: z.string(), name: z.string() }).optional(),
  }),
});
