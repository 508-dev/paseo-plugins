import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { variableInput, variableName } from "./environment";

const scope = z.enum(["workspace", "project"]);
const target = z.enum(["new", "overwrite", "override", "protected"]);
const row = z.object({
  name: variableName,
  description: variableInput.shape.description,
  workspace: target,
  project: target,
});
export const proposal = z.object({
  vaultUpdate: z.enum(["workspace", "project", "host"]).optional(),
  id: z.string().uuid(),
  expiresAt: z.number(),
  cwd: z.string(),
  rows: z.array(row),
  command: z.string().optional(),
});
export type Proposal = z.infer<typeof proposal>;
const workspace = z.object({ workspaceId: z.string().min(1) });
const reference = workspace.extend({ id: proposal.shape.id });
const expiredProposal = z.object({
  id: proposal.shape.id,
  expiresAt: proposal.shape.expiresAt,
  names: z.array(variableName),
});
export type ExpiredProposal = z.infer<typeof expiredProposal>;
export const pendingVariables = defineRpc({
  name: "environment.pending-variables",
  input: workspace,
  output: z.object({ entries: z.array(proposal), expired: z.array(expiredProposal).optional() }),
});
export const generateProposal = defineRpc({
  name: "environment.generate-proposal",
  input: reference,
  output: z.object({}),
});
export const revealProposal = defineRpc({
  name: "environment.reveal-proposal",
  input: reference.extend({ name: variableName }),
  output: z.object({ value: variableInput.shape.value }),
});
export const decision = reference.extend({
  scope,
  selected: z
    .array(
      z
        .object({
          name: variableName,
          description: variableInput.shape.description,
          value: variableInput.shape.value.optional(),
          askFirst: z.boolean(),
          overwrite: z.boolean(),
        })
        .strict(),
    )
    .max(16),
});
export type Decision = z.infer<typeof decision>;
export const decideVariables = defineRpc({
  name: "environment.decide-variables",
  input: decision,
  output: z.object({}),
});
