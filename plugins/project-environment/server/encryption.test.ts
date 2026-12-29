import { Connections } from "./connections";
import contribute from "../index.server";
import { storageChange, storageStatus } from "../shared/security";
import { requestNotices } from "./notifications";
import { afterEach, expect, test, vi } from "vitest";
import {
  mkdir,
  chmod,
  symlink,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { directoryId } from "./store";
import { EncryptedDocuments } from "./encryption";
import { HostKeys, userHelper, type KeyProvider } from "./key-provider";
import { EnvironmentBroker } from "./broker";
import { EnvironmentStore, hostScope, projectScope, workspaceScope } from "./store";
import { SavedVariableEditor } from "../client/saved-variable-editor";
import type { Provider } from "../shared/security";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).toReversed()) await fn();
});
async function root() {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), "environment-qa-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
class TestKeys implements KeyProvider {
  secret = randomBytes(32);
  missing = false;
  async available(): Promise<Provider[]> {
    return ["systemd", "keychain"];
  }
  async key() {
    if (this.missing) throw new Error("missing");
    return Buffer.from(this.secret);
  }
}
async function sample() {
  const dir = await root();
  const keys = new TestKeys();
  const file = path.join(dir, "broker.json");
  const broker = { port: 42, token: randomBytes(16).toString("hex") };
  await writeFile(file, JSON.stringify(broker));
  const open = async (fail?: string) => {
    const docs = new EncryptedDocuments(
      dir,
      (v) => !!v,
      keys,
      (stage) => {
        if (stage === fail) throw new Error("interrupted");
      },
    );
    cleanup.push(async () => docs.close());
    await docs.initialize();
    return docs;
  };
  const value = randomBytes(16).toString("hex");
  const scope = await projectScope(dir);
  const docs = await open();
  const store = new EnvironmentStore(path.join(dir, "projects"), docs);
  await store.addHost({ name: "EXAMPLE", description: "Private description", value });
  await store.save(scope, { name: "BASE", description: "Project", value, askFirst: true });
  return { dir, keys, file, broker, open, docs, value, store, scope };
}
test.each(["snapshot", "journal", "replace", "verify", "activate"])(
  "restart after interruption at %s",
  async (stage) => {
    const { open, broker, file, scope, dir, value } = await sample();
    const docs = await open(stage);
    const recovery = await docs.prepare("systemd");
    await expect(docs.confirm(recovery)).rejects.toThrow("interrupted");
    const next = await open();
    if (stage === "snapshot") {
      expect(next.encrypted).toBe(false);
      await next.confirm(await next.prepare("systemd"));
    }
    expect((await next.status()).status).toBe("encrypted");
    expect(await next.read(file)).toEqual(broker);
    expect(
      await new EnvironmentStore(path.join(dir, "projects"), next).readValue(scope, "BASE"),
    ).toBe(value);
  },
);
test("stale review, wrong recovery, rotation and missing keys never replace data", async () => {
  const { store, scope, docs, open, keys, file, broker } = await sample();
  const first = await docs.prepare("systemd");
  await expect(docs.confirm(randomBytes(32).toString("hex"))).rejects.toThrow();
  await store.save(scope, { name: "CHANGED", value: "different", description: "" });
  expect(await docs.confirm(first)).toBe(false);
  const recovery = await docs.prepare("systemd");
  await docs.confirm(recovery);
  const before = await readFile(file);
  await docs.rewrap("keychain");
  expect(await readFile(file)).toEqual(before);
  keys.missing = true;
  const locked = await open();
  expect(locked.locked).toBe(true);
  await expect(locked.read(file)).rejects.toThrow();
  await expect(locked.write(file, {})).rejects.toThrow();
  await expect(locked.unlock(first, true)).rejects.toThrow();
  await locked.unlock(recovery, true);
  expect(await locked.read(file)).toEqual(broker);
  expect(await readFile(file)).toEqual(before);
});
test("scope binding, fresh nonces, tampering and missing header fail closed", async () => {
  const { docs, open, file, broker, dir } = await sample();
  await docs.confirm(await docs.prepare("systemd"));
  const original = await readFile(file);
  await docs.write(file, broker);
  expect((await readFile(file)).equals(original)).toBe(false);
  const host = path.join(dir, "projects/host.json");
  await writeFile(host, original);
  await expect(docs.read(host)).rejects.toThrow("authenticate");
  const change = JSON.parse(original.toString());
  change.tag = randomBytes(16).toString("base64");
  await writeFile(file, JSON.stringify(change));
  await expect(docs.read(file)).rejects.toThrow("authenticate");
  await rm(path.join(dir, "security.json"));
  await expect(open()).rejects.toThrow("Missing storage header");
});
test("user Keychain helper rejects foreign owners, loose permissions and links", async () => {
  if (!process.getuid) return;
  const home = await root(),
    uid = process.getuid();
  const dir = path.join(home, ".paseo-environment-keychain"),
    file = path.join(dir, "paseo-environment-key");
  await mkdir(dir, { mode: 0o700 });
  await writeFile(file, "test", { mode: 0o700 });
  expect(await userHelper(home, uid)).toBe(file);
  await expect(userHelper(home, uid + 1)).rejects.toThrow();
  await chmod(dir, 0o755);
  await expect(userHelper(home, uid)).rejects.toThrow();
  await chmod(dir, 0o700);
  await chmod(file, 0o777);
  await expect(userHelper(home, uid)).rejects.toThrow();
  await rm(file);
  await symlink("/bin/sh", file);
  await expect(userHelper(home, uid)).rejects.toThrow();
});
test("sealed host keys survive restart and fail closed when the credential changes", async () => {
  const dir = await root();
  const keys: KeyProvider = {
    available: async () => ["systemd-user", "passphrase"],
    sealUserKey: async (id) => "sealed-" + id,
    key: async (kind, id, create, pass, sealed) => {
      if (kind === "systemd-user" && !create && sealed !== "sealed-" + id)
        throw new Error("invalid blob");
      return Buffer.alloc(32, 42);
    },
  };
  const open = async () => {
    const docs = new EncryptedDocuments(dir, () => true, keys);
    cleanup.push(async () => docs.close());
    await docs.initialize();
    return docs;
  };
  const first = await open();
  await first.write(path.join(dir, "broker.json"), { port: 42 });
  const recovery = await first.prepare("systemd-user");
  await first.confirm(recovery);
  first.close();
  const next = await open();
  expect(next.locked).toBe(false);
  next.close();
  const file = path.join(dir, "security.json");
  const header = JSON.parse(await readFile(file, "utf8"));
  expect(header.sealed).toBe("sealed-" + header.keyId);
  await writeFile(file, JSON.stringify({ ...header, sealed: "broken" }));
  const broken = await open();
  expect(broken.locked).toBe(true);
  await broken.unlock(recovery, true);
  await broken.rewrap("passphrase", "synthetic passphrase");
  expect(JSON.parse(await readFile(file, "utf8")).sealed).toBeUndefined();
});
test("temporary provider buffers are cleared after setup and automatic unlock", async () => {
  const dir = await root();
  const keys = new TestKeys();
  const key = vi.spyOn(keys, "key");
  const docs = new EncryptedDocuments(dir, () => true, keys);
  await docs.initialize();
  await docs.write(path.join(dir, "broker.json"), { port: 42 });
  await docs.confirm(await docs.prepare("systemd"));
  docs.close();
  const restart = new EncryptedDocuments(dir, () => true, keys);
  await restart.initialize();
  expect(restart.locked).toBe(false);
  expect(key).toHaveBeenCalledTimes(3);
  for (const result of key.mock.results)
    expect((await result.value).every((byte: number) => byte === 0)).toBe(true);
  restart.close();
});
test("real passphrase migration keeps URLs, grants, overrides, exclusions and protected routes", async () => {
  const dir = await root();
  const start = async () => {
    const b = new EnvironmentBroker(dir);
    cleanup.push(() => b.close());
    await b.start();
    return b;
  };
  const b = await start();
  const project = await projectScope(dir);
  const local = await workspaceScope(project);
  const url = await b.endpoint(project);
  const value = randomBytes(18).toString("hex");
  const item = { value, description: "Fixture private note" };
  await b.store.addHost({ ...item, name: "DISABLED" });
  await b.store.setHostEnabled(project, "DISABLED", false);
  await b.store.save(project, { ...item, name: "TOKEN", askFirst: true });
  await b.store.allowAlways(project, ["TOKEN"], () => {});
  await b.store.save(local, { ...item, name: "PROTECTED", proxyUrl: "https://example.org/api" });
  const snapshot = await b.store.accessSnapshot(project);
  const catalogue = await b.store.catalogue();
  const pass = randomBytes(24).toString("hex");
  const recovery = await b.documents.prepare("passphrase", pass);
  expect(await b.documents.confirm(recovery)).toBe(true);
  await b.close();
  const restarted = await start();
  expect(restarted.running).toBe(false);
  await expect(restarted.documents.unlock("not the correct passphrase", false)).rejects.toThrow();
  await restarted.documents.unlock(pass, false);
  await restarted.start();
  expect((await restarted.endpoint(project)) === url).toBe(true);
  expect(await restarted.store.accessSnapshot(project)).toEqual(snapshot);
  expect(await restarted.store.catalogue()).toEqual(catalogue);
  for (const file of await readdir(dir, { recursive: true })) {
    const full = path.join(dir, file);
    const info = await stat(full);
    if (!info.isFile()) continue;
    expect(info.mode & 0o777).toBe(0o600);
    const raw = await readFile(full, "utf8");
    for (const canary of [
      value,
      pass,
      recovery,
      url.split("/").at(-1)!,
      item.description,
      "PROTECTED",
      "example.org",
      project.cwd,
    ])
      expect(raw.includes(canary)).toBe(false);
  }
}, 20000);
test("passphrases must be supplied explicitly", async () => {
  await expect(new HostKeys().key("passphrase", "test", false)).rejects.toThrow();
});
test("edit allows a policy-only change and rejects stale or protected access changes", async () => {
  const { store, scope } = await sample();
  const editor = new SavedVariableEditor("BASE", {
    save: (v, a) => store.updateExisting(scope, v, a),
  });
  const read = () => store.readValue(scope, "BASE");
  await editor.beginEdit("Project", read, true);
  editor.setAccess(false);
  expect(editor.getState().canSave).toBe(true);
  editor.cancel();
  expect((await store.read(scope))[0].askFirst).toBe(true);
  await editor.beginEdit("Project", read, true);
  editor.setAccess(false);
  await editor.save();
  expect((await store.read(scope))[0].askFirst).toBe(false);
  const item = (await store.read(scope))[0];
  await expect(
    store.updateExisting(scope, item, { previous: true, askFirst: false, only: true }),
  ).rejects.toThrow();
  await store.configureProxy(scope, item.name, null, "https://example.org/read");
  await expect(
    store.updateExisting(scope, item, { previous: false, askFirst: true, only: true }),
  ).rejects.toThrow();
  expect((await store.read(hostScope)).length).toBe(1);
});

test("notification tests report routing results without replacing the last approval result", async () => {
  const id = "wks_abcdef0123456789";
  const list = vi.fn(async () => ({
    entries: [{ id, workspaceDirectory: "/example" }],
    pageInfo: {},
  }));
  const send = vi.fn(async () => ({ status: "sent" }));
  const notify = requestNotices({ send }, { workspaces: { list } } as unknown as Parameters<
    typeof requestNotices
  >[1]);
  expect(await notify.check(false)).toEqual({ status: null });
  expect(send).not.toHaveBeenCalled();
  notify(directoryId("/example"), "command");
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        open: { type: "screen", screenId: "variables", params: { reviewWorkspace: id } },
      }),
    ),
  );
  for (const status of ["suppressed", "rate_limited", "deduplicated", "sent"]) {
    send.mockResolvedValueOnce({ status });
    expect(await notify.check(true)).toEqual({ status });
  }
  send.mockRejectedValueOnce(new Error("private error"));
  expect(await notify.check(true)).toEqual({ status: "failed" });
  expect(await notify.check(false)).toEqual({ status: "sent" });
  expect(await requestNotices().check(true)).toEqual({ status: "unsupported" });
  list.mockResolvedValueOnce({
    entries: [
      { id, workspaceDirectory: "/example" },
      { id: "other", workspaceDirectory: "/example" },
    ],
    pageInfo: {},
  });
  notify(directoryId("/example"), "variable");
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(7));
  expect(send.mock.calls.at(-1)).toEqual([
    expect.not.objectContaining({ open: expect.anything() }),
  ]);
});
test("custom approvals and proposals send only generic notices, even if delivery fails", async () => {
  const dir = await root();
  const send = vi.fn(async () => {
    throw new Error("offline");
  });
  const b = new EnvironmentBroker(
    path.join(dir, "fixture"),
    undefined,
    undefined,
    requestNotices({ send }),
  );
  cleanup.push(() => b.close());
  const scope = await projectScope(dir);
  const workspace = (await workspaceScope(scope)).id;
  const secret = {
    name: "PRIVATE_TOKEN",
    value: "private-fixture",
    description: "private-description",
    askFirst: true,
  };
  const command = "private-command";
  expect(() =>
    b.approvals.authorize(workspace, scope, { variables: [secret.name], command }, [secret]),
  ).toThrow("approvalId");
  const id = await b.variableProposals.create(
    scope,
    { variables: [{ name: secret.name, description: secret.description, publicValue: "sample" }] },
    new AbortController().signal,
  );
  expect(send).toHaveBeenCalledTimes(2);
  const payload = JSON.stringify(send.mock.calls);
  for (const text of [
    id,
    b.approvals.list(workspace)[0].id,
    secret.name,
    secret.value,
    secret.description,
    dir,
    command,
  ])
    expect(payload.includes(text)).toBe(false);
});
test("settings RPC requires review, rejects invalid recovery and keeps agent hooks usable when locked", async () => {
  const dir = await root();
  const open = () => {
    const handle = vi.fn(),
      addHook = vi.fn();
    const stop = contribute({
      dataDir: dir,
      handle,
      addHook,
      registerSettings: () => ({
        read: async () => ({ status: "ready", values: { minutes: "20" } }),
        subscribe: () => () => {},
      }),
    } as unknown as Parameters<typeof contribute>[0]);
    const rpc = (contract: unknown, input: unknown = {}) =>
      handle.mock.calls.find(([c]) => c === contract)![1](input, {});
    const create = addHook.mock.calls.find(([name]) => name === "agent.create.before")![1];
    return { rpc, stop, create };
  };
  const first = open();
  const pass = randomBytes(32).toString("hex");
  expect(await first.rpc(storageStatus)).toMatchObject({ status: "plaintext", variables: 0 });
  const { recovery } = await first.rpc(storageChange, {
    action: "prepare",
    provider: "passphrase",
    passphrase: pass,
  });
  expect((await first.rpc(storageChange, { action: "confirm", recovery: "wrong" })).error).toBe(
    "failed",
  );
  expect((await first.rpc(storageStatus)).status).toBe("plaintext");
  await first.rpc(storageChange, { action: "confirm", recovery });
  expect((await first.rpc(storageStatus)).status).toBe("encrypted");
  await first.stop();
  const next = open();
  cleanup.push(next.stop);
  const request = { config: { cwd: dir } };
  expect(await next.create({ request }, { paseo: {} })).toBe(request);
  expect((await next.rpc(storageStatus)).status).toBe("locked");
  await next.rpc(storageChange, { action: "unlock", recovery: true, secret: recovery });
  expect((await next.rpc(storageStatus)).status).toBe("encrypted");
  expect(
    !!(await next.create({ request }, { paseo: {} })).config.mcpServers.project_environment,
  ).toBe(true);
}, 20000);

const fake = async () => ({
  vaults: async () => [{ id: "demo", name: "Demo" }],
  items: async () => [],
  get: async () => {
    throw new Error();
  },
});
test("connection metadata migrates with the store, tokens are encrypted and withheld across restart", async () => {
  const { dir, docs, open, value } = await sample();
  const file = path.join(dir, "connections.json");
  const manager = new Connections(file, docs, fake);
  const desktop = {
    action: "connect",
    name: "Desktop",
    mode: "desktop",
    account: "demo",
    permission: "read",
  } as const;
  const service = { ...desktop, name: "Service", mode: "service" as const, token: value };
  await manager.command(desktop);
  await expect(manager.command(service)).rejects.toThrow();
  expect(await docs.confirm(await docs.prepare("systemd"))).toBe(true);
  const response = await manager.command(service);
  expect(JSON.stringify(response)).not.toContain(value);
  const raw = await readFile(file, "utf8");
  expect(raw).not.toContain(value);
  expect(raw).not.toContain("Desktop");
  const reopened = await open();
  const next = new Connections(file, reopened, fake);
  expect((await next.command({ action: "list" })).connections).toHaveLength(2);
  await next.command({ action: "disconnect", id: response.connections[1].id });
  expect(JSON.stringify(await reopened.read(file))).not.toContain(value);
});
