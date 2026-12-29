import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const reviewMinutes = ["1", "5", "10", "15", "20", "30", "60"] as const;
export const requestSettings = defineSettings({
  id: "requests",
  scope: "host",
  version: 1,
  schema: z.object({ minutes: z.enum(reviewMinutes).default("10") }),
});
export function requestDeadline(minutes: (typeof reviewMinutes)[number] = "10") {
  return Date.now() + Number(minutes) * 60_000;
}
