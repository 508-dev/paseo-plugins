import {
  generateProposal,
  pendingVariables,
  revealProposal,
  decideVariables,
} from "./shared/proposals";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { discoverDesktopAccounts } from "./server/connections";
import {
  discoverAccounts,
  connections,
  describeLink,
  linkedSecrets,
  vaultChange,
} from "./shared/vault";
import { notificationCheck } from "./shared/notifications";
import { requestNotices, type NotificationSender } from "./server/notifications";
import { storageChange, storageStatus } from "./shared/security";
import { requestSettings, requestDeadline } from "./shared/expiry";
import { homedir } from "node:os";
import path from "node:path";
import {
  hostChange,
  promoteVariable,
  variableMetadata,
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
  deleteVariable,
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
import {
  buildVariableCatalogue,
  readWorkspaceDirectory,
  PreviewDirectories,
} from "./server/catalogue";
import { placedScope, refreshPlacement } from "./server/placement";
import { hostScope, projectScope, workspaceScope } from "./server/store";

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
    if (target.kind === "host") return hostScope;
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
  const notices = requestNotices(
    (server as PluginServerContext & { notifications?: NotificationSender }).notifications,
    service,
  );
  server.handle(notificationCheck, ({ test }) => notices.check(test));
  const broker = new EnvironmentBroker(
    dataDir ?? path.join(home, "plugin-data", "project-environment"),
    (scope) =>
      refreshPlacement(scope, async (id) => agentWorkspaces?.ref(id).refresh() ?? null, home),
    () => requestDeadline(minutes),
    notices,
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
  let active = 0;
  async function start() {
    await ready;
    if (broker.documents.locked || !broker.running)
      throw new Error("Open Project Environment → Storage & security to unlock or repair storage.");
  }
  const handle: PluginServerContext["handle"] = (contract, handler) =>
    server.handle(contract, async (input, ctx) => {
      if (broker.paused) throw new Error("Storage maintenance in progress");
      active++;
      try {
        return await handler(input, ctx);
      } finally {
        active--;
      }
    });
  let managing = false;
  server.handle(storageStatus, async () => {
    try {
      await ready;
      return await broker.documents.status();
    } catch {
      return { status: "unavailable" as const, available: [] };
    }
  });
  server.handle(storageChange, async (input) => {
    if (managing) return { error: "busy" as const };
    managing = true;
    try {
      await ready;
      const docs = broker.documents;
      if (input.action === "prepare")
        return { recovery: await docs.prepare(input.provider, input.passphrase) };
      if (input.action === "unlock") {
        if (docs.locked) await docs.unlock(input.secret, input.recovery);
        await broker.start();
      } else if (input.action === "rewrap") {
        await docs.rewrap(input.provider, input.passphrase);
      } else {
        broker.paused = true;
        const until = Date.now() + 3000;
        for (; Date.now() < until;) {
          if (!active && !broker.busy) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (active || broker.busy) return { error: "busy" as const };
        if (!(await docs.confirm(input.recovery))) return { error: "changed" as const };
      }
      return {};
    } catch {
      return { error: "failed" as const };
    } finally {
      broker.paused = false;
      managing = false;
    }
  });
  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    agentWorkspaces ??= paseo.workspaces;
    await ready.catch(() => {});
    if (broker.paused || broker.documents.locked || !broker.running) return request;
    active++;
    let url: string;
    try {
      const scope = await projectScope(request.config.cwd);
      url = await broker.endpoint(scope);
    } finally {
      active--;
    }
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
    await ready.catch(() => {});
  });
  const directoriesForPreview = new PreviewDirectories();
  async function catalogue(
    paseo: PluginHandlerContext["paseo"],
    preview = false,
    reuseDirectories = false,
  ) {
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
      preview,
      directoriesForPreview,
      reuseDirectories,
    });
  }
  handle(variableCatalogue, async (_input, { paseo }) => ({
    ...(await catalogue(paseo)),
    hostVariables: (await broker.store.read(hostScope)).map((v) => variableMetadata.parse(v)),
  }));
  handle(hostChange, async (input, { paseo }) => {
    await start();
    switch (input.action) {
      case "add":
        if (input.variable.proxyUrl) await verifyProxy();
        await broker.store.addHost(input.variable);
        break;
      case "remove":
        await broker.store.remove(hostScope, input.name);
        break;
      case "access":
        await broker.store.setAccess(hostScope, [
          { name: input.name, previous: !input.askFirst, askFirst: input.askFirst },
        ]);
        break;
      case "enable":
        await broker.store.setHostEnabled(
          await resolveProject(paseo, input.workspaceId),
          input.name,
          input.enabled,
        );
        break;
    }
    return {};
  });
  handle(promoteVariable, async ({ source, name, confirm, overwrite }, { paseo }) => {
    await start();
    const from = await resolveSource(paseo, source);
    return broker.store.promote(
      from,
      name,
      async () => {
        const { projects, unavailableDirectories } = await catalogue(paseo, true, !confirm);
        let sourceLabel: string | undefined;
        const affected: string[] = [];
        const conflicts: string[] = [];
        for (const project of projects) {
          if (source.kind === "project" && source.scopeId === project.scopeId)
            sourceLabel = project.name;
          const shadow =
            project.variables.some((v) => v.name === name) &&
            !(source.kind === "project" && source.scopeId === project.scopeId);
          (shadow ? conflicts : affected).push(project.name);
          for (const workspace of project.workspaces) {
            if (source.kind === "workspace" && source.workspaceId === workspace.id)
              sourceLabel = project.name + " · " + workspace.name;
            if (
              workspace.variables.some((v) => v.name === name) &&
              !(source.kind === "workspace" && source.workspaceId === workspace.id)
            )
              conflicts.push(project.name + " · " + workspace.name);
          }
        }
        return { sourceLabel, projects: affected, conflicts, unavailable: unavailableDirectories };
      },
      confirm,
      overwrite,
    );
  });
  handle(discoverAccounts, async () => {
    await start();
    try {
      return { accounts: await discoverDesktopAccounts() };
    } catch {
      throw new Error("Account discovery unavailable");
    }
  });
  handle(connections, async (input) => {
    await start();
    try {
      return await broker.store.connectionCommand(input);
    } catch {
      throw new Error("1Password connection failed. Check account and permissions.");
    }
  });
  handle(describeLink, async ({ connection, reference }) => {
    await start();
    try {
      const current = await broker.store.connections.field(connection, reference);
      const vault = (await current.api.vaults()).find((v) => v.id === current.item.vaultId);
      if (!vault || current.path !== reference) throw new Error();
      return {
        label: [vault.name, current.item.title, current.field.title || current.field.id].join(
          " / ",
        ),
      };
    } catch {
      throw new Error("Check permissions or repair this link.");
    }
  });
  handle(linkedSecrets, async () => {
    await start();
    return { links: await broker.store.bindings() };
  });
  handle(vaultChange, async (input, { paseo }) => {
    await start();
    try {
      if ((input.action === "reviewUpdate" || input.action === "update") && input.proposalId) {
        if (input.target.kind !== "workspace") return { status: "failed" as const };
        return await broker.variableProposals.rotate(
          await resolveProject(paseo, input.target.workspaceId),
          input,
        );
      }
      if (input.action === "link" && input.proxyUrl) await verifyProxy();
      return await broker.store.changeVault(await resolveSource(paseo, input.target), input);
    } catch {
      return { status: "failed" as const };
    }
  });
  handle(deleteVariable, async ({ target, name }, { paseo }) => {
    await start();
    await broker.store.remove(await resolveSource(paseo, target), name);
    return {};
  });
  handle(updateVariable, async ({ target, variable, access }, { paseo }) => {
    await start();
    await broker.store.updateExisting(await resolveSource(paseo, target), variable, access);
    return {};
  });
  handle(readVariableValue, async ({ target, name }, { paseo }) => {
    await start();
    return { value: await broker.store.readValue(await resolveSource(paseo, target), name) };
  });
  handle(variableDestinations, async (_input, { paseo }) => {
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
  handle(copyVariable, async ({ source, destination, name, overwrite }, { paseo }) => {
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
  handle(pendingVariables, async ({ workspaceId }, { paseo }) => {
    await start();
    if (broker.variableProposals.empty) return { entries: [] };
    return broker.variableProposals.queue(await resolveProject(paseo, workspaceId));
  });
  handle(generateProposal, async ({ workspaceId, id }, { paseo }) => {
    await start();
    await broker.variableProposals.generate(await resolveProject(paseo, workspaceId), id);
    return {};
  });
  handle(revealProposal, async ({ workspaceId, id, name }, { paseo }) => {
    await start();
    return broker.variableProposals.reveal(await resolveProject(paseo, workspaceId), id, name);
  });
  handle(decideVariables, async (input, { paseo }) => {
    await start();
    await broker.variableProposals.decide(
      await resolveProject(paseo, input.workspaceId, input.scope),
      input,
    );
    return {};
  });
  handle(commandApprovals, async ({ workspaceId }, { paseo }) => {
    await start();
    if (broker.approvals.empty) return { entries: [] };
    const scope = await workspaceScope(await resolveProject(paseo, workspaceId));
    return { entries: broker.approvals.list(scope.id) };
  });
  handle(decideApproval, async ({ workspaceId, id, decision, names }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    if (decision === "always")
      await broker.approvals.always(broker.store, project, id, names ?? []);
    else broker.approvals.decide((await workspaceScope(project)).id, id, decision);
    return {};
  });
  handle(revokeDefaultAccess, async ({ workspaceId, name }, { paseo }) => {
    await start();
    await broker.store.revokeDefault(await resolveProject(paseo, workspaceId), name);
    return {};
  });
  handle(setAccess, async ({ workspaceId, scope, changes }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId, scope);
    await broker.store.setAccess(
      scope === "workspace" ? await workspaceScope(project) : project,
      changes,
    );
    return {};
  });
  handle(listVariables, async ({ workspaceId }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId);
    const {
      host,
      disabledHost,
      defaults: variables,
      overrides: workspaceVariables,
      allowedDefaults,
    } = await broker.store.accessSnapshot(project);
    return {
      scopeId: project.id,
      hostVariables: host.map((v) => variableMetadata.parse(v)),
      disabledHost,
      allowedDefaults: Object.keys(allowedDefaults),
      variables: variables.map(
        ({ name, description, proxyUrl, proxyMethod, requests, askFirst, linked }) => ({
          linked,
          askFirst,
          name,
          description,
          proxyUrl,
          proxyMethod,
          requests,
        }),
      ),
      workspaceVariables: workspaceVariables.map(
        ({ name, description, proxyUrl, proxyMethod, requests, askFirst, linked }) => ({
          linked,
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
  handle(proxyStatus, async () => {
    try {
      await verifyProxy();
      return { ready: true } as const;
    } catch (error) {
      if (!(error instanceof ProxySetupError)) throw error;
      return { ready: false, detail: error.message } as const;
    }
  });
  handle(proposedRequests, async ({ workspaceId, scope, name }, { paseo }) => {
    const project = await resolveProject(paseo, workspaceId);
    return {
      requests: broker.proposals(
        scope === "workspace" ? (await workspaceScope(project)).id : project.id,
        scope,
        name,
      ),
    };
  });
  handle(watchProposals, async ({ target, name, revision }, { paseo }) => {
    const source = await resolveSource(paseo, target);
    return broker.watchProposals(source.id, target.kind, name, revision);
  });
  handle(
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
  handle(saveVariable, async ({ workspaceId, scope, variable }, { paseo }) => {
    await start();
    const project = await resolveProject(paseo, workspaceId, scope);
    if (variable.proxyUrl) await verifyProxy();
    await broker.store.save(
      scope === "workspace" ? await workspaceScope(project) : project,
      variable,
    );
    return {};
  });
  handle(addVariables, async ({ workspaceId, scope, text, overwriteNames }, { paseo }) => {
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
  handle(removeVariable, async ({ workspaceId, scope, name }, { paseo }) => {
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
