import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const delivery = z.enum([
  "sent",
  "suppressed",
  "deduplicated",
  "rate_limited",
  "failed",
  "unsupported",
]);
export type Delivery = z.infer<typeof delivery>;

export const notificationCheck = defineRpc({
  name: "notifications.check",
  input: z.object({ test: z.boolean() }).strict(),
  output: z.object({ status: delivery.nullable() }),
});
