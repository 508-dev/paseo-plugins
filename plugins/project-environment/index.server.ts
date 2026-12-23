import {
  generateProposal,
  pendingVariables,
  revealProposal,
  decideVariables,
} from "./shared/proposals";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import path from "node:path";
import {
  configureProxy,
  setAccess,
  revokeDefaultAccess,
  commandApprovals,
  decideApproval,
  proposedRequests,
  watchProposals,
  proxyStatus,
  listVariables,
  saveVariable,
  updateVariable,
  addVariables,
  removeVariable,
  readVariableValue,
  variableCatalogue,
  variableDestinations,
  copyVariable,
  type VariableTarget,
} from "./shared/environment";
import { ProxySetupError, verifyProxy } from "./server/ironproxy";
import { parseBulkVariables } from "./shared/bulk-paste";
import { EnvironmentBroker, toolInstructions } from "./server/broker";
import { buildVariableCatalogue, readWorkspaceDirectory } from "./server/catalogue";
import { projectScope, workspaceScope } from "./server/store";

async function resolveProject(paseo: PluginHandlerContext["paseo"], workspaceId: string) {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace) throw new Error("Workspace is unavailable");
  return projectScope(workspace.workspaceDirectory);
}

async function resolveSource(paseo: PluginHandlerContext["paseo"], target: VariableTarget) {
  return target.kind === "project"
    ? { id: target.scopeId }
    : workspaceScope(await resolveProject(paseo, target.workspaceId));
}

export default function contribute(server: PluginServerContext) {
  const home = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo");
  const broker = new EnvironmentBroker(path.join(home, "plugin-data", "project-environment"));
  const ready = broker.start();
  void ready.catch(() =>
    console.error(
      "Project environment broker failed to start; open its panel to inspect availability.",
    ),
  );
  function start() {
    return ready;
  }
  server.before("agent.create", async ({ request }) => {
    await start();
    const scope = await projectScope(request.config.cwd);
    const url = await broker.endpoint(scope);
    const systemPrompt = [request.config.systemPrompt, toolInstructions]
      .filter(Boolean)
      .join("\n\n");
    return {
      ...request,
      config: {
        ...request.config,
        systemPrompt,
        mcpServers: { ...request.config.mcpServers, project_environment: { type: "http", url } },
      },
    };
  });
  // Resume existing MCP connections at the same port after plugin/daemon reload.
  server.before("agent.session_open", async () => {
    await start();
  });
  server.handle(variableCatalogue, async (_input, { paseo }) => {
    await start();
    const [projects, workspaces] = await Promise.all([
      paseo.projects.list(),
      readWorkspaceDirectory(paseo),
    ]);
    return buildVariableCatalogue({
      store: broker.store,
      projects: projects.projects,
      workspaces,
      bindings: broker.scopes(),
    });
  });
  server.handle(updateVariable, async ({ target, variable }, { paseo }) => {
    await start();
    await broker.store.updateExisting(await resolveSource(paseo, target), variable);
    return {};
  });
  server.handle(readVariableValue, async ({ target, name }, { paseo }) => {
    await start();
    return { value: await broker.store.readValue(await resolveSource(paseo, target), name) };
  });
  server.handle(variableDestinations, async (_input, { paseo }) => {
    const [projects, workspaces] = await Promise.all([
      paseo.projects.list(),
      readWorkspaceDirectory(paseo),
    ]);
    return {
      destinations: [
        ...projects.projects.map((project) => ({
          target: { kind: "project" as const, projectId: project.projectId },
          label: project.projectDisplayName,
          directory: project.projectRootPath,
        })),
        ...workspaces.map((workspace) => ({
          target: { kind: "workspace" as const, workspaceId: workspace.id },
          label: workspace.name,
          projectName: workspace.projectDisplayName,
          directory: workspace.workspaceDirectory,
        })),
      ].toSorted(
        (a, b) => a.label.localeCompare(b.label) || a.directory.localeCompare(b.directory),
      ),
    };
  });
  server.handle(copyVariable, async ({ source, destination, name, overwrite }, { paseo }) => {
    await start();
    const from = await resolveSource(paseo, source);
    if (destination.kind === "workspace") {
      const workspace = await workspaceScope(await resolveProject(paseo, destination.workspaceId));
      return { status: await broker.store.copy(from, workspace, name, overwrite) };
    }
    const { projects } = await paseo.projects.list();
    const project = projects.find(({ projectId }) => projectId === destination.projectId);
    if (!project) throw new Error("Destination project is unavailable");
    return {
      status: await broker.store.copy(
        from,
        await projectScope(project.projectRootPath),
        name,
        overwrite,
      ),
    };
  });
  server.handle(pendingVariables, async ({ workspaceId }, { paseo }) => {
    await start();
    if (broker.variableProposals.empty) return { entries: [] };
    return {
      entries: await broker.variableProposals.list(await resolveProject(paseo, workspaceId)),
    };
  });
  server.handle(generateProposal, async ({ workspaceId, id }, { paseo }) => {
    await start();
    await broker.variableProposals.generate(await resolveProject(paseo, workspaceId), id);
    return {};
  });
  server.handle(revealProposal, async ({ workspaceId, id, name }, { paseo }) => {
    await start();
    return broker.variableProposals.reveal(await resolveProject(paseo, workspaceId), id, name);
  });
  server.handle(decideVariables, async (input, { paseo }) => {
    await start();
    await broker.variableProposals.decide(await resolveProject(paseo, input.workspaceId), input);
    return {};
  });
  server.handle(commandApprovals, async ({ workspaceId }, { paseo }) => {
    await start();
    if (broker.approvals.empty) return { entries: [] };
    const scope = await workspaceScope(await resolveProject(paseo, workspaceId));
    return { entries: broker.approvals.list(scope.id) };
  });
  server.handle(decideApproval, async ({ workspaceId, id, decision, names }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    if (decision === "always")
      await broker.approvals.always(broker.store, project, id, names ?? []);
    else broker.approvals.decide((await workspaceScope(project)).id, id, decision);
    return {};
  });
  server.handle(revokeDefaultAccess, async ({ workspaceId, name }, { paseo }) => {
    await start();
    await broker.store.revokeDefault(await resolveProject(paseo, workspaceId), name);
    return {};
  });
  server.handle(setAccess, async ({ workspaceId, scope, changes }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    await broker.store.setAccess(
      scope === "workspace" ? await workspaceScope(project) : project,
      changes,
    );
    return {};
  });
  server.handle(listVariables, async ({ workspaceId }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    const {
      defaults: variables,
      overrides: workspaceVariables,
      allowedDefaults,
    } = await broker.store.accessSnapshot(project);
    return {
      scopeId: project.id,
      allowedDefaults: Object.keys(allowedDefaults),
      variables: variables.map(
        ({ name, description, proxyUrl, proxyMethod, requests, askFirst }) => ({
          askFirst,
          name,
          description,
          proxyUrl,
          proxyMethod,
          requests,
        }),
      ),
      workspaceVariables: workspaceVariables.map(
        ({ name, description, proxyUrl, proxyMethod, requests, askFirst }) => ({
          askFirst,
          name,
          description,
          proxyUrl,
          proxyMethod,
          requests,
        }),
      ),
    };
  });
  server.handle(proxyStatus, async () => {
    try {
      await verifyProxy();
      return { ready: true } as const;
    } catch (error) {
      if (!(error instanceof ProxySetupError)) throw error;
      return { ready: false, detail: error.message } as const;
    }
  });
  server.handle(proposedRequests, async ({ workspaceId, scope, name }, { paseo }) => {
    const project = await resolveProject(paseo, workspaceId);
    return {
      requests: broker.proposals(
        scope === "workspace" ? (await workspaceScope(project)).id : project.id,
        scope,
        name,
      ),
    };
  });
  server.handle(watchProposals, async ({ target, name, revision }, { paseo }) => {
    const source = await resolveSource(paseo, target);
    return broker.watchProposals(source.id, target.kind, name, revision);
  });
  server.handle(
    configureProxy,
    async (
      { target, name, expected, url, previousRequests, requests, previousMethod, method },
      { paseo },
    ) => {
      await start();
      if (url) await verifyProxy();
      await broker.store.configureProxy(
        await resolveSource(paseo, target),
        name,
        expected,
        url,
        previousRequests,
        requests,
        previousMethod,
        method,
      );
      return {};
    },
  );
  server.handle(saveVariable, async ({ workspaceId, scope, variable }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    if (variable.proxyUrl) await verifyProxy();
    await broker.store.save(
      scope === "workspace" ? await workspaceScope(project) : project,
      variable,
    );
    return {};
  });
  server.handle(addVariables, async ({ workspaceId, scope, text, overwriteNames }, { paseo }) => {
    const parsed = parseBulkVariables(text);
    if ("message" in parsed) return { status: "rejected", message: parsed.message } as const;
    await start();
    const project = await resolveProject(paseo, workspaceId);
    return broker.store.saveMany(
      scope === "workspace" ? await workspaceScope(project) : project,
      parsed.variables,
      overwriteNames,
    );
  });
  server.handle(removeVariable, async ({ workspaceId, scope, name }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    await broker.store.remove(
      scope === "workspace" ? await workspaceScope(project) : project,
      name,
    );
    return {};
  });
  return async () => {
    await ready.catch(() => {});
    await broker.close();
  };
}
