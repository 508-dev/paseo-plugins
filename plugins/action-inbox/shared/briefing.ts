import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const briefingInput = z.object({
  locale: z.string().max(40),
  items: z
    .array(
      z.object({
        kind: z.enum(["question", "approval", "attention", "failed", "review", "pr"]),
        workspace: z.string().max(80),
        title: z.string().max(120),
        state: z.string().max(100),
      }),
    )
    .min(1)
    .max(12),
});

export const highlights = z
  .array(
    z.object({
      index: z.number().int().nonnegative().max(11),
      sentence: z.string().trim().min(1).max(180),
    }),
  )
  .min(1)
  .max(3);

export const generateBriefing = defineRpc({
  name: "briefing.generate",
  input: briefingInput,
  output: z.object({ model: z.string(), picks: highlights }),
});

export const briefingFailure = z.object({
  at: z.string().datetime(),
  model: z.string().max(160).nullable(),
  reason: z.enum([
    "catalog",
    "unavailable",
    "busy",
    "timeout",
    "login",
    "limit",
    "runner",
    "invalid",
  ]),
});

export const briefingStatus = defineRpc({
  name: "briefing.status",
  input: z.object({}),
  output: z.object({
    model: z.string().nullable(),
    lastFailure: briefingFailure.nullable(),
  }),
});
