import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const variableName = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/)
  .max(128);
// Exact public HTTPS endpoint, with no userinfo, port, query, fragment or wildcard.
export const proxyRoute = z
  .string()
  .max(2048)
  .refine((text) => {
    try {
      const url = new URL(text);
      return (
        url.href === text &&
        url.protocol === "https:" &&
        !url.port &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(url.hostname) &&
        /^\/[A-Za-z0-9_./~-]*$/.test(url.pathname)
      );
    } catch {
      return false;
    }
  }, "Use an exact HTTPS URL without query parameters.");
export const requestMethod = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export const allowedRequest = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,63}$/)
      .refine((id) => id !== "default"),
    method: requestMethod,
    url: proxyRoute,
  })
  .strict();
export type AllowedRequest = z.infer<typeof allowedRequest>;
export const requestList = z
  .array(allowedRequest)
  .max(32)
  .refine((items) => new Set(items.map((i) => i.id)).size === items.length);
export function suggestApproval(name: string) {
  return /TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY|DATABASE_URL/i.test(name);
}
const localMetadata = z.object({
  name: variableName,
  description: z.string().max(500),
  askFirst: z.boolean().optional(),
  proxyUrl: proxyRoute.optional(),
  proxyMethod: requestMethod.optional(),
  requests: requestList.optional(),
});
export const variableMetadata = localMetadata.extend({ linked: z.literal(true).optional() });
export const variableInput = localMetadata.extend({
  value: z
    .string()
    .min(1)
    .max(16384)
    .refine((value) => !value.includes("\0"), "Values cannot contain a null character"),
});
const workspaceInput = z.object({ workspaceId: z.string().min(1) });
const editScope = workspaceInput.extend({
  scope: z.enum(["project", "workspace"]).default("project"),
});
const approval = z.object({
  id: z.string().uuid(),
  command: z.string(),
  cwd: z.string(),
  names: z.array(variableName),
  eligible: z.array(variableName),
  remembered: z.array(variableName).optional(),
  state: z.enum(["pending", "once", "timed"]),
  expiresAt: z.number(),
});
export type Approval = z.infer<typeof approval>;
export const commandApprovals = defineRpc({
  name: "environment.approvals",
  input: workspaceInput,
  output: z.object({ entries: z.array(approval) }),
});
export const decideApproval = defineRpc({
  name: "environment.decide",
  input: workspaceInput.extend({
    id: z.string().uuid(),
    decision: z.enum(["once", "timed", "deny", "always"]),
    names: z.array(variableName).min(1).max(256).optional(),
  }),
  output: z.object({}),
});
export const revokeDefaultAccess = defineRpc({
  name: "environment.revoke-default-access",
  input: workspaceInput.extend({ name: variableName }),
  output: z.object({}),
});
export const setAccess = defineRpc({
  name: "environment.access",
  input: editScope.extend({
    changes: z
      .array(z.object({ name: variableName, askFirst: z.boolean(), previous: z.boolean() }))
      .min(1)
      .max(256),
  }),
  output: z.object({}),
});
export const proposedRequests = defineRpc({
  name: "environment.proposed-requests",
  input: editScope.extend({ name: variableName }),
  output: z.object({ requests: requestList }),
});
export const proxyStatus = defineRpc({
  name: "environment.proxy-status",
  input: z.object({}).strict(),
  output: z.discriminatedUnion("ready", [
    z.object({ ready: z.literal(true) }),
    z.object({ ready: z.literal(false), detail: z.string() }),
  ]),
});
export const scopeId = z.string().regex(/^[a-f0-9]{64}$/);
export const listVariables = defineRpc({
  name: "environment.list",
  input: workspaceInput,
  output: z.object({
    scopeId,
    variables: z.array(variableMetadata),
    workspaceVariables: z.array(variableMetadata),
    allowedDefaults: z.array(variableName),
    hostVariables: z.array(variableMetadata).default([]),
    disabledHost: z.array(variableName).default([]),
  }),
});
export const saveVariable = defineRpc({
  name: "environment.save",
  input: editScope.extend({ variable: variableInput }),
  output: z.object({}),
});
export const bulkPasteLimit = 64 * 1024;
export const addVariables = defineRpc({
  name: "environment.add-variables",
  input: workspaceInput.extend({
    scope: z.enum(["project", "workspace"]),
    text: z.string().max(bulkPasteLimit),
    overwriteNames: z.array(variableName).max(256).default([]),
  }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("saved"),
      added: z.number().int().nonnegative(),
      updated: z.number().int().nonnegative(),
    }),
    z.object({ status: z.literal("rejected"), message: z.string() }),
  ]),
});
export const removeVariable = defineRpc({
  name: "environment.remove",
  input: editScope.extend({ name: variableName }),
  output: z.object({}),
});

export const promotionSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("workspace"), workspaceId: z.string().min(1) }),
  z.object({ kind: z.literal("project"), scopeId }),
]);
export const variableTarget = z.union([promotionSource, z.object({ kind: z.literal("host") })]);
export const hostChange = defineRpc({
  name: "environment.host-change",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), variable: variableInput }),
    z.object({ action: z.literal("remove"), name: variableName }),
    z.object({ action: z.literal("access"), name: variableName, askFirst: z.boolean() }),
    workspaceInput.extend({
      action: z.literal("enable"),
      name: variableName,
      enabled: z.boolean(),
    }),
  ]),
  output: z.object({}),
});
export const promoteVariable = defineRpc({
  name: "environment.promote",
  input: z.object({
    source: promotionSource,
    name: variableName,
    confirm: z.string().min(1).optional(),
    overwrite: z.boolean().optional(),
  }),
  output: z.object({
    revision: z.string(),
    exists: z.boolean(),
    sourceLabel: z.string().optional(),
    current: variableMetadata.nullable(),
    incoming: variableMetadata,
    protected: z.boolean(),
    projects: z.array(z.string()),
    conflicts: z.array(z.string()),
    unavailable: z.number(),
  }),
});
export const deleteVariable = defineRpc({
  name: "environment.delete",
  input: z.object({ target: variableTarget, name: variableName }).strict(),
  output: z.object({}),
});
const editAccess = z.object({ previous: z.boolean(), askFirst: z.boolean(), only: z.boolean() });
export type EditAccess = z.infer<typeof editAccess>;
export const updateVariable = defineRpc({
  name: "environment.update",
  input: z.object({
    target: variableTarget,
    variable: variableInput.pick({ name: true, value: true, description: true }),
    access: editAccess.optional(),
  }),
  output: z.object({}),
});
export const watchProposals = defineRpc({
  name: "environment.watch-proposals",
  input: z.object({
    target: variableTarget,
    name: variableName,
    revision: z.number().int().optional(),
  }),
  output: z.object({ requests: requestList, revision: z.number().int() }),
});
export const configureProxy = defineRpc({
  name: "environment.configure-proxy",
  input: z.object({
    target: variableTarget,
    method: requestMethod.default("GET"),
    previousMethod: requestMethod.default("GET"),
    name: variableName,
    expected: proxyRoute.nullable(),
    previousRequests: requestList.default([]),
    requests: requestList.default([]),
    url: proxyRoute.nullable(),
  }),
  output: z.object({}),
});
export type VariableTarget = z.infer<typeof variableTarget>;
export const readVariableValue = defineRpc({
  name: "environment.value",
  input: z.object({ target: variableTarget, name: variableName }),
  output: z.object({ value: z.string() }).strict(),
});

const copyDestination = z.discriminatedUnion("kind", [
  workspaceInput.extend({ kind: z.literal("workspace") }),
  z.object({ kind: z.literal("project"), projectId: z.string().min(1) }),
]);
const destinationOption = z.object({
  target: copyDestination,
  label: z.string(),
  projectName: z.string().optional(),
  directory: z.string(),
});
export const variableDestinations = defineRpc({
  name: "environment.destinations",
  input: z.object({}),
  output: z.object({ destinations: z.array(destinationOption) }),
});
export const copyVariable = defineRpc({
  name: "environment.copy",
  input: z.object({
    source: variableTarget,
    destination: copyDestination,
    name: variableName,
    overwrite: z.boolean().default(false),
  }),
  output: z
    .object({
      status: z.enum(["copied", "overwritten", "exists", "same-scope", "missing", "full"]),
    })
    .strict(),
});
export type CopyStatus = z.infer<typeof copyVariable.output>["status"];

export const catalogueProject = z
  .object({
    scopeId,
    name: z.string(),
    directory: z.string().nullable(),
    workspaces: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          directory: z.string(),
          variables: z.array(variableMetadata.strict()),
        })
        .strict(),
    ),
    variables: z.array(variableMetadata.strict()),
  })
  .strict();
export type CatalogueProject = z.infer<typeof catalogueProject>;
export const variableCatalogue = defineRpc({
  name: "environment.catalogue",
  input: z.object({}).strict(),
  output: z
    .object({
      projects: z.array(catalogueProject),
      hostVariables: z.array(variableMetadata.strict()).default([]),
      unavailableDirectories: z.number().int().nonnegative(),
    })
    .strict(),
});

export function catalogueMatcher(query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return (...fields: string[]) => {
    const text = fields.join("\n").toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  };
}

export function filterVariableCatalogue(
  projects: CatalogueProject[],
  query: string,
  host = "",
): CatalogueProject[] {
  if (!query.trim()) return projects;
  const matches = catalogueMatcher(query);
  return projects.flatMap((project) => {
    const variables = project.variables.filter((v) =>
      matches(host, project.name, v.name, v.description),
    );
    const workspaces = project.workspaces.flatMap((workspace) => {
      const localVariables = workspace.variables.filter((v) =>
        matches(host, project.name, workspace.name, v.name, v.description),
      );
      return localVariables.length ? [{ ...workspace, variables: localVariables }] : [];
    });
    return variables.length || workspaces.length ? [{ ...project, variables, workspaces }] : [];
  });
}
