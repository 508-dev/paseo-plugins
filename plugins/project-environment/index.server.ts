import {
  generateProposal,
  pendingVariables,
  revealProposal,
  decideVariables,
} from "./shared/proposals";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { requestSettings, requestDeadline } from "./shared/expiry";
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
import { placedScope, refreshPlacement } from "./server/placement";
import { projectScope, workspaceScope } from "./server/store";

export default function contribute(server: PluginServerContext) {
  // Older SDK typings predate the host-provided data directory and service client.
  const { dataDir, paseo: service } = server as PluginServerContext & {
    dataDir?: string;
    paseo?: PluginHandlerContext["paseo"];
  };
  const home = dataDir
    ? path.dirname(path.dirname(dataDir))
    : (process.env.PASEO_HOME ?? path.join(homedir(), ".paseo"));
  async function resolveProject(
    paseo: PluginHandlerContext["paseo"],
    workspaceId: string,
    scope?: "project" | "workspace",
  ) {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error("Workspace is unavailable");
    if (scope === "project" && workspace.projectId === null)
      throw new Error("Workspace has no project");
    return placedScope(workspace, home);
  }

  async function resolveSource(paseo: PluginHandlerContext["paseo"], target: VariableTarget) {
    return target.kind === "project"
      ? { id: target.scopeId }
      : workspaceScope(await resolveProject(paseo, target.workspaceId));
  }

  // v0.22 exposes its worker-wide API through lifecycle hooks. Never retain a
  // caller-scoped RPC client for later agent requests.
  let agentWorkspaces = service?.workspaces;
  const settings = server.registerSettings(requestSettings);
  let minutes = requestSettings.schema.parse({}).minutes;
  const applySettings = (state: Awaited<ReturnType<typeof settings.read>>) => {
    minutes = state.status === "ready" ? state.values.minutes : "10";
  };
  const unsubscribe = settings.subscribe(applySettings);
  const broker = new EnvironmentBroker(
    dataDir ?? path.join(home, "plugin-data", "project-environment"),
    (scope) =>
      refreshPlacement(scope, async (id) => agentWorkspaces?.ref(id).refresh() ?? null, home),
    () => requestDeadline(minutes),
  );
  const ready = settings
    .read()
    .then(applySettings)
    .then(() => broker.start());
  void ready.catch(() =>
    console.error(
      "Project environment broker failed to start; open its panel to inspect availability.",
    ),
  );
  function start() {
    return ready;
  }
  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    agentWorkspaces ??= paseo.workspaces;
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
  server.addHook("agent.open.before", async (_input, { paseo }) => {
    agentWorkspaces ??= paseo.workspaces;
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
      home,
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
          projectName: workspace.projectDisplayName ?? undefined,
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
    return broker.variableProposals.queue(await resolveProject(paseo, workspaceId));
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
    await broker.variableProposals.decide(
      await resolveProject(paseo, input.workspaceId, input.scope),
      input,
    );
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
    const project = await resolveProject(paseo, workspaceId, scope);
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
    const project = await resolveProject(paseo, workspaceId, scope);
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
    const project = await resolveProject(paseo, workspaceId, scope);
    return broker.store.saveMany(
      scope === "workspace" ? await workspaceScope(project) : project,
      parsed.variables,
      overwriteNames,
    );
  });
  server.handle(removeVariable, async ({ workspaceId, scope, name }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId, scope);
    await broker.store.remove(
      scope === "workspace" ? await workspaceScope(project) : project,
      name,
    );
    return {};
  });
  return async () => {
    unsubscribe();
    await ready.catch(() => {});
    await broker.close();
  };
}
