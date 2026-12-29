import { vi, expect, test, afterEach } from "vitest";
import { mkdtemp, realpath, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { EnvironmentBroker } from "./broker";
import * as proxy from "./ironproxy";
import { OnePassword } from "./vault";
import { reference } from "../shared/vault";
import { CommandApprovals } from "./approvals";
import { execute } from "./execute";
import { EnvironmentStore, projectScope, workspaceScope, hostScope } from "./store";

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { force: true, recursive: true });
});
const name = "VAULT_TEST",
  ref = "op://Demo/Service/password";
const move = { target: { kind: "host" as const }, name, vault: "Demo" };
const link = {
  target: move.target,
  name,
  description: "Synthetic",
  action: "link" as const,
  reference: ref,
};
const item = { id: "b".repeat(26), vault: { id: "a".repeat(26) } };
async function fixture() {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), "op-test-"));
  roots.push(dir);
  const scope = await projectScope(dir);
  const workspace = await workspaceScope(scope);
  const cli = vi.fn(async (args: string[], _input: string) =>
    args[0] === "vault"
      ? JSON.stringify({ ...item.vault, name: "Demo" })
      : args[0] === "read"
        ? "synthetic-one"
        : JSON.stringify(item),
  );
  const store = new EnvironmentStore(dir, undefined, new OnePassword(cli));
  const file = () => readFile(path.join(dir, "host.json"), "utf8");
  return { store, cli, scope, workspace, file };
}

test("only literal field references reach the CLI, errors never relay CLI output", async () => {
  expect(reference.safeParse("op://Dev Team/My Service/OAuth/client_secret").success).toBe(true);
  const cli = vi.fn(async () => {
    throw new Error("private details");
  });
  const adapter = new OnePassword(cli);
  for (const invalid of [
    "op://v/i",
    "op://v/i/a/b/c",
    "op://v/i/key?attr=otp",
    "op://$VAULT/i/key",
    "op://v/i/../key",
    "op://v/i/key\n",
    "--account",
  ]) {
    await expect(adapter.resolve(invalid, new AbortController().signal)).rejects.toThrow(
      "1Password is unavailable",
    );
  }
  expect(cli).not.toHaveBeenCalled();
  await expect(adapter.resolve(ref, new AbortController().signal)).rejects.toThrow(
    /^1Password is unavailable/,
  );
});

test("a linked host default resolves after approval, redacts fresh values and respects overrides", async () => {
  const { store, cli, scope, workspace, file } = await fixture();
  expect(await store.changeVault(hostScope, link)).toEqual({ status: "saved" });
  expect(await file()).not.toContain("synthetic-one");
  expect(await file()).toContain(ref);
  expect(
    (await store.saveMany(hostScope, [{ name, description: "", value: "replacement" }], [name]))
      .status,
  ).toBe("rejected");
  expect(await file()).toContain(ref);
  cli.mockClear();
  const approvals = new CommandApprovals();
  const run = (approvalId?: string) =>
    execute({
      scope,
      store,
      approvals,
      input: { variables: [name], command: 'printf %s "$VAULT_TEST"', approvalId },
    });
  await expect(store.readValue(hostScope, name)).rejects.toThrow();
  await expect(run()).rejects.toThrow("approvalId");
  const [request] = approvals.list(workspace.id);
  expect(JSON.stringify(request)).not.toContain(ref);
  expect(cli).not.toHaveBeenCalled();
  approvals.decide(workspace.id, request.id, "timed");
  expect((await run(request.id)).output).toBe("[REDACTED]");
  cli.mockResolvedValueOnce("synthetic-two");
  expect((await run(request.id)).output).toBe("[REDACTED]");
  expect(cli).toHaveBeenCalledTimes(2);
  expect(await file()).not.toContain("synthetic-two");
  await store.save(workspace, { name, description: "override", value: "local" });
  await run();
  expect(cli).toHaveBeenCalledTimes(2);
  await store.remove(workspace, name);
  await store.configureProxy(hostScope, name, null, "https://example.com/read");
  await expect(run()).rejects.toThrow("Shell injection is disabled");
  const [protectedLink] = (await store.readEffective(scope)).variables;
  expect(protectedLink.proxyUrl).toBe("https://example.com/read");
  expect(cli).toHaveBeenCalledTimes(2);
  expect(await store.resolve(protectedLink)).toBe("synthetic-one");
  expect(await file()).not.toContain("synthetic-one");
});

test("migration requires an exact one-time review, uses stdin and verifies the new field", async () => {
  const { store, cli, file } = await fixture();
  await store.addHost({ name, value: "old", description: "Example" });
  const review = async () =>
    (await store.changeVault(hostScope, { ...move, action: "review" })).revision!;
  const confirm = (revision: string) =>
    store.changeVault(hostScope, { ...move, action: "move", revision });
  const stale = await review();
  await store.updateExisting(hostScope, { name, value: "synthetic-one", description: "Example" });
  expect((await confirm(stale)).status).toBe("conflict");
  const revision = await review();
  expect(cli.mock.calls.map((c) => c[0][0])).toEqual(["vault", "vault"]);
  cli.mockClear();
  expect((await confirm(revision)).status).toBe("saved");
  expect((await confirm(revision)).status).toBe("conflict");
  expect(cli).toHaveBeenCalledTimes(2);
  expect(cli.mock.calls[0][0]).toEqual([
    "item",
    "create",
    "-",
    "--format=json",
    "--vault=" + item.vault.id,
  ]);
  expect(JSON.parse(cli.mock.calls[0][1]).fields[0].value).toBe("synthetic-one");
  expect(cli.mock.calls[1][0]).toEqual([
    "read",
    "--no-newline",
    "op://" + item.vault.id + "/" + item.id + "/password",
  ]);
  expect(await file()).not.toContain("synthetic-one");
  expect((await store.read(hostScope))[0]).toMatchObject({
    linked: true,
    askFirst: true,
    description: "Example",
  });
  await expect(
    store.updateExisting(hostScope, { name, description: "", value: "new" }),
  ).rejects.toThrow();
});

test("failed readback leaves the local protected value and route intact", async () => {
  const { store, cli, file } = await fixture();
  await store.addHost({
    name,
    description: "Demo",
    value: "original",
    proxyUrl: "https://example.com/read",
  });
  const prior = await file();
  const review = await store.changeVault(hostScope, { ...move, action: "review" });
  const confirm = { ...move, action: "move" as const, revision: review.revision! };
  cli.mockClear();
  expect((await store.changeVault(hostScope, confirm)).status).toBe("uncertain");
  expect(await file()).toBe(prior);
  expect((await store.changeVault(hostScope, confirm)).status).toBe("conflict");
  expect(cli).toHaveBeenCalledTimes(2);
});

test("a policy change while the vault is unlocking cancels command injection", async () => {
  const { store, scope, cli } = await fixture();
  await store.changeVault(hostScope, link);
  await store.changeVault(hostScope, {
    action: "edit",
    target: move.target,
    name,
    description: "",
    previous: true,
    askFirst: false,
  });
  cli.mockImplementationOnce(async () => {
    await store.configureProxy(hostScope, name, null, "https://example.com/read");
    return "synthetic-two";
  });
  await expect(
    execute({ scope, store, input: { command: "true", variables: [name] } }),
  ).rejects.toThrow("changed during lookup");
});

test("MCP metadata and denied operations do not fetch a protected field", async () => {
  const { scope } = await fixture();
  const read = vi.spyOn(OnePassword.prototype, "resolve").mockResolvedValue("synthetic-only");
  vi.spyOn(OnePassword.prototype, "available").mockResolvedValue(true);
  const send = vi.spyOn(proxy, "proxyRequest").mockResolvedValue({ status: 200, body: "ok" });
  const broker = new EnvironmentBroker(path.join(scope.cwd, "data"));
  const client = new Client({ name: "vault-fixture", version: "1" });
  try {
    await broker.start();
    Object.assign(broker.store, { vault: new OnePassword() });
    await broker.store.changeVault(hostScope, link);
    await broker.store.configureProxy(hostScope, name, null, "https://example.com/status");
    read.mockClear();
    await client.connect(new StreamableHTTPClientTransport(new URL(await broker.endpoint(scope))));
    const listed = JSON.stringify(
      await client.callTool({ name: "project_environment_list", arguments: {} }),
    );
    expect(listed).toContain("ironproxy");
    expect(listed).not.toContain(ref);
    const call = (operation: string) =>
      client.callTool({ name: "project_environment_request", arguments: { name, operation } });
    expect((await call("not-approved")).isError).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect((await call("default")).isError).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1]).toBe("synthetic-only");
  } finally {
    await client.close();
    await broker.close();
    vi.restoreAllMocks();
  }
});
test("expired reviews cannot write to a vault", async () => {
  const { store, cli } = await fixture();
  await store.addHost({ name, value: "sample", description: "" });
  const { revision } = await store.changeVault(hostScope, { ...move, action: "review" });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 121000);
  try {
    expect(
      (await store.changeVault(hostScope, { ...move, action: "move", revision: revision! })).status,
    ).toBe("conflict");
    expect(cli).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});
