import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const providers = z.enum([
  "keychain",
  "secret-service",
  "systemd",
  "systemd-user",
  "passphrase",
]);
export type Provider = z.infer<typeof providers>;
const state = z.object({
  status: z.enum(["plaintext", "locked", "encrypted", "interrupted", "unavailable"]),
  provider: providers.optional(),
  available: z.array(providers),
  scopes: z.number().optional(),
  variables: z.number().optional(),
});
export type StorageState = z.infer<typeof state>;
export const storageStatus = defineRpc({
  name: "storage.status",
  input: z.object({}),
  output: state,
});
const setup = z.object({ provider: providers, passphrase: z.string().max(1024).optional() });
export const storageChange = defineRpc({
  name: "storage.change",
  input: z.discriminatedUnion("action", [
    setup.extend({ action: z.literal("prepare") }),
    z.object({ action: z.literal("confirm"), recovery: z.string().max(128) }),
    z.object({ action: z.literal("unlock"), secret: z.string().max(1024), recovery: z.boolean() }),
    setup.extend({ action: z.literal("rewrap") }),
  ]),
  output: z.object({
    recovery: z.string().optional(),
    error: z.enum(["busy", "changed", "failed"]).optional(),
  }),
});
export type StorageChange = z.infer<typeof storageChange.input>;
