import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { variableName, variableTarget, variableInput, proxyRoute } from "./environment";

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
export const mode = z.enum(["desktop", "service", "cli"]);
export const permission = z.enum(["read", "create", "update"]);
export const identifier = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/);
export const accountName = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const discoverAccounts = defineRpc({
  name: "environment.1password-accounts",
  input: z.object({}).strict(),
  output: z.object({ accounts: z.array(z.object({ id: identifier, domain: z.string() })) }),
});
export const connectionInfo = z.object({
  id: z.string().uuid(),
  name: vaultName,
  account: accountName,
  mode,
  permission,
  connected: z.boolean(),
});
export type ConnectionInfo = z.infer<typeof connectionInfo>;
export const option = z.object({
  id: identifier,
  name: z.string(),
  section: identifier.optional(),
});
export type Option = z.infer<typeof option>;
export const connections = defineRpc({
  name: "environment.connections",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("list") }).strict(),
    z
      .object({
        action: z.literal("connect"),
        ...connectionInfo.omit({ id: true, connected: true }).shape,
        id: connectionInfo.shape.id.optional(),
        token: z.string().min(1).max(16384).optional(),
      })
      .strict(),
    z.object({ action: z.literal("disconnect"), id: connectionInfo.shape.id }).strict(),
    z
      .object({
        action: z.literal("browse"),
        id: connectionInfo.shape.id,
        vault: identifier.optional(),
        item: identifier.optional(),
      })
      .strict(),
  ]),
  output: z.object({
    connections: z.array(connectionInfo),
    options: z.array(option),
    writes: z.boolean(),
    encrypted: z.boolean(),
  }),
});
const common = z.object({
  target: variableTarget,
  name: variableName,
  connection: connectionInfo.shape.id.optional(),
});
export const vaultChange = defineRpc({
  name: "environment.vault",
  input: z.discriminatedUnion("action", [
    common.extend({ action: z.literal("inspect") }).strict(),
    common
      .extend({ action: z.literal("reviewUpdate"), proposalId: z.string().uuid().optional() })
      .strict(),
    common
      .extend({
        action: z.literal("update"),
        revision: z.string(),
        value: variableInput.shape.value.optional(),
        proposalId: z.string().uuid().optional(),
      })
      .strict(),
    common.extend({ action: z.literal("repair"), revision: z.string(), reference }).strict(),
    common
      .extend({ action: z.literal("preview"), manual: z.boolean().optional(), reference })
      .strict(),
    common
      .extend({
        action: z.literal("link"),
        manual: z.boolean().optional(),
        description: z.string().max(500),
        reference,
        askFirst: z.boolean().optional(),
        proxyUrl: proxyRoute.optional(),
      })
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
        alias: variableName.optional(),
        previous: z.boolean(),
        askFirst: z.boolean(),
      })
      .strict(),
  ]),
  output: z.object({
    status: z.enum(["saved", "review", "failed", "uncertain", "missing", "conflict"]),
    revision: z.string().optional(),
    label: z.string().optional(),
    reference: reference.optional(),
    connection: z.string().optional(),
    affected: z.array(z.string()).optional(),
    writable: z.boolean().optional(),
    destination: z.object({ id: z.string(), name: z.string() }).optional(),
  }),
});

export const describeLink = defineRpc({
  name: "environment.describe-link",
  input: z.object({ connection: connectionInfo.shape.id, reference }).strict(),
  output: z.object({ label: z.string() }),
});
export const linkedSecrets = defineRpc({
  name: "environment.links",
  input: z.object({}),
  output: z.object({
    links: z.array(
      z.object({
        scope: z.string(),
        name: variableName,
        access: z.string(),
        connection: z.string().optional(),
        reference: z.string().optional(),
      }),
    ),
  }),
});
