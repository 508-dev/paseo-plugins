import { requestSettings, requestDeadline } from "../shared/expiry";
import contribute from "../index.server";
import { transformApproval } from "../client/approval-timeline";
import { hostWorkspaces, repositoryKey } from "../client/host-matching";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import * as executor from "./execute";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { EnvironmentBroker } from "./broker";
import { hostScope, EnvironmentStore, projectScope, workspaceScope } from "./store";
import { parseBulkVariables } from "../shared/bulk-paste";
import { execute, redact } from "./execute";
import { placedScope, refreshPlacement } from "./placement";
import { buildVariableCatalogue, PreviewDirectories } from "./catalogue";
import {
  saveVariable,
  promoteVariable,
  deleteVariable,
  hostChange,
  listVariables,
  filterVariableCatalogue,
  variableCatalogue,
  readVariableValue,
  copyVariable,
} from "../shared/environment";
import { VariableValueController } from "../client/value-controller";
import { SavedVariableEditor } from "../client/saved-variable-editor";
import { EnvironmentEditor } from "../client/editor";

import { proxyStatusPresentation } from "../client/proxy-status-presentation";
import en from "../client/locales/en.json";
import es from "../client/locales/es.json";
import ja from "../client/locales/ja.json";
import ko from "../client/locales/ko.json";
import zhCN from "../client/locales/zh-CN.json";
import zhTW from "../client/locales/zh-TW.json";

const execFileAsync = promisify(execFile);
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.toReversed()) await close();
  cleanup.length = 0;
});
async function fixture() {
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), "paseo-environment-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const scope = await projectScope(directory);
  const store = new EnvironmentStore(path.join(directory, "data"));
  return { directory, scope, store };
}
function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
function node(script: string): string {
  return `${quote(process.execPath)} -e ${quote(script)}`;
}
function toolText(result: unknown): string {
  const response = z
    .object({
      content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
      isError: z.boolean().optional(),
    })
    .parse(result);
  expect(response.isError).not.toBe(true);
  return response.content.map((entry) => entry.text).join("");
}

test("persists variables privately, serializes edits, and scopes them by project", async () => {
  const { directory, scope, store } = await fixture();
  await Promise.all([
    store.save(scope, { name: "FIRST_KEY", description: "first", value: "first-private-value" }),
    store.save(scope, { name: "SECOND_KEY", description: "second", value: "second-private-value" }),
  ]);
  const reopened = new EnvironmentStore(path.join(directory, "data"));
  expect((await reopened.read(scope)).map((variable) => variable.name)).toEqual([
    "FIRST_KEY",
    "SECOND_KEY",
  ]);
  const document = path.join(directory, "data", `${scope.id}.json`);
  expect((await stat(document)).mode & 0o777).toBe(0o600);
  expect((await stat(path.dirname(document))).mode & 0o777).toBe(0o700);
  const other = await fixture();
  expect(await reopened.read(other.scope)).toEqual([]);
  await reopened.remove(scope, "FIRST_KEY");
  expect((await store.read(scope)).map((variable) => variable.name)).toEqual(["SECOND_KEY"]);
});

test("Git worktrees inherit project defaults and can override them independently", async () => {
  const { directory, store } = await fixture();
  await execFileAsync("git", ["init", "--initial-branch=main", directory]);
  await execFileAsync("git", [
    "-C",
    directory,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  ]);
  const worktree = path.join(directory, "worktree");
  await execFileAsync("git", ["-C", directory, "worktree", "add", "-b", "other", worktree]);
  const mainScope = await projectScope(directory);
  const worktreeScope = await projectScope(worktree);
  expect(mainScope.id).toBe(worktreeScope.id);
  expect(worktreeScope.cwd).toBe(worktree);
  await store.save(mainScope, { name: "API_KEY", description: "shared", value: "shared-value" });
  const result = await execute({
    store,
    scope: worktreeScope,
    input: { command: "pwd", variables: ["API_KEY"] },
  });
  expect(result.output.trim()).toBe(worktree);
  const nested = path.join(worktree, "nested");
  await mkdir(nested);
  const nestedScope = await projectScope(nested);
  const localScope = await workspaceScope(worktreeScope);
  expect(await workspaceScope(nestedScope)).toEqual(localScope);
  expect(await workspaceScope(mainScope)).not.toEqual(localScope);
  await store.save(localScope, {
    name: "LOCAL_KEY",
    description: "Only in the worktree",
    value: "worktree-only-test-value",
  });
  await store.save(localScope, {
    name: "API_KEY",
    description: "Worktree override",
    value: "worktree-key-test-value",
  });
  const main = await store.readEffective(mainScope);
  expect(main.variables.map(({ name, value }) => [name, value])).toEqual([
    ["API_KEY", "shared-value"],
  ]);
  const local = await store.readEffective(nestedScope);
  expect(local.variables.map(({ name, value }) => [name, value])).toEqual([
    ["API_KEY", "worktree-key-test-value"],
    ["LOCAL_KEY", "worktree-only-test-value"],
  ]);
  expect(local.secrets).toContain("shared-value");
  const catalogueOptions: Parameters<typeof buildVariableCatalogue>[0] = {
    store,
    projects: [
      { projectId: "git-project", projectDisplayName: "Git project", projectRootPath: directory },
    ],
    workspaces: [
      {
        id: "main",
        name: "Main",
        projectId: "git-project",
        projectDisplayName: "Git project",
        projectRootPath: directory,
        workspaceDirectory: directory,
      },
      {
        id: "worktree",
        name: "Worktree",
        projectId: "git-project",
        projectDisplayName: "Git project",
        projectRootPath: directory,
        workspaceDirectory: worktree,
      },
    ],
    bindings: [],
  };
  const resolveScope = vi.fn(projectScope);
  const directoriesForPreview = new PreviewDirectories();
  const scan = { ...catalogueOptions, directoriesForPreview, resolveScope };
  const catalogue = await buildVariableCatalogue(scan);
  expect(resolveScope).toHaveBeenCalledTimes(2);
  const review = await buildVariableCatalogue({ ...scan, preview: true, reuseDirectories: true });
  expect(review).toEqual(catalogue);
  expect(resolveScope).toHaveBeenCalledTimes(2);
  await buildVariableCatalogue({ ...scan, preview: true });
  expect(resolveScope).toHaveBeenCalledTimes(4);
  expect(catalogue.projects).toHaveLength(1);
  expect(catalogue.projects[0].variables).toHaveLength(1);
  expect(catalogue.projects[0].workspaces.map((workspace) => workspace.id)).toEqual([
    "main",
    "worktree",
  ]);
  const [matched] = filterVariableCatalogue(catalogue.projects, "worktree override");
  expect(matched.variables).toEqual([]);
  expect(matched.workspaces.map(({ id, variables }) => ({ id, variables }))).toEqual([
    { id: "worktree", variables: [{ name: "API_KEY", description: "Worktree override" }] },
  ]);
  const [defaultMatch] = filterVariableCatalogue(catalogue.projects, "API_KEY");
  expect(defaultMatch.variables).toHaveLength(1);
  expect(defaultMatch.workspaces.map(({ id }) => id)).toEqual(["worktree"]);
  expect(filterVariableCatalogue(catalogue.projects, " ")[0].workspaces).toHaveLength(2);
  expect(variableCatalogue.output.safeParse(catalogue).success).toBe(true);
  expect(JSON.stringify(catalogue)).not.toContain("worktree-key-test-value");
  await store.remove(mainScope, "API_KEY");
  const warm = await buildVariableCatalogue({ ...scan, preview: true, reuseDirectories: true });
  expect(warm.projects[0].variables).toEqual([]);
  expect(resolveScope).toHaveBeenCalledTimes(4);
  directoriesForPreview.expires = 0;
  const workspaceOnly = await buildVariableCatalogue({
    ...scan,
    preview: true,
    reuseDirectories: true,
  });
  expect(resolveScope).toHaveBeenCalledTimes(6);
  expect(workspaceOnly.projects).toHaveLength(1);
  expect(workspaceOnly.projects[0].variables).toEqual([]);
  expect(filterVariableCatalogue(workspaceOnly.projects, "LOCAL_KEY")).toHaveLength(1);
});

test("copies across scopes and replaces an existing value only with explicit permission", async () => {
  const { scope: source, store } = await fixture();
  const { scope: destination } = await fixture();
  const local = await workspaceScope(destination);
  const variable = { name: "API_KEY", description: "Sandbox API", value: "fixture-value" };
  await store.save(source, variable);
  await store.save(destination, { ...variable, value: "fixture-default" });
  const first = store.copy(source, local, variable.name);
  const repeated = store.copy(source, local, variable.name);
  const [copied, exists] = await Promise.all([first, repeated]);
  expect([copied, exists]).toEqual(["copied", "exists"]);
  expect(await store.read(local)).toEqual([variable]);
  expect(await store.read(source)).toEqual([variable]);
  expect(await store.copy(local, destination, variable.name)).toBe("exists");
  expect(await store.readValue(destination, variable.name)).toBe("fixture-default");
  expect(await store.copy(local, local, variable.name)).toBe("same-scope");
  expect(await store.copy(local, local, variable.name, true)).toBe("same-scope");
  expect(await store.copy(source, destination, "MISSING_KEY")).toBe("missing");
  expect(await store.copy(local, destination, variable.name, true)).toBe("overwritten");
  expect(await store.read(destination)).toEqual([variable]);
  expect(await store.read(local)).toEqual([variable]);
  expect(copyVariable.output.safeParse({ status: copied, value: variable.value }).success).toBe(
    false,
  );
});

test("injects only requested variables, redacts both streams across chunks, and preserves exit codes", async () => {
  const { store, scope } = await fixture();
  await store.save(scope, { name: "API_KEY", description: "api", value: "private-credential-123" });
  await store.save(scope, { name: "OTHER_KEY", description: "other", value: "not-requested" });
  const command = node(
    `const key = process.env.API_KEY; process.stdout.write(key.slice(0,8)); process.stderr.write(key); setTimeout(() => { process.stdout.write(key.slice(8)); console.log(process.env.OTHER_KEY === undefined); process.exitCode = 7; }, 20);`,
  );
  const result = await execute({ store, scope, input: { command, variables: ["API_KEY"] } });
  expect(result.exitCode).toBe(7);
  expect(result.output).toContain("true");
  expect(result.output).toContain("[REDACTED]");
  expect(result.output).not.toContain("private-credential");
  await store.remove(scope, "API_KEY");
  await expect(
    execute({ store, scope, input: { command: "true", variables: ["API_KEY"] } }),
  ).rejects.toThrow("unavailable");
});

test("withholds output on timeout, cancellation, and output overflow", async () => {
  const { store, scope } = await fixture();
  await store.save(scope, { name: "API_KEY", description: "api", value: "private-key" });
  const timeout = await execute({
    store,
    scope,
    input: {
      command: node("process.stdout.write('private'); setInterval(() => {}, 1000)"),
      variables: ["API_KEY"],
      timeoutMs: 100,
    },
  });
  expect(timeout.stopped).toBe("timeout");
  expect(timeout.output).not.toContain("private");
  const controller = new AbortController();
  const execution = execute({
    store,
    scope,
    signal: controller.signal,
    input: { command: "sleep 30", variables: ["API_KEY"] },
  });
  const timer = setTimeout(() => controller.abort(), 50);
  try {
    expect((await execution).stopped).toBe("canceled");
  } finally {
    clearTimeout(timer);
  }
  const overflow = await execute({
    store,
    scope,
    input: { command: node("process.stdout.write('x'.repeat(1100000))"), variables: ["API_KEY"] },
  });
  expect(overflow.stopped).toBe("output_limit");
  expect(overflow.output).toBe("Command stopped; output withheld.");
});

test("redacts overlapping and repeated literal values", () => {
  expect(redact("abc-long abc abc-long", ["abc", "abc-long", "abc"])).toBe(
    "[REDACTED] [REDACTED] [REDACTED]",
  );
});

test("the same MCP client uses an updated API key without reopening its agent", async () => {
  const { directory, scope } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const url = await broker.endpoint(scope);
  const received: string[] = [];
  const api = createServer((request, response) => {
    received.push(request.headers.authorization ?? "");
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ customers: ["customer-1"] }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) =>
        api.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        }),
      ),
  );
  const address = api.address();
  if (!address || typeof address === "string") throw new Error("No API port");
  const client = new Client({ name: "environment-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  cleanup.push(() => client.close());
  const tools = await client.listTools();
  expect(tools.tools.map((tool) => tool.name)).toEqual([
    "project_environment_list",
    "project_environment_run",
    "project_environment_request",
    "project_environment_propose_request",
    "project_environment_propose_variable",
    "project_environment_proposal_status",
  ]);
  const command = node(
    `fetch('http://127.0.0.1:${address.port}', { headers: { Authorization: 'Bearer ' + process.env.API_KEY } }).then(r => r.text()).then(console.log)`,
  );
  await broker.store.save(scope, {
    name: "API_KEY",
    description: "Customer API",
    value: "first-private-key",
  });
  const listed = toolText(
    await client.callTool({ name: "project_environment_list", arguments: {} }),
  );
  expect(listed).toContain("Customer API");
  expect(listed).not.toContain("first-private-key");
  expect(
    toolText(
      await client.callTool({
        name: "project_environment_run",
        arguments: { command, variables: ["API_KEY"] },
      }),
    ),
  ).toContain("customer-1");
  await broker.store.save(scope, {
    name: "API_KEY",
    description: "Customer API",
    value: "updated-private-key",
  });
  expect(
    toolText(
      await client.callTool({
        name: "project_environment_run",
        arguments: { command, variables: ["API_KEY"] },
      }),
    ),
  ).toContain("customer-1");
  await broker.store.setAccess(scope, [{ name: "API_KEY", previous: false, askFirst: true }]);
  const gated = { command: "true", variables: ["API_KEY"] };
  const waiting = client.callTool({ name: "project_environment_run", arguments: gated });
  const workspaceKey = (await workspaceScope(scope)).id;
  await vi.waitFor(() => expect(broker.approvals.list(workspaceKey)).toHaveLength(1));
  const [approval] = broker.approvals.list(workspaceKey);
  broker.approvals.decide(workspaceKey, approval.id, "once");
  const retry = {
    name: "project_environment_run",
    arguments: { ...gated, approvalId: approval.id },
  };
  expect(toolText(await waiting)).toContain('"exitCode":0');
  expect((await client.callTool(retry)).isError).toBe(true);
  await broker.store.setAccess(scope, [{ name: "API_KEY", previous: true, askFirst: false }]);
  await broker.close();
  const restarted = new EnvironmentBroker(path.join(directory, "broker"));
  await restarted.start();
  cleanup.push(() => restarted.close());
  expect(await restarted.endpoint(scope)).toBe(url);
  const afterReload = toolText(
    await client.callTool({ name: "project_environment_list", arguments: {} }),
  );
  expect(afterReload).toContain("Customer API");
  expect(afterReload).not.toContain("updated-private-key");
  const localScope = await workspaceScope(scope);
  await restarted.store.save(localScope, {
    name: "API_KEY",
    description: "Workspace API",
    value: "workspace-private-key",
  });
  const overridden = toolText(
    await client.callTool({ name: "project_environment_list", arguments: {} }),
  );
  expect(overridden).toBe('{"variables":[{"name":"API_KEY","description":"Workspace API"}]}');
  const run = { name: "project_environment_run", arguments: { command, variables: ["API_KEY"] } };
  expect(toolText(await client.callTool(run))).toContain("customer-1");
  await restarted.store.remove(localScope, "API_KEY");
  expect(toolText(await client.callTool(run))).toContain("customer-1");
  expect(received).toEqual([
    "Bearer first-private-key",
    "Bearer updated-private-key",
    "Bearer workspace-private-key",
    "Bearer updated-private-key",
  ]);
  expect(await readFile(path.join(directory, "broker", "broker.json"), "utf8")).not.toContain(
    "private-key",
  );
});

test("MCP resumes the waiting command only for a valid decision and cleans up cancellations", async () => {
  const { directory, scope } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const url = await broker.endpoint(scope);
  const client = new Client({ name: "approval-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  cleanup.push(() => client.close());
  const workspace = (await workspaceScope(scope)).id;
  const variable = { name: "CHECK", description: "", value: "fixture", askFirst: true };
  await broker.store.save(scope, variable);
  const args = { command: 'test -n "$CHECK" && echo ok >> runs', variables: ["CHECK"] };
  const run = (approvalId?: string, signal?: AbortSignal) =>
    client.callTool(
      { name: "project_environment_run", arguments: { ...args, approvalId } },
      undefined,
      { signal },
    );
  const next = async () => {
    await vi.waitFor(() => expect(broker.approvals.list(workspace)).toHaveLength(1));
    return broker.approvals.list(workspace)[0].id;
  };
  const denied = run();
  broker.approvals.decide(workspace, await next(), "deny");
  expect(JSON.stringify(await denied)).toContain("Approval denied");
  const stale = run();
  const id = await next();
  await broker.store.save(scope, { ...variable, value: "changed" });
  broker.approvals.decide(workspace, id, "once");
  expect((await stale).isError).toBe(true);
  const controller = new AbortController();
  const canceled = run(undefined, controller.signal).catch(() => null);
  const canceledId = await next();
  controller.abort();
  await canceled;
  await vi.waitFor(() => expect(broker.approvals.empty).toBe(true));
  expect(() => broker.approvals.decide(workspace, canceledId, "once")).toThrow();
  const timed = run();
  const timedId = await next();
  await expect(readFile(path.join(scope.cwd, "runs"))).rejects.toMatchObject({ code: "ENOENT" });
  broker.approvals.decide(workspace, timedId, "timed");
  expect(JSON.parse(toolText(await timed)).approvalId).toBe(timedId);
  expect(toolText(await run(timedId))).toContain('"exitCode":0');
  broker.approvals.decide(workspace, timedId, "deny");
  const always = run();
  await broker.approvals.always(broker.store, scope, await next(), ["CHECK"]);
  expect(toolText(await always)).toContain('"exitCode":0');
  expect(broker.approvals.empty).toBe(true);
  expect(await readFile(path.join(scope.cwd, "runs"), "utf8")).toBe("ok\nok\nok\n");
});

test("four paused commands leave the broker available and disconnect cancels their cards", async () => {
  const { directory, scope } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const url = await broker.endpoint(scope);
  const client = new Client({ name: "disconnect-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  cleanup.push(() => client.close());
  const workspace = (await workspaceScope(scope)).id;
  await broker.store.save(scope, {
    name: "CHECK",
    description: "",
    value: "fixture",
    askFirst: true,
  });
  const calls = [];
  for (let i = 0; i < 4; i++) {
    calls.push(
      client
        .callTool({
          name: "project_environment_run",
          arguments: { command: "true", variables: ["CHECK"] },
        })
        .catch(() => null),
    );
    await vi.waitFor(() => expect(broker.approvals.list(workspace)).toHaveLength(i + 1));
  }
  expect(
    toolText(await client.callTool({ name: "project_environment_list", arguments: {} })),
  ).toContain("continues automatically");
  await client.close();
  await Promise.all(calls);
  await vi.waitFor(() => expect(broker.approvals.empty).toBe(true));
});

test("pending command waits expire without another panel refresh", async () => {
  const { scope, store } = await fixture();
  const { CommandApprovals } = await import("./approvals");
  const approvals = new CommandApprovals();
  const workspace = (await workspaceScope(scope)).id;
  await store.save(scope, { name: "CHECK", description: "", value: "fixture", askFirst: true });
  await expect(
    execute({ scope, store, approvals, input: { variables: ["CHECK"], command: "true" } }),
  ).rejects.toThrow("approvalId");
  const [request] = approvals.list(workspace);
  vi.useFakeTimers();
  try {
    const waiting = approvals.wait(request.id, new AbortController().signal);
    const expired = expect(waiting).rejects.toThrow("Approval expired");
    await vi.advanceTimersByTimeAsync(600001);
    await expired;
    expect(approvals.empty).toBe(true);
    expect(() => approvals.decide(workspace, request.id, "once")).toThrow();
  } finally {
    vi.useRealTimers();
  }
});

test("the editor clears entered secrets and does not expose transport errors", async () => {
  const saved: string[] = [];
  const editor = new EnvironmentEditor({
    async save(variable) {
      saved.push(variable.value);
      throw new Error(variable.value);
    },
  });
  editor.set("name", "API_KEY");
  editor.set("value", "private-value");
  await editor.save();
  expect(saved).toEqual(["private-value"]);
  expect(JSON.stringify(editor.getState())).not.toContain("private-value");
  expect(editor.getState().status).toBe("error");
});

test("the searchable catalogue contains names and descriptions, never saved values", async () => {
  const { directory, scope, store } = await fixture();
  await store.save(scope, {
    name: "SERVICE_API_KEY",
    description: "Billing sandbox",
    value: "unique-secret-search-needle",
  });
  const result = await buildVariableCatalogue({
    store,
    projects: [{ projectId: "billing", projectDisplayName: "Billing", projectRootPath: directory }],
    workspaces: [],
    bindings: [],
  });
  expect(result.projects[0].name).toBe("Billing");
  expect(result.projects[0].variables).toEqual([
    { name: "SERVICE_API_KEY", description: "Billing sandbox" },
  ]);
  expect(filterVariableCatalogue(result.projects, "service_api")).toHaveLength(1);
  expect(filterVariableCatalogue(result.projects, "BILLING sandbox")).toHaveLength(1);
  expect(filterVariableCatalogue(result.projects, "unique-secret-search-needle")).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("unique-secret-search-needle");
  const injected = structuredClone(result);
  Object.assign(injected.projects[0].variables[0], { value: "unique-secret-search-needle" });
  expect(variableCatalogue.output.safeParse(injected).success).toBe(false);
  expect(await store.readValue(scope, "SERVICE_API_KEY")).toBe("unique-secret-search-needle");
});

test("legacy variables remain discoverable after their workspace disappears", async () => {
  const { directory, scope, store } = await fixture();
  await store.save(scope, {
    name: "LEGACY_KEY",
    description: "Old service",
    value: "legacy-private-value",
  });
  const file = path.join(directory, "data", `${scope.id}.json`);
  await writeFile(
    file,
    JSON.stringify({
      variables: [
        { name: "LEGACY_KEY", description: "Old service", value: "legacy-private-value" },
      ],
    }),
  );
  const before = await readFile(file, "utf8");
  const result = await buildVariableCatalogue({
    store,
    projects: [
      {
        projectId: "missing",
        projectDisplayName: "Missing",
        projectRootPath: path.join(directory, "deleted"),
      },
    ],
    workspaces: [],
    bindings: [scope],
  });
  expect(result.projects[0].directory).toBe(directory);
  expect(result.projects[0].workspaces).toEqual([]);
  expect(result.unavailableDirectories).toBe(1);
  expect(filterVariableCatalogue(result.projects, "old service")).toHaveLength(1);
  expect(await readFile(file, "utf8")).toBe(before);
  expect(JSON.stringify(result)).not.toContain("legacy-private-value");
  const orphaned = await buildVariableCatalogue({
    store,
    projects: [],
    workspaces: [],
    bindings: [],
  });
  expect(orphaned.projects[0].name).toBe("Unidentified project");
  expect(orphaned.projects[0].variables[0].name).toBe("LEGACY_KEY");
});

test("managed workspace keeps its own variables and an open agent inherits assigned defaults", async () => {
  const { directory: home } = await fixture();
  const id = "wks_0123456789abcdef";
  const root = path.join(home, "workspaces", id);
  const nested = path.join(root, "files");
  const repo = path.join(home, "repo");
  await mkdir(nested, { recursive: true });
  await mkdir(repo);
  await execFileAsync("git", ["init", "-q", repo]);
  const project = { projectId: "project", projectDisplayName: "Example", projectRootPath: repo };
  const unassigned = {
    id,
    workspaceDirectory: root,
    projectId: null,
    projectRootPath: null,
    projectDisplayName: null,
    name: "Scratch",
  };
  let current:
    | typeof unassigned
    | (Omit<typeof unassigned, keyof typeof project> & typeof project) = unassigned;
  const broker = new EnvironmentBroker(path.join(home, "broker"), (s) =>
    refreshPlacement(s, async (key) => (key === id ? current : null), home),
  );
  await broker.start();
  cleanup.push(() => broker.close());
  const store = broker.store;
  const local = await workspaceScope(await placedScope(unassigned, home));
  const variable = { name: "REGION", value: "sample", description: "workspace" };
  await store.save(local, variable);
  const destination = await projectScope(repo);
  await store.save(destination, { ...variable, description: "project" });
  await store.save(destination, { ...variable, name: "BASE", description: "default" });
  const catalogue = () =>
    buildVariableCatalogue({
      home,
      store,
      projects: [project],
      workspaces: [current],
      bindings: broker.scopes(),
    });
  const before = await catalogue();
  expect(
    variableCatalogue.output.parse(before).projects.find((p) => p.name === "Scratch")?.workspaces[0]
      .variables[0].name,
  ).toBe("REGION");
  const client = new Client({ name: "placement-test", version: "1" });
  const url = await broker.endpoint(await projectScope(nested));
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  cleanup.push(() => client.close());
  const list = async () =>
    JSON.parse(toolText(await client.callTool({ name: "project_environment_list", arguments: {} })))
      .variables;
  expect(await list()).toEqual([{ name: "REGION", description: "workspace" }]);
  await store.setAccess(local, [{ name: "REGION", previous: false, askFirst: true }]);
  const paused = client.callTool({
    name: "project_environment_run",
    arguments: { command: "echo ran > stale", variables: ["REGION"] },
  });
  await vi.waitFor(() => expect(broker.approvals.list(local.id)).toHaveLength(1));
  const [pending] = broker.approvals.list(local.id);
  current = { ...unassigned, ...project };
  broker.approvals.decide(local.id, pending.id, "once");
  expect((await paused).isError).toBe(true);
  await expect(readFile(path.join(nested, "stale"))).rejects.toMatchObject({ code: "ENOENT" });
  await store.setAccess(local, [{ name: "REGION", previous: true, askFirst: false }]);
  await execFileAsync("git", ["init", "-q", root]);
  const assigned = await placedScope(current, home);
  expect(assigned.id).toBe(destination.id);
  expect(await workspaceScope(assigned)).toEqual(local);
  expect(await list()).toEqual([
    { name: "BASE", description: "default" },
    { name: "REGION", description: "workspace" },
  ]);
  const execution = await client.callTool({
    name: "project_environment_run",
    arguments: {
      variables: ["REGION", "BASE"],
      command: 'test -n "$REGION" && test -n "$BASE" && test "$PWD" = ' + quote(nested),
    },
  });
  expect(JSON.parse(toolText(execution)).exitCode).toBe(0);
  await store.save(assigned, { ...variable, name: "AFTER" });
  expect((await store.catalogue()).find((entry) => entry.scopeId === assigned.id)?.directory).toBe(
    repo,
  );
  const after = await catalogue();
  expect(after.projects).toHaveLength(1);
  expect(after.projects[0].workspaces[0].variables[0].name).toBe("REGION");
  expect((await store.read(destination)).find((v) => v.name === "REGION")?.description).toBe(
    "project",
  );
  await expect(refreshPlacement(assigned, async () => null, home)).rejects.toThrow("unavailable");
  await expect(placedScope(current, home, repo)).rejects.toThrow("directory changed");
});

test("different projects stay separate and shared workspaces are grouped once", async () => {
  const first = await fixture();
  const second = await fixture();
  await first.store.save(first.scope, {
    name: "API_KEY",
    description: "First",
    value: "first-private",
  });
  await first.store.save(second.scope, {
    name: "API_KEY",
    description: "Second",
    value: "second-private",
  });
  const result = await buildVariableCatalogue({
    store: first.store,
    projects: [
      { projectId: "first", projectDisplayName: "First", projectRootPath: first.directory },
      { projectId: "second", projectDisplayName: "Second", projectRootPath: second.directory },
    ],
    workspaces: [
      {
        id: "one",
        name: "First workspace",
        projectId: "first",
        projectDisplayName: "First",
        projectRootPath: first.directory,
        workspaceDirectory: first.directory,
      },
      {
        id: "two",
        name: "Second workspace",
        projectId: "first",
        projectDisplayName: "First",
        projectRootPath: first.directory,
        workspaceDirectory: first.directory,
      },
    ],
    bindings: [],
  });
  expect(result.projects).toHaveLength(2);
  expect(result.projects[0].workspaces.map((workspace) => workspace.id)).toEqual(["one", "two"]);
  expect(result.projects[0].variables).toHaveLength(1);
  expect(result.projects[1].workspaces).toEqual([]);
  expect(await first.store.readValue(second.scope, "API_KEY")).toBe("second-private");
  expect(
    readVariableValue.input.safeParse({
      target: { kind: "project", scopeId: "../outside" },
      name: "API_KEY",
    }).success,
  ).toBe(false);
});

test("values are fetched only by explicit actions and Copy reads the current value", async () => {
  let reads = 0;
  const copied: string[] = [];
  const controller = new VariableValueController({
    async read() {
      reads += 1;
      return `private-${reads}`;
    },
    async copy(value) {
      copied.push(value);
    },
  });
  expect(reads).toBe(0);
  await controller.reveal();
  expect(controller.getState().revealed).toBe("private-1");
  controller.hide();
  expect(controller.getState().revealed).toBeNull();
  await controller.copy();
  expect(copied).toEqual(["private-2"]);
  expect(JSON.stringify(controller.getState())).not.toContain("private-");
  expect(controller.getState().message).toBe("copied");
  controller.hide();
});

test("hiding a value cancels a late reveal and errors do not expose credentials", async () => {
  const resolveReads: Array<(value: string) => void> = [];
  const controller = new VariableValueController({
    read: () => new Promise((resolve) => resolveReads.push(resolve)),
    async copy() {},
  });
  const pending = controller.reveal();
  controller.hide();
  resolveReads[0]("late-private-value");
  await pending;
  expect(controller.getState().revealed).toBeNull();
  const failing = new VariableValueController({
    async read() {
      return "private-copy-value";
    },
    async copy(value) {
      throw new Error(value);
    },
  });
  await failing.copy();
  expect(failing.getState().message).toBe("copyError");
  expect(JSON.stringify(failing.getState())).not.toContain("private-copy-value");
});

test("readable values prefill on edit and stale reads cannot reopen a canceled editor", async () => {
  const writes: string[] = [];
  const editor = new SavedVariableEditor("API_KEY", {
    async save(variable) {
      writes.push(variable.value);
    },
    async remove() {},
  });
  let finishRead!: (value: string) => void;
  const late = new Promise<string>((resolve) => {
    finishRead = resolve;
  });
  const canceled = editor.beginEdit("", () => late);
  expect(editor.getState().status).toBe("loading");
  editor.cancel();
  finishRead("discarded");
  await canceled;
  expect(editor.getState()).toMatchObject({ mode: "view", value: "" });

  await editor.beginEdit("API key", async () => "original");
  expect(editor.getState()).toMatchObject({ value: "original", canSave: false });
  await editor.save();
  expect(writes).toEqual([]);
  editor.set("value", "original-edited");
  await editor.save();
  expect(writes).toEqual(["original-edited"]);
  expect(editor.getState()).toMatchObject({ mode: "view", value: "" });
});

test("replacement stays in its own card and gives local success feedback", async () => {
  const saved: Array<{ name: string; value: string; description: string }> = [];
  const adding = new EnvironmentEditor({ async save() {} });
  adding.set("name", "UNRELATED_NEW_KEY");
  adding.set("value", "new-draft-value");
  const replacing = new SavedVariableEditor("EXISTING_KEY", {
    async save(variable) {
      saved.push(variable);
    },
    async remove() {},
  });
  replacing.beginEdit("Old description");
  replacing.set("description", "Updated description");
  replacing.set("value", "replacement-private-value");
  await replacing.save();
  expect(saved).toEqual([
    {
      name: "EXISTING_KEY",
      description: "Updated description",
      value: "replacement-private-value",
    },
  ]);
  expect(replacing.getState().mode).toBe("view");
  expect(replacing.getState().status).toBe("success");
  expect(replacing.getState().message).toBe("updated");
  expect(JSON.stringify(replacing.getState())).not.toContain("replacement-private-value");
  expect(adding.getState().name).toBe("UNRELATED_NEW_KEY");
  expect(adding.getState().value).toBe("new-draft-value");
});

test("Cancel clears a replacement and removal requires a confirmation in that card", async () => {
  let saves = 0;
  let removals = 0;
  const editor = new SavedVariableEditor("API_KEY", {
    async save() {
      saves += 1;
    },
    async remove() {
      removals += 1;
    },
  });
  editor.beginEdit("API key");
  editor.set("value", "discarded-draft-value");
  editor.cancel();
  expect(editor.getState().value).toBe("");
  expect(editor.getState().mode).toBe("view");
  await editor.save();
  await editor.remove();
  expect(saves).toBe(0);
  expect(removals).toBe(0);
  editor.confirmRemove();
  editor.cancel();
  await editor.remove();
  expect(removals).toBe(0);
  editor.confirmRemove();
  await editor.remove();
  expect(removals).toBe(1);
  expect(editor.getState().message).toBe("removed");
});

test("a failed replacement keeps its value and leaves an actionable error in that card", async () => {
  const editor = new SavedVariableEditor("API_KEY", {
    async save(variable) {
      throw new Error(variable.value);
    },
    async remove() {},
  });
  editor.beginEdit("API");
  editor.set("value", "private-replacement");
  await editor.save();
  expect(editor.getState().mode).toBe("edit");
  expect(editor.getState().status).toBe("error");
  expect(editor.getState().message).toBe("updateError");
  expect(editor.getState().value).toBe("private-replacement");
  expect(editor.getState().canSave).toBe(true);
  editor.cancel();
  expect(editor.getState().value).toBe("");
});

test("the Add form directs existing names to their own Edit value action", async () => {
  let saves = 0;
  const editor = new EnvironmentEditor({
    async save() {
      saves += 1;
    },
  });
  editor.set("name", "API_KEY");
  editor.set("value", "draft-value");
  await editor.save(["API_KEY"]);
  expect(saves).toBe(0);
  expect(editor.getState().message).toBe("alreadyExists");
});

test("bulk paste preserves literal values and reports invalid lines without their contents", () => {
  expect(
    parseBulkVariables(
      "# Example\r\n\r\nAPI_SECRET=abc==#literal\r\nBASE_URL =https://example.test\r\n",
    ),
  ).toEqual({
    variables: [
      { name: "API_SECRET", value: "abc==#literal", description: "", askFirst: true },
      { name: "BASE_URL", value: "https://example.test", description: "" },
    ],
  });
  expect(parseBulkVariables("VALID=first\nmalformed-sensitive-text")).toEqual({
    message: "Line 2: use an uppercase NAME=value assignment.",
  });
  expect(parseBulkVariables("API_SECRET=first\nAPI_SECRET=second")).toEqual({
    message: "Line 2: API_SECRET appears more than once.",
  });
});

test("bulk add rejects a conflicting batch atomically and can add workspace overrides", async () => {
  const { scope, store } = await fixture();
  const workspace = await workspaceScope(scope);
  const saved = { name: "API_SECRET", value: "original", description: "Keep this" };
  const additions = [
    { name: "BASE_URL", value: "https://example.test", description: "" },
    { name: "API_SECRET", value: "override", description: "" },
  ];
  await store.save(scope, saved);

  expect(await store.saveMany(scope, additions, [])).toMatchObject({ status: "rejected" });
  expect(await store.read(scope)).toEqual([saved]);
  expect(await store.saveMany(workspace, additions, [])).toEqual({
    status: "saved",
    added: 2,
    updated: 0,
  });
  expect(await store.read(workspace)).toEqual([additions[1], additions[0]]);
  expect(await store.read(scope)).toEqual([saved]);

  expect(await store.saveMany(scope, additions, ["BASE_URL"])).toMatchObject({
    status: "rejected",
  });
  expect(await store.read(scope)).toEqual([saved]);
  expect(await store.saveMany(scope, additions, ["API_SECRET"])).toEqual({
    status: "saved",
    added: 1,
    updated: 1,
  });
  expect(await store.read(scope)).toEqual([{ ...saved, value: "override" }, additions[0]]);
});

test("proxy routing survives rotations and refuses raw reads and shell injection", async () => {
  const { store, scope } = await fixture();
  const v = { name: "TEST_KEY", description: "Account", value: "fake" };
  const url = "https://example.com/account";
  await store.save(scope, { ...v, proxyUrl: url });
  await store.save(scope, { ...v, value: "rotated" });
  expect((await store.read(scope))[0].proxyUrl).toBe(url);
  const persisted = JSON.parse(
    await readFile(path.join(scope.cwd, "data", scope.id + ".json"), "utf8"),
  );
  expect(persisted.variables[0]).not.toHaveProperty("value");
  await expect(store.readValue(scope, v.name)).rejects.toThrow("IronProxy");
  await expect(
    execute({ store, scope, input: { command: "true", variables: [v.name] } }),
  ).rejects.toThrow("project_environment_request");
  await store.configureProxy(scope, v.name, url, null);
  expect(await store.readValue(scope, v.name)).toBe("rotated");
});

test("an agent suggestion stays unauthorized until the owner saves the exact operation", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const client = new Client({ name: "proposal-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(await broker.endpoint(scope))));
  cleanup.push(() => client.close());
  const name = "TEST_TOKEN",
    url = "https://example.com/account";
  await broker.store.save(scope, { name, description: "fixture", value: "fixture", proxyUrl: url });
  const request = { id: "update", method: "PATCH" as const, url };
  const initial = await broker.watchProposals(scope.id, "project", name);
  expect(initial.requests).toEqual([]);
  const watching = broker.watchProposals(scope.id, "project", name, initial.revision);
  await client.callTool({
    name: "project_environment_propose_request",
    arguments: { name, request },
  });
  expect(await watching).toEqual({ requests: [request], revision: initial.revision + 1 });
  expect((await broker.watchProposals(scope.id, "workspace", name)).requests).toEqual([]);
  expect((await broker.watchProposals(scope.id, "project", name)).requests).toEqual([request]);
  const call = {
    name: "project_environment_request",
    arguments: { name, operation: "update", body: "{}" },
  };
  expect((await client.callTool(call)).isError).toBe(true);
  await broker.store.configureProxy(scope, name, url, url, [], [request]);
  expect(
    toolText(await client.callTool({ name: "project_environment_list", arguments: {} })),
  ).toContain("PATCH");
  await broker.store.configureProxy(scope, name, url, url, [request], []);
  expect((await client.callTool(call)).isError).toBe(true);
});

test("catalogue protection supports a write-only first request on a project without a workspace", async () => {
  const { scope, store } = await fixture();
  await store.save(scope, { name: "WRITE", description: "", value: "synthetic" });
  await store.configureProxy(
    { id: scope.id },
    "WRITE",
    null,
    "https://example.com/item",
    [],
    [],
    "GET",
    "PATCH",
  );
  const [project] = await store.catalogue();
  expect(project.directory).toBe(scope.cwd);
  expect(project.variables[0].proxyMethod).toBe("PATCH");
  await expect(
    store.configureProxy({ id: scope.id }, "WRITE", "https://example.com/item", null),
  ).rejects.toThrow("changed");
  await expect(store.readValue(scope, "WRITE")).rejects.toThrow("IronProxy");
});

test("proxy status allows retry after a refresh fails with verified data still cached", () => {
  expect(proxyStatusPresentation({ ready: true, isFetching: false, isError: true })).toEqual({
    label: "proxyUnavailable",
    canRecheck: true,
  });
  expect(proxyStatusPresentation({ ready: true, isFetching: false, isError: false })).toEqual({
    label: "proxyVerified",
    canRecheck: false,
  });
});

test("all supported locales translate the proxy status and Recheck", () => {
  const keys = [
    "proxyChecking",
    "proxyUnavailable",
    "proxyVerified",
    "proxySetupRequired",
    "proxyRecheck",
  ] as const;
  for (const locale of [es, ja, ko, zhCN, zhTW]) {
    for (const key of keys) {
      expect(locale[key].trim()).not.toBe("");
      expect(locale[key]).not.toBe(en[key]);
    }
  }
});

test.each([undefined, "PUT"] as const)(
  "a stale save preserves the stored proxy configuration with method %s",
  async (proxyMethod) => {
    const { scope, store } = await fixture();
    const saved = {
      name: "TEST_TOKEN",
      value: "fixture",
      description: "original",
      proxyUrl: "https://example.com/account",
      proxyMethod,
      requests: [{ id: "list", method: "GET" as const, url: "https://example.com/items" }],
    };
    await store.save(scope, saved);
    await store.save(scope, {
      name: saved.name,
      value: "replacement",
      description: "updated",
      proxyUrl: "https://example.com/other",
      proxyMethod: "DELETE",
      requests: [],
    });
    expect(await store.read(scope)).toEqual([
      { ...saved, value: "replacement", description: "updated" },
    ]);
  },
);

test("catalogue edits preserve protection and cannot recreate a deleted variable", async () => {
  const { scope, store } = await fixture();
  const variable = {
    name: "TEST_KEY",
    description: "original",
    value: "fixture",
    proxyUrl: "https://example.com/status",
  };
  await store.save(scope, variable);
  const target = { id: scope.id };
  await store.updateExisting(target, { ...variable, value: "updated" });
  expect(await store.read(scope)).toEqual([{ ...variable, value: "updated" }]);
  await store.remove(scope, variable.name);
  await expect(store.updateExisting(target, variable)).rejects.toThrow();
  expect(await store.read(scope)).toEqual([]);
});

test("host discovery compares Git remotes without credentials or repository-name guesses", () => {
  const key = repositoryKey("git@example.org:team/demo.git");
  expect(key).toBe("example.org/team/demo");
  expect(repositoryKey("https://user@example.org/team/demo.git/?ref=main")).toBe(key);
  expect(repositoryKey("ssh://git@example.org/team/demo")).toBe(key);
  expect(repositoryKey("ssh://git@example.org:22/team/demo")).toBe(key);
  expect(repositoryKey("git://example.org:9418/team/demo")).toBe(key);
  expect(repositoryKey("ssh://git@example.org:2222/team/demo")).not.toBe(key);
  expect(repositoryKey("https://example.org/other/demo")).not.toBe(key);
  expect(repositoryKey("https://other.example.org/team/demo")).not.toBe(key);
  expect(repositoryKey("/local/demo")).toBeNull();
  expect(repositoryKey(null)).toBeNull();
});

test("ask first requires an exact, single-use grant and respects timed revocation and rotation", async () => {
  const { scope, store } = await fixture();
  const { CommandApprovals } = await import("./approvals");
  const approvals = new CommandApprovals();
  const workspace = await workspaceScope(scope);
  const variable = {
    name: "TEST_TOKEN",
    description: "fixture",
    value: "fixture-private",
    askFirst: true,
  };
  await store.save(scope, variable);
  const input = { command: 'test -n "$TEST_TOKEN"', variables: [variable.name] };
  const run = (approvalId?: string, command = input.command) =>
    execute({ scope, store, input: { ...input, command, approvalId }, approvals });
  await expect(run()).rejects.toThrow("approvalId");
  const [request] = approvals.list(workspace.id);
  expect(JSON.stringify(request)).not.toContain(variable.value);
  expect(() => approvals.decide("another", request.id, "once")).toThrow();
  await expect(run(request.id)).rejects.toThrow("pending");
  approvals.decide(workspace.id, request.id, "once");
  await expect(run(request.id, "true")).rejects.toThrow();
  const attempts = await Promise.allSettled([run(request.id), run(request.id)]);
  expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
  expect(approvals.list(workspace.id)).toEqual([]);
  await expect(run()).rejects.toThrow();
  const [timed] = approvals.list(workspace.id);
  approvals.decide(workspace.id, timed.id, "timed");
  expect((await run(timed.id)).exitCode).toBe(0);
  expect((await run(timed.id)).exitCode).toBe(0);
  await store.save(scope, { ...variable, value: "rotated" });
  await expect(run(timed.id)).rejects.toThrow();
  approvals.decide(workspace.id, timed.id, "deny");
  await expect(run(timed.id)).rejects.toThrow();
  await expect(run()).rejects.toThrow();
  const [denied] = approvals.list(workspace.id);
  approvals.decide(workspace.id, denied.id, "deny");
  await expect(run(denied.id)).rejects.toThrow();
  await store.setAccess(scope, [{ name: variable.name, previous: true, askFirst: false }]);
  expect((await run()).exitCode).toBe(0);
});

test("access updates are atomic and protected credentials stay proxy-only", async () => {
  const { scope, store } = await fixture();
  await store.save(scope, { name: "CONFIG", description: "", value: "demo" });
  await store.save(scope, {
    name: "TOKEN",
    description: "",
    value: "fixture",
    proxyUrl: "https://example.com/api",
  });
  await expect(
    store.setAccess(
      scope,
      ["CONFIG", "TOKEN"].map((name) => ({ name, previous: false, askFirst: true })),
    ),
  ).rejects.toThrow();
  expect((await store.read(scope)).find((v) => v.name === "CONFIG")?.askFirst).toBeUndefined();
});

test("always allow persists selected names in one worktree and follows project rotation", async () => {
  const { directory } = await fixture();
  await execFileAsync("git", ["init", "--initial-branch=main", directory]);
  await execFileAsync("git", [
    "-C",
    directory,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  ]);
  const sibling = path.join(directory, "sibling");
  await execFileAsync("git", ["-C", directory, "worktree", "add", "-b", "sibling", sibling]);
  const project = await projectScope(directory);
  const other = await projectScope(sibling);
  const local = await workspaceScope(project);
  const { CommandApprovals } = await import("./approvals");
  const approvals = new CommandApprovals();
  const storage = path.join(directory, "data");
  const store = new EnvironmentStore(storage);
  const shared = { name: "SHARED", value: "old", description: "", askFirst: true };
  await store.save(project, shared);
  await store.save(project, { ...shared, name: "ONCE" });
  await store.save(project, { ...shared, name: "AUTO", askFirst: false });
  await store.save(local, { ...shared, name: "LOCAL" });
  const input = { variables: ["SHARED", "LOCAL", "ONCE", "AUTO"], command: "true" };
  const run = (approvalId?: string) =>
    execute({ store, scope: project, approvals, input: { ...input, approvalId } });
  await expect(run()).rejects.toThrow("approvalId");
  const [request] = approvals.list(local.id);
  expect(request.eligible).toEqual(["SHARED", "LOCAL", "ONCE"]);
  await expect(approvals.always(store, other, request.id, ["SHARED"])).rejects.toThrow();
  await expect(approvals.always(store, project, request.id, ["AUTO"])).rejects.toThrow();
  await approvals.always(store, project, request.id, ["SHARED", "LOCAL"]);
  expect((await run(request.id)).exitCode).toBe(0);
  await expect(run(request.id)).rejects.toThrow();
  const reopened = new EnvironmentStore(storage);
  expect((await reopened.read(local)).map((v) => v.name)).toEqual(["LOCAL"]);
  expect((await reopened.accessSnapshot(other)).effective.get("SHARED")?.askFirst).toBe(true);
  await reopened.save(project, { ...shared, value: "new" });
  const saved = await reopened.accessSnapshot(project);
  expect(saved.effective.get("SHARED")).toMatchObject({ value: "new", askFirst: false });
  expect(saved.effective.get("ONCE")?.askFirst).toBe(true);
  expect(saved.effective.get("LOCAL")?.askFirst).toBe(false);
  await reopened.save(local, { ...shared, value: "override" });
  expect((await reopened.accessSnapshot(project)).effective.get("SHARED")?.askFirst).toBe(true);
  await reopened.remove(local, "SHARED");
  expect((await reopened.accessSnapshot(project)).effective.get("SHARED")?.askFirst).toBe(false);
  await reopened.revokeDefault(project, "SHARED");
  expect((await reopened.accessSnapshot(project)).effective.get("SHARED")?.askFirst).toBe(true);
});

test("persistent approval rejects a stale selection and never follows a deleted or protected name", async () => {
  const { scope, store } = await fixture();
  const { CommandApprovals } = await import("./approvals");
  const approvals = new CommandApprovals();
  const local = await workspaceScope(scope);
  const variable = { name: "TOKEN", value: "original", askFirst: true, description: "" };
  await store.save(scope, variable);
  const request = async () => {
    await expect(
      execute({ store, scope, approvals, input: { variables: ["TOKEN"], command: "true" } }),
    ).rejects.toThrow("approvalId");
    return approvals.list(local.id).at(-1)!.id;
  };
  const stale = await request();
  await store.save(scope, { ...variable, value: "rotated" });
  await expect(approvals.always(store, scope, stale, ["TOKEN"])).rejects.toThrow();
  await approvals.always(store, scope, await request(), ["TOKEN"]);
  await store.remove(scope, "TOKEN");
  await store.save(scope, variable);
  expect((await store.accessSnapshot(scope)).effective.get("TOKEN")?.askFirst).toBe(true);
  const pending = await request();
  await store.configureProxy(scope, "TOKEN", null, "https://example.com/api");
  await expect(approvals.always(store, scope, pending, ["TOKEN"])).rejects.toThrow();
  await expect(store.readValue(scope, "TOKEN")).rejects.toThrow("IronProxy");
});

test("chat approvals accept only typed request references from environment tool results", () => {
  const approvalId = "cc820808-607d-4456-9324-7870d3017c24";
  const text = JSON.stringify({ kind: "environment.approval", approvalId });
  const transform = (output: unknown, error: unknown = null) =>
    transformApproval({
      phase: "complete",
      item: {
        type: "tool_call",
        callId: "run",
        name: "mcp__project_environment__project_environment_run",
        status: "failed",
        error,
        detail: { type: "unknown", input: { approvalId }, output },
      },
    });
  for (const output of [text, [{ type: "text", text }], { content: [{ type: "text", text }] }]) {
    expect(transform(output)?.items[0].data).toEqual({ approvalId });
  }
  expect(transform(null, { message: text })?.items[0].data).toEqual({ approvalId });
  for (const other of [
    null,
    approvalId,
    JSON.stringify({ approvalId }),
    JSON.stringify({ output: text }),
    text.replace(approvalId, "bad"),
    "Denied",
  ]) {
    expect(transform(other)).toBeUndefined();
  }
});

test("MCP proposals expose only a reference and report the reviewed subset", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const client = new Client({ name: "proposals", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(await broker.endpoint(scope))));
  cleanup.push(() => client.close());
  const name = "project_environment_propose_variable";
  const result = await client.callTool({
    name,
    arguments: {
      variables: [
        { name: "SESSION_SECRET", description: "Generated", randomBytes: 32 },
        { name: "REGION", description: "Region", publicValue: "west" },
      ],
    },
  });
  expect(JSON.parse(toolText(result)).expiresAt).toBe(
    (await broker.variableProposals.list(scope))[0].expiresAt,
  );
  expect(toolText(result)).not.toContain("Run command");
  const generated = await client.callTool({
    name,
    arguments: {
      variables: [{ name: "EXAMPLE", description: "Preview" }],
      command: "printf example",
    },
  });
  expect(toolText(generated)).toContain("Run command & preview");
  const { proposalId: id } = JSON.parse(toolText(result));
  const status = async () =>
    JSON.parse(
      toolText(
        await client.callTool({
          name: "project_environment_proposal_status",
          arguments: { proposalId: id },
        }),
      ),
    );
  expect(await status()).toEqual({ status: "pending" });
  const card = transformApproval({
    phase: "complete",
    item: {
      type: "tool_call",
      callId: "proposal",
      name: "project_environment." + name,
      status: "completed",
      detail: { type: "unknown", input: null, output: result },
      error: null,
    },
  });
  expect(card?.items[0]).toMatchObject({ kind: "variable-proposal", data: { proposalId: id } });
  const proposals = broker.variableProposals;
  const { value } = await proposals.reveal(scope, id, "SESSION_SECRET");
  expect(value.length).toBe(43);
  expect(JSON.stringify([result, card, await proposals.list(scope)])).not.toContain(value);
  expect((await broker.store.readEffective(scope)).variables).toEqual([]);
  const other = (await fixture()).scope;
  expect(await proposals.list(other)).toEqual([]);
  await expect(proposals.reveal(other, id, "SESSION_SECRET")).rejects.toThrow();
  const decision = {
    workspaceId: "workspace",
    id,
    scope: "workspace" as const,
    selected: [
      { name: "SESSION_SECRET", description: "Reviewed", askFirst: true, overwrite: false },
    ],
  };
  await expect(proposals.decide(other, decision)).rejects.toThrow();
  const waiting = client.callTool({
    name: "project_environment_proposal_status",
    arguments: { proposalId: id, waitSeconds: 5 },
  });
  const results = await Promise.allSettled([
    proposals.decide(scope, decision),
    proposals.decide(scope, decision),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(JSON.parse(toolText(await waiting))).toEqual(await status());
  expect(await status()).toEqual({
    status: "saved",
    names: ["SESSION_SECRET"],
    scope: "workspace",
  });
  expect(await broker.store.read(scope)).toEqual([]);
  expect(await broker.store.readWorkspace(scope)).toMatchObject([
    { name: "SESSION_SECRET", value, description: "Reviewed", askFirst: true },
  ]);
  await expect(proposals.reveal(scope, id, "SESSION_SECRET")).rejects.toThrow();
});

test("confirmation cannot replace changed or protected values, including inherited defaults", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  cleanup.push(() => broker.close());
  const { store, variableProposals: p } = broker;
  const variable = { name: "REGION", description: "Default", value: "original" };
  await store.save(scope, variable);
  const create = () =>
    p.create(
      scope,
      { variables: [{ name: "REGION", description: "Proposed", publicValue: "next" }] },
      new AbortController().signal,
    );
  const id = await create();
  expect((await p.list(scope))[0].rows[0]).toMatchObject({
    workspace: "override",
    project: "overwrite",
  });
  const row = {
    name: "REGION",
    description: "Edited",
    value: "edited",
    askFirst: false,
    overwrite: false,
  };
  const decide = (proposalId: string, scopeName: "project" | "workspace", overwrite = true) =>
    p.decide(scope, {
      id: proposalId,
      workspaceId: "w",
      scope: scopeName,
      selected: [{ ...row, overwrite }],
    });
  await expect(decide(id, "workspace", false)).rejects.toThrow();
  await expect(decide(id, "project", false)).rejects.toThrow();
  await store.save(scope, { ...variable, value: "changed" });
  await expect(decide(id, "project")).rejects.toThrow();
  await expect(decide(id, "workspace")).rejects.toThrow();
  expect((await store.read(scope))[0].value).toBe("changed");
  await decide(await create(), "project");
  expect((await store.read(scope))[0]).toMatchObject({
    value: "edited",
    description: "Edited",
    askFirst: false,
  });
  await store.remove(scope, "REGION");
  await store.save(scope, { ...variable, proxyUrl: "https://example.org/api" });
  const protectedId = await create();
  await expect(decide(protectedId, "project")).rejects.toThrow();
  await expect(decide(protectedId, "workspace")).rejects.toThrow();
  expect(await store.readWorkspace(scope)).toEqual([]);
});

test("generation requires a separate decision and withholds stderr, failures and expired values", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  cleanup.push(() => broker.close());
  const p = broker.variableProposals;
  const row = { name: "SETTING", description: "Setting" };
  const submit = (command: string) =>
    p.create(scope, { variables: [row], command }, new AbortController().signal);
  const id = await submit("printf 'generated\\n'; printf 'warning' >&2");
  const decision = {
    id,
    workspaceId: "w",
    scope: "workspace" as const,
    selected: [{ ...row, askFirst: true, overwrite: false }],
  };
  await expect(p.reveal(scope, id, row.name)).rejects.toThrow();
  await expect(p.decide(scope, decision)).rejects.toThrow();
  await p.generate(scope, id);
  await expect(p.generate(scope, id)).rejects.toThrow();
  expect(await p.reveal(scope, id, row.name)).toEqual({ value: "generated" });
  expect(await broker.store.readWorkspace(scope)).toEqual([]);
  await p.decide(scope, { ...decision, selected: [] });
  await expect(p.decide(scope, decision)).rejects.toThrow();
  const bad = await submit("printf partial; exit 1");
  await expect(p.generate(scope, bad)).rejects.toThrow("Output withheld");
  expect(await p.list(scope)).toEqual([]);
  const expiring = await submit("printf test");
  const now = Date.now;
  try {
    Date.now = () => now() + 601000;
    await expect(p.generate(scope, expiring)).rejects.toThrow();
    expect(await p.list(scope)).toEqual([]);
    const { expired } = await p.queue(scope);
    expect(expired).toEqual([{ id: expiring, expiresAt: expect.any(Number), names: [row.name] }]);
    expect((await p.queue((await fixture()).scope)).expired).toEqual([]);
    await expect(p.reveal(scope, expiring, row.name)).rejects.toThrow();
    await expect(p.decide(scope, { ...decision, id: expiring })).rejects.toThrow();
    Date.now = () => now() + 25 * 3600000;
    expect(p.empty).toBe(true);
  } finally {
    Date.now = now;
  }
});

test("batch generators accept only the proposed keys and never save partial results", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  cleanup.push(() => broker.close());
  const p = broker.variableProposals;
  const variables = ["FIRST", "SECOND"].map((name) => ({ name, description: "Setting" }));
  const submit = (command: string) =>
    p.create(scope, { variables, command }, new AbortController().signal);
  const bad = await submit(`printf '{"FIRST":"one","OTHER":"two"}'`);
  await expect(p.generate(scope, bad)).rejects.toThrow("Output withheld");
  const id = await submit(`printf '{"FIRST":"one","SECOND":"two"}'`);
  await p.generate(scope, id);
  const selected = variables.map((row) => ({ ...row, askFirst: true, overwrite: false }));
  const decision = { workspaceId: "w", scope: "workspace" as const, id, selected };
  await expect(
    p.decide(scope, { ...decision, selected: [selected[0], selected[0]] }),
  ).rejects.toThrow();
  expect(await broker.store.readWorkspace(scope)).toEqual([]);
  await p.decide(scope, decision);
  expect((await broker.store.readWorkspace(scope)).map((v) => v.value)).toEqual(["one", "two"]);
});

test("a detached descendant holding both output pipes cannot delay a timeout", async () => {
  const { store, scope } = await fixture();
  await store.save(scope, { name: "SETTING", description: "", value: "sample" });
  const start = Date.now();
  const result = await execute({
    store,
    scope,
    input: {
      command: node(
        `require("node:child_process").spawn("sleep",["3"],{detached:true,stdio:"inherit"}).unref()`,
      ),
      variables: ["SETTING"],
      timeoutMs: 400,
    },
  });
  expect(result.stopped).toBe("timeout");
  expect(Date.now() - start).toBeLessThan(2200);
});

test("a running generator expires in the queue and MCP status before capture finishes", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const client = new Client({ name: "expiry", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(await broker.endpoint(scope))));
  cleanup.push(() => client.close());
  const p = broker.variableProposals;
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const capture = vi.spyOn(executor, "capture");
  const submit = (name: string) =>
    p.create(
      scope,
      { variables: [{ name, description: "private description" }], command: "printf fixture" },
      new AbortController().signal,
    );
  try {
    const first = await submit("FIRST");
    const deadline = now + 600000;
    now += 1000;
    const second = await submit("SECOND");
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finish!: (value: string) => void;
    const output = new Promise<string>((resolve) => {
      finish = resolve;
    });
    capture.mockImplementationOnce(() => {
      started();
      return output;
    });
    const running = p.generate(scope, first);
    await ready;
    now += 600001;
    const queue = await p.queue(scope);
    expect(queue.entries).toEqual([]);
    expect(queue.expired).toEqual([
      { id: second, expiresAt: deadline + 1000, names: ["SECOND"] },
      { id: first, expiresAt: deadline, names: ["FIRST"] },
    ]);
    const status = JSON.parse(
      toolText(
        await client.callTool({
          name: "project_environment_proposal_status",
          arguments: { proposalId: first },
        }),
      ),
    );
    expect(status).toEqual({ status: "expired", id: first, expiresAt: deadline, names: ["FIRST"] });
    finish("withheld");
    await expect(running).rejects.toThrow("Output withheld");
    expect(await p.queue(scope)).toEqual(queue);
    await expect(p.generate(scope, first)).rejects.toThrow();
    await expect(p.reveal(scope, first, "FIRST")).rejects.toThrow();
    const late = await submit("LATE");
    capture.mockImplementationOnce(async () => {
      now += 600001;
      throw new Error("capture failed");
    });
    await expect(p.generate(scope, late)).rejects.toThrow("Output withheld");
    expect((await p.queue(scope)).expired[0].id).toBe(late);
  } finally {
    capture.mockRestore();
    clock.mockRestore();
  }
});

test("expiry order and eviction follow deadlines even when an older save fails late", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  cleanup.push(() => broker.close());
  const p = broker.variableProposals;
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const save = vi.spyOn(broker.store, "saveProposal");
  const submit = (name: string) =>
    p.create(
      scope,
      { variables: [{ name, description: "", publicValue: "test" }] },
      new AbortController().signal,
    );
  try {
    const first = await submit("FIRST");
    now += 1000;
    const second = await submit("SECOND");
    let intermediate: string[] = [];
    save.mockImplementationOnce(async () => {
      now += 600001;
      intermediate = (await p.queue(scope)).expired.map((e) => e.id);
      throw new Error("late save");
    });
    await expect(
      p.decide(scope, {
        id: first,
        workspaceId: "w",
        scope: "workspace",
        selected: [{ name: "FIRST", description: "", askFirst: true, overwrite: false }],
      }),
    ).rejects.toThrow("late save");
    expect(intermediate).toEqual([second]);
    expect((await p.queue(scope)).expired.map((e) => e.id)).toEqual([second, first]);
    for (let i = 0; i < 255; i++) {
      await submit("NEXT");
      if (i % 8 === 7) now += 601000;
    }
    now += 601000;
    const history = (await p.queue(scope)).expired;
    expect(history).toHaveLength(256);
    expect(history.at(-1)?.id).toBe(second);
    expect(history.some((e) => e.id === first)).toBe(false);
  } finally {
    save.mockRestore();
    clock.mockRestore();
  }
});

test("managed placement keeps the existing Git workspace document and access exceptions", async () => {
  const { directory: home, store } = await fixture();
  const id = "wks_0011223344556677";
  const root = path.join(home, "workspaces", id);
  await mkdir(root, { recursive: true });
  await execFileAsync("git", ["init", "-q", root]);
  const git = await projectScope(root);
  const local = await workspaceScope(git);
  const assigned = await placedScope(
    { id, workspaceDirectory: root, projectId: "example", projectRootPath: root },
    home,
  );
  const shared = { name: "REGION", value: "example", description: "default" };
  await store.save(git, shared);
  await store.save(git, { ...shared, name: "REVIEW", askFirst: true });
  await store.save(local, { ...shared, description: "local" });
  await store.allowAlways(git, ["REVIEW"], () => {});
  const snapshot = await store.accessSnapshot(assigned);
  expect(snapshot.effective.get("REGION")?.description).toBe("local");
  expect(snapshot.effective.get("REVIEW")?.askFirst).toBe(false);
  await store.save(snapshot.workspace, { ...shared, description: "updated" });
  expect((await store.read(local))[0].description).toBe("updated");
  expect((await store.read(git))[0].description).toBe("default");
});

test("a cancellation POST can stop a pending command while all execution slots are busy", async () => {
  const { directory, scope } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const url = await broker.endpoint(scope);
  const workspace = (await workspaceScope(scope)).id;
  const variable = { name: "CHECK", value: "sample", description: "" };
  await broker.store.save(scope, { ...variable, askFirst: true });
  await broker.store.save(scope, { ...variable, name: "AUTO" });
  const post = (message: unknown) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(message),
    });
  const run = (id: number, name: string, command: string) =>
    post({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "project_environment_run", arguments: { command, variables: [name] } },
    });
  const paused = run(42, "CHECK", "echo ran > ran");
  await vi.waitFor(() => expect(broker.approvals.list(workspace)).toHaveLength(1));
  const [entry] = broker.approvals.list(workspace);
  const busy = Array.from({ length: 4 }, (_, i) =>
    run(i, "AUTO", `touch started${i}; while [ ! -f release ]; do sleep 0.05; done`),
  );
  try {
    await vi.waitFor(
      () => Promise.all(busy.map((_, i) => stat(path.join(directory, "started" + i)))),
      { timeout: 4000 },
    );
    expect((await run(99, "AUTO", "false")).status).toBe(429);
    expect(
      (await post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 42 } }))
        .status,
    ).toBe(202);
    expect(await (await paused).text()).toContain("Approval canceled");
    expect(() => broker.approvals.decide(workspace, entry.id, "once")).toThrow();
    await expect(stat(path.join(directory, "ran"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await writeFile(path.join(directory, "release"), "");
    await Promise.all(busy);
  }
});

test("a persisted always grant succeeds even when its command is canceled during persistence", async () => {
  const { scope, store } = await fixture();
  const { CommandApprovals } = await import("./approvals");
  const approvals = new CommandApprovals();
  const workspace = (await workspaceScope(scope)).id;
  await store.save(scope, { name: "CHECK", description: "", value: "sample", askFirst: true });
  await expect(
    execute({ scope, store, approvals, input: { variables: ["CHECK"], command: "true" } }),
  ).rejects.toThrow("approvalId");
  const [request] = approvals.list(workspace);
  const controller = new AbortController();
  const waiting = expect(approvals.wait(request.id, controller.signal)).rejects.toThrow("canceled");
  const persist = store.allowAlways.bind(store);
  vi.spyOn(store, "allowAlways").mockImplementation(async (...args) => {
    const result = await persist(...args);
    controller.abort();
    return result;
  });
  await approvals.always(store, scope, request.id, ["CHECK"]);
  await waiting;
  expect(approvals.empty).toBe(true);
  expect((await store.readEffective(scope)).variables[0].askFirst).toBe(false);
});

test.each(["service", "hook"])(
  "projectless agent uses the %s client across assignment",
  async (mode) => {
    const { directory: home } = await fixture();
    const id = "wks_0123456789abcdef";
    const root = path.join(home, "workspaces", id);
    const repo = path.join(home, "repo");
    await mkdir(root, { recursive: true });
    await mkdir(repo);
    await execFileAsync("git", ["init", "-q", repo]);
    vi.stubEnv("PASEO_HOME", home);
    cleanup.push(async () => {
      vi.unstubAllEnvs();
    });
    const dataDir = path.join(home, "plugin-data", "project-environment");
    const workspace = { id, workspaceDirectory: root, projectId: null, projectRootPath: null };
    const refresh = vi
      .fn<
        () => Promise<
          | typeof workspace
          | { id: string; workspaceDirectory: string; projectId: string; projectRootPath: string }
          | null
        >
      >()
      .mockResolvedValue(workspace);
    const paseo = {
      workspaces: {
        ref: (key: string) => {
          expect(key).toBe(id);
          return { refresh };
        },
      },
    };
    const addHook = vi.fn();
    const handle = vi.fn();
    const subscribe = vi.fn(
      (_listener: (state: { status: "ready"; values: { minutes: string } }) => void) => () => {},
    );
    const close = contribute({
      addHook,
      handle,
      registerSettings: () => ({
        read: async () => ({ status: "ready", values: { minutes: "5" } }),
        subscribe,
      }),
      ...(mode === "service" ? { dataDir, paseo } : {}),
    } as unknown as Parameters<typeof contribute>[0]);
    cleanup.push(close);
    const save = handle.mock.calls.find(([rpc]) => rpc === saveVariable)![1];
    const variable = { name: "LOCAL", description: "local", value: "sample" };
    const caller = { paseo: { workspaces: { ref: () => ({ refresh: async () => workspace }) } } };
    await expect(save({ workspaceId: id, scope: "project", variable }, caller)).rejects.toThrow(
      "Workspace has no project",
    );
    await save({ workspaceId: id, scope: "workspace", variable }, caller);
    const create = addHook.mock.calls.find(([name]) => name === "agent.create.before")![1];
    const { config } = await create(
      { request: { config: { cwd: root } } },
      mode === "hook" ? { paseo } : caller,
    );
    const client = new Client({ name: "hook-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(config.mcpServers.project_environment.url)),
    );
    cleanup.push(() => client.close());
    const propose = async (minutes: number) => {
      const before = Date.now();
      const response = await client.callTool({
        name: "project_environment_propose_variable",
        arguments: { variables: [{ name: "DEMO", description: "Example", publicValue: "demo" }] },
      });
      const { expiresAt } = JSON.parse(toolText(response));
      expect(expiresAt).toBeGreaterThanOrEqual(before + minutes * 60000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + minutes * 60000);
    };
    await propose(5);
    subscribe.mock.calls[0][0]({ status: "ready", values: { minutes: "15" } });
    await propose(15);
    const list = () => client.callTool({ name: "project_environment_list", arguments: {} });
    expect(JSON.parse(toolText(await list())).variables).toEqual([
      { name: "LOCAL", description: "local" },
    ]);
    refresh.mockResolvedValue({ ...workspace, projectId: "project", projectRootPath: repo });
    await save(
      {
        workspaceId: id,
        scope: "project",
        variable: { ...variable, name: "BASE", description: "default" },
      },
      { paseo },
    );
    expect(JSON.parse(toolText(await list())).variables).toEqual([
      { name: "BASE", description: "default" },
      { name: "LOCAL", description: "local" },
    ]);
    refresh.mockResolvedValue(null);
    await expect(list()).rejects.toMatchObject({ code: 500 });
  },
);

test("catalogue terms span a host, project, workspace and variable without leaking sibling matches", () => {
  const variable = { name: "TOKEN", description: "deploy" };
  const projects = [
    {
      scopeId: "scope",
      name: "508 Infra",
      directory: null,
      variables: [variable],
      workspaces: ["Staging", "Production"].map((name) => ({
        id: name,
        name,
        directory: "private-path",
        variables: [variable],
      })),
    },
  ];
  const search = (query: string) => filterVariableCatalogue(projects, query, "Minibox");
  expect(search("508 infra")[0]).toEqual(projects[0]);
  expect(search("mini 508 staging DEPLOY tok")[0]).toMatchObject({
    variables: [],
    workspaces: [{ id: "Staging" }],
  });
  expect(search("production staging")).toEqual([]);
  expect(search("private-path")).toEqual([]);
  expect(search("macbook")).toEqual([]);
});

test("host directory follows pages and returns only workspace labels, paths and normalized repository identity", async () => {
  const list = vi
    .fn()
    .mockResolvedValueOnce({
      entries: [
        {
          id: "first",
          name: "Build",
          projectDisplayName: "Tools",
          workspaceDirectory: "/build",
          gitRuntime: { remoteUrl: "https://example.org/team/tools.git?ignore=1" },
          metadata: { unrelated: true },
        },
      ],
      pageInfo: { nextCursor: "more" },
    })
    .mockResolvedValueOnce({
      entries: [
        { id: "second", name: "Scratch", projectDisplayName: null, workspaceDirectory: "/scratch" },
      ],
      pageInfo: {},
    });
  const entries = await hostWorkspaces({ workspaces: { list } } as unknown as Parameters<
    typeof hostWorkspaces
  >[0]);
  expect(list.mock.calls[1][0].page.cursor).toBe("more");
  expect(entries).toEqual([
    {
      id: "first",
      name: "Build",
      projectDisplayName: "Tools",
      workspaceDirectory: "/build",
      repository: "example.org/team/tools",
    },
    {
      id: "second",
      name: "Scratch",
      projectDisplayName: null,
      workspaceDirectory: "/scratch",
      repository: null,
    },
  ]);
});

test("review settings affect only new pending requests and never extend approved grants", async () => {
  const { scope, directory } = await fixture();
  const workspace = (await workspaceScope(scope)).id;
  const schema = requestSettings.schema;
  let minutes = schema.parse({}).minutes;
  expect(minutes).toBe("10");
  for (const invalid of ["0", "61", "forever", null])
    expect(schema.safeParse({ minutes: invalid }).success).toBe(false);
  const broker = new EnvironmentBroker(path.join(directory, "broker"), undefined, () =>
    requestDeadline(minutes),
  );
  cleanup.push(() => broker.close());
  const variable = { name: "REGION", description: "", value: "test", askFirst: true };
  const input = { variables: ["REGION"], command: "true" };
  const issue = () =>
    expect(() => broker.approvals.authorize(workspace, scope, input, [variable])).toThrow(
      "approvalId",
    );
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const now = Date.now();
    issue();
    minutes = schema.parse({ minutes: "20" }).minutes;
    issue();
    const [first, next] = broker.approvals.list(workspace);
    expect(first.expiresAt).toBe(now + 600000);
    expect(next.expiresAt).toBe(now + 1200000);
    await broker.variableProposals.create(
      scope,
      { variables: [{ name: "NEW", description: "", publicValue: "test" }] },
      new AbortController().signal,
    );
    minutes = "1";
    expect((await broker.variableProposals.list(scope))[0].expiresAt).toBe(now + 1200000);
    broker.approvals.decide(workspace, next.id, "timed");
    expect(next.expiresAt).toBe(now + 600000);
    vi.setSystemTime(now + 600001);
    expect(broker.approvals.list(workspace)).toEqual([]);
    expect(await broker.variableProposals.list(scope)).toHaveLength(1);
    vi.setSystemTime(now + 1200001);
    expect(await broker.variableProposals.list(scope)).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test("host defaults are opt-in per workspace, survive rotation, and never bypass a closer scope", async () => {
  const { store, scope } = await fixture();
  const { scope: other } = await fixture();
  const variable = { name: "SERVICE", value: "test-value", description: "Shared" };
  await store.addHost({ ...variable, askFirst: false });
  const read = async (p = scope) => (await store.readEffective(p)).variables[0];
  expect(await read()).toMatchObject({ askFirst: true });
  expect(await store.catalogue()).toEqual([]);
  await expect(store.addHost(variable)).rejects.toThrow();
  const { CommandApprovals } = await import("./approvals");
  const approvals = new CommandApprovals();
  const input = { variables: ["SERVICE"], command: "true" };
  await expect(execute({ scope, store, approvals, input })).rejects.toThrow("approvalId");
  const [request] = approvals.list((await workspaceScope(scope)).id);
  await approvals.always(store, scope, request.id, ["SERVICE"]);
  expect(await read()).toMatchObject({ askFirst: false });
  expect(await read(other)).toMatchObject({ askFirst: true });
  await store.updateExisting(hostScope, { ...variable, value: "rotated" });
  expect(await read()).toMatchObject({ askFirst: false, value: "rotated" });
  await store.setHostEnabled(scope, "SERVICE", false);
  expect(await read()).toBeUndefined();
  expect(await read(other)).toMatchObject({ askFirst: true });
  await store.save(scope, { ...variable, value: "project" });
  expect((await read()).value).toBe("project");
  const local = await workspaceScope(scope);
  await store.save(local, { ...variable, value: "local" });
  expect((await read()).value).toBe("local");
  await store.remove(local, "SERVICE");
  await store.remove(scope, "SERVICE");
  expect(await read()).toBeUndefined();
  await store.setHostEnabled(scope, "SERVICE", true);
  expect(await read()).toMatchObject({ askFirst: true });
  await store.allowAlways(scope, ["SERVICE"], () => {});
  await store.remove(hostScope, "SERVICE");
  await store.addHost(variable);
  expect(await read()).toMatchObject({ askFirst: true });
  await store.setAccess(hostScope, [{ name: "SERVICE", previous: true, askFirst: false }]);
  expect((await read(other)).askFirst).toBe(false);
  await store.setHostEnabled(other, "SERVICE", false);
  expect(await read(other)).toBeUndefined();
});

test("promotion rechecks source and conflicts, resets grants and preserves protected requests", async () => {
  const { store, scope } = await fixture();
  const other = (await fixture()).scope;
  const local = await workspaceScope(scope);
  const preview = async () => ({ projects: [scope.id], conflicts: ["Two"], unavailable: 0 });
  const name = "SHARED";
  const variable = { name, value: "synthetic", description: "Example" };
  await store.save(local, variable);
  const before = await store.promote(local, name, preview);
  expect(JSON.stringify(before)).not.toContain(variable.value);
  expect(await store.read(hostScope)).toEqual([]);
  await expect(
    store.promote(
      local,
      name,
      async () => ({ ...(await preview()), conflicts: [] }),
      before.revision,
    ),
  ).rejects.toThrow("Preview changed");
  await store.save(local, { ...variable, value: "rotated" });
  await expect(store.promote(local, name, preview, before.revision)).rejects.toThrow(
    "Preview changed",
  );
  const fresh = await store.promote(local, name, preview);
  await store.promote(local, name, preview, fresh.revision);
  expect(await store.read(local)).toEqual([]);
  expect((await store.readEffective(other)).variables[0]).toMatchObject({
    name,
    askFirst: true,
    value: "rotated",
  });
  await store.save(scope, variable);
  const conflict = await store.promote(scope, name, preview);
  expect(conflict.exists).toBe(true);
  expect(conflict.current).toMatchObject({ name, askFirst: true });
  expect(JSON.stringify(conflict)).not.toContain("rotated");
  expect(JSON.stringify(conflict)).not.toContain(variable.value);
  await expect(store.promote(scope, name, preview, conflict.revision)).rejects.toThrow();
  expect(await store.readValue(scope, name)).toBe(variable.value);
  await store.updateExisting(hostScope, { ...variable, value: "other-change" });
  await expect(store.promote(scope, name, preview, conflict.revision, true)).rejects.toThrow(
    "Preview changed",
  );
  expect(await store.readValue(scope, name)).toBe(variable.value);
  expect(await store.readValue(hostScope, name)).toBe("other-change");
  const revised = await store.promote(scope, name, preview);
  await store.promote(scope, name, preview, revised.revision, true);
  expect(await store.read(scope)).toEqual([]);
  expect(await store.read(hostScope)).toMatchObject([
    { name, askFirst: true, value: variable.value },
  ]);
  const protectedVar = {
    ...variable,
    name: "PROTECTED",
    proxyUrl: "https://api.example.org/me",
    requests: [{ id: "status", method: "GET" as const, url: "https://api.example.org/status" }],
  };
  await store.save(scope, protectedVar);
  const move = await store.promote(scope, "PROTECTED", preview);
  await store.promote(scope, "PROTECTED", preview, move.revision);
  await expect(store.readValue(hostScope, "PROTECTED")).rejects.toThrow("IronProxy");
  expect(
    (await store.readEffective(other)).variables.find((v) => v.name === "PROTECTED"),
  ).toMatchObject(protectedVar);
  await expect(
    execute({ scope: other, store, input: { variables: ["PROTECTED"], command: "true" } }),
  ).rejects.toThrow("Shell injection");
  await store.configureProxy(
    hostScope,
    "PROTECTED",
    protectedVar.proxyUrl,
    null,
    protectedVar.requests,
  );
  expect((await store.read(hostScope)).find((v) => v.name === "PROTECTED")?.askFirst).toBe(true);
});

test("host values stay out of agent listings and disabled credentials cannot be used or drafted", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  await broker.start();
  cleanup.push(() => broker.close());
  const client = new Client({ name: "host-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(await broker.endpoint(scope))));
  cleanup.push(() => client.close());
  const name = "TOKEN";
  const value = "synthetic-private";
  await broker.store.addHost({
    name,
    value,
    description: "Example",
    proxyUrl: "https://api.example.org/me",
  });
  const list = async () =>
    toolText(await client.callTool({ name: "project_environment_list", arguments: {} }));
  expect(await list()).toContain(name);
  expect(await list()).not.toContain(value);
  const request = { id: "get_status", method: "GET", url: "https://api.example.org/status" };
  const draft = () =>
    client.callTool({ name: "project_environment_propose_request", arguments: { name, request } });
  expect((await draft()).isError).not.toBe(true);
  expect(broker.proposals(hostScope.id, "host", name)).toEqual([request]);
  await broker.store.setHostEnabled(scope, name, false);
  expect(await list()).not.toContain(name);
  expect((await draft()).isError).toBe(true);
});

test("disabled host protection permits only a reviewed local proposal while still disabled", async () => {
  const { scope, directory } = await fixture();
  const broker = new EnvironmentBroker(path.join(directory, "broker"));
  cleanup.push(() => broker.close());
  const { store, variableProposals: p } = broker;
  const name = "SERVICE";
  await store.addHost({
    name,
    description: "Host",
    value: "fixture",
    proxyUrl: "https://example.org/api",
  });
  await store.setHostEnabled(scope, name, false);
  const create = () =>
    p.create(
      scope,
      { variables: [{ name, description: "Local", publicValue: "local" }] },
      new AbortController().signal,
    );
  const id = await create();
  expect((await p.list(scope))[0].rows[0]).toMatchObject({
    workspace: "new",
    project: "protected",
  });
  const decide = (proposalId: string) =>
    p.decide(scope, {
      id: proposalId,
      workspaceId: "w",
      scope: "workspace",
      selected: [{ name, description: "Local", value: "local", askFirst: true, overwrite: false }],
    });
  await store.setHostEnabled(scope, name, true);
  await expect(decide(id)).rejects.toThrow();
  await store.setHostEnabled(scope, name, false);
  await decide(await create());
  expect(await store.readWorkspace(scope)).toMatchObject([{ name, value: "local" }]);
  await expect(store.readValue(hostScope, name)).rejects.toThrow("IronProxy");
});

test("host RPC previews project conflicts and keeps metadata, approvals and values separate", async () => {
  const { directory: home } = await fixture();
  const root = path.join(home, "app");
  await mkdir(root);
  const project = { projectId: "repo", projectDisplayName: "App", projectRootPath: root };
  const workspace = { ...project, id: "main", workspaceDirectory: root, name: "Main" };
  const paseo = {
    projects: { list: async () => ({ projects: [project] }) },
    workspaces: {
      ref: () => ({ refresh: async () => workspace }),
      list: async () => ({ entries: [workspace], pageInfo: {} }),
    },
  };
  const handle = vi.fn();
  const close = contribute({
    dataDir: path.join(home, "plugin-data", "project-environment"),
    paseo,
    handle,
    addHook: vi.fn(),
    registerSettings: () => ({
      read: async () => ({ status: "ready", values: { minutes: "10" } }),
      subscribe: () => () => {},
    }),
  } as unknown as Parameters<typeof contribute>[0]);
  cleanup.push(close);
  const rpc = (contract: unknown, input: unknown) =>
    handle.mock.calls.find(([c]) => c === contract)![1](input, { paseo });
  const name = "SERVICE";
  const variable = { name, value: "private-host-fixture", description: "Region" };
  const workspaceId = "main";
  await rpc(saveVariable, {
    workspaceId,
    scope: "project",
    variable: { ...variable, value: "project-override" },
  });
  await rpc(saveVariable, { workspaceId, scope: "workspace", variable });
  const source = { kind: "workspace", workspaceId };
  const preview = await rpc(promoteVariable, { source, name });
  expect(preview.conflicts).toEqual(["App"]);
  expect(promoteVariable.output.parse(preview).sourceLabel).toContain("App");
  expect(JSON.stringify(preview)).not.toContain(variable.value);
  await rpc(promoteVariable, { source, name, confirm: preview.revision });
  const result = variableCatalogue.output.parse(await rpc(variableCatalogue, {}));
  expect(result.hostVariables).toEqual([{ name, description: "Region", askFirst: true }]);
  const data = listVariables.output.parse(await rpc(listVariables, { workspaceId }));
  expect(data.workspaceVariables).toEqual([]);
  expect(data.variables).toHaveLength(1);
  expect(data.hostVariables).toEqual(result.hostVariables);
  expect(JSON.stringify(data)).not.toContain(variable.value);
  expect(await rpc(readVariableValue, { target: { kind: "host" }, name })).toEqual({
    value: variable.value,
  });
  await rpc(hostChange, { action: "enable", workspaceId, name, enabled: false });
  expect((await rpc(listVariables, { workspaceId })).disabledHost).toEqual([name]);
  await rpc(saveVariable, { workspaceId, scope: "workspace", variable });
  await rpc(deleteVariable, { target: source, name });
  const projectTarget = {
    kind: "project",
    scopeId: result.projects.find((p) => p.name === "App")!.scopeId,
  };
  expect((await rpc(listVariables, { workspaceId })).workspaceVariables).toEqual([]);
  await rpc(deleteVariable, { target: projectTarget, name });
  const after = await rpc(listVariables, { workspaceId });
  expect(after.variables).toEqual([]);
  expect(after.hostVariables).toEqual(result.hostVariables);
  await rpc(deleteVariable, { target: { kind: "host" }, name });
  expect((await rpc(variableCatalogue, {})).hostVariables).toEqual([]);
});
