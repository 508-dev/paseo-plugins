import { test, expect, vi, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Item } from "@1password/sdk";
import { Connections, type Adapter } from "./connections";
import { plainDocuments } from "./documents";
import { EnvironmentStore, hostScope, projectScope, workspaceScope } from "./store";
import { VariableProposals } from "./proposals";
const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});
const config = {
  action: "connect",
  mode: "desktop",
  name: "Demo",
  account: "acct",
  permission: "update",
} as const;
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "op-fixture-"));
  roots.push(root);
  const project = await projectScope(root);
  const workspace = await workspaceScope(project);
  const item = {
    id: "i",
    vaultId: "v",
    sections: [],
    title: "Service",
    version: 1,
    fields: [
      { id: "f", fieldType: "Concealed", title: "Token", value: "synthetic-only" },
      { id: "other", fieldType: "Text", title: "User", value: "other" },
    ],
  } as unknown as Item;
  const put = vi.fn(async (next: Item) => Object.assign(item, next, { version: item.version + 1 }));
  const api: Adapter = {
    vaults: async () => [{ id: "v", name: "Demo" }],
    items: async () => [{ id: item.id, name: item.title }],
    get: async () => structuredClone(item),
    put,
  };
  const file = path.join(root, "connections.json");
  const manager = new Connections(file, plainDocuments, async () => api, true);
  const store = new EnvironmentStore(
    path.join(root, "projects"),
    plainDocuments,
    undefined,
    manager,
  );
  const {
    connections: [{ id }],
  } = await manager.command(config);
  const link = {
    action: "link",
    target: { kind: "host" },
    name: "API_TOKEN",
    description: "",
    connection: id,
    reference: "op://Demo/Service/Token",
  } as const;
  await store.changeVault(hostScope, link);
  const [entry] = await store.read(hostScope);
  return { file, manager, store, api, item, id, entry, link, put, project, workspace, root };
}
test("picker and local files exclude values, references survive renames and rotation, disconnect fails closed", async () => {
  const { manager, store, item, id, entry, file, root } = await fixture();
  const response = await manager.command({ action: "browse", id, vault: "v", item: "i" });
  expect(
    JSON.stringify([
      response,
      await readFile(file, "utf8"),
      await readFile(path.join(root, "projects", "host.json"), "utf8"),
    ]),
  ).not.toContain("synthetic-only");
  expect(entry.reference).toBe("op://v/i/f");
  item.title = "Renamed";
  item.fields[0].title = "Different";
  item.fields[0].value = "rotated";
  expect(await store.resolve(entry)).toBe("rotated");
  expect((await store.read(hostScope))[0].accessId).toBe(entry.accessId);
  await manager.command({ action: "disconnect", id });
  await expect(store.resolve(entry)).rejects.toThrow("1Password");
  await expect(
    manager.command({ ...config, mode: "service", token: "synthetic-only" }),
  ).rejects.toThrow();
  await expect(manager.command({ ...config, id, account: "another" })).rejects.toThrow();
});
test("no silent rebinding, ambiguous manual links rejected and repaired identity resets approval", async () => {
  const { store, entry, item, link, project, workspace } = await fixture();
  await store.changeVault(workspace, { ...link, target: { kind: "workspace", workspaceId: "w" } });
  const local = (await store.read(workspace))[0];
  item.vaultId = "elsewhere";
  await expect(store.resolve(entry)).rejects.toThrow();
  item.vaultId = "v";
  item.fields[0].id = "replaced";
  await expect(
    store.resolve((await store.accessSnapshot(project)).effective.get(entry.name)!),
  ).rejects.toThrow();
  item.fields[1].title = "Token";
  await expect(store.changeVault(workspace, { ...link, action: "preview" })).rejects.toThrow();
  const { revision, reference } = await store.changeVault(workspace, {
    ...link,
    action: "preview",
    reference: "op://v/i/replaced",
  });
  await store.changeVault(workspace, {
    ...link,
    action: "repair",
    reference: reference!,
    revision: revision!,
  });
  expect((await store.read(workspace))[0].accessId).not.toEqual(local.accessId);
});
test("reviews bind version and can be consumed only once even on uncertain writes", async () => {
  const { store, link, item, put } = await fixture();
  const review = async () =>
    (await store.changeVault(hostScope, { ...link, action: "reviewUpdate" })).revision!;
  const replace = async (revision: string) =>
    (await store.changeVault(hostScope, { ...link, action: "update", revision, value: "rotated" }))
      .status;
  const stale = await review();
  item.version++;
  expect(await replace(stale)).toBe("conflict");
  expect(put).not.toHaveBeenCalled();
  expect(await replace(await review())).toBe("saved");
  expect(item.fields.map((f) => f.value)).toEqual(["rotated", "other"]);
  put.mockRejectedValueOnce(new Error("synthetic-only"));
  const ticket = await review();
  expect(await replace(ticket)).toBe("uncertain");
  expect(await replace(ticket)).toBe("conflict");
  expect(put).toHaveBeenCalledTimes(2);
});
test("agent can only propose, owner must review the linked field before mutation", async () => {
  const { store, project, link, put } = await fixture();
  const queue = new VariableProposals(store);
  try {
    const proposalId = await queue.create(
      project,
      { vaultUpdate: true, variables: [{ name: link.name, description: "", randomBytes: 24 }] },
      new AbortController().signal,
    );
    const args = {
      target: { kind: "workspace" as const, workspaceId: "w" },
      name: link.name,
      proposalId,
    };
    const { revision } = await queue.rotate(project, { ...args, action: "reviewUpdate" });
    expect(put).not.toHaveBeenCalled();
    expect(
      (await queue.rotate(project, { ...args, action: "update", revision: revision! })).status,
    ).toBe("saved");
    expect(put).toHaveBeenCalledOnce();
    expect(await queue.list(project)).toHaveLength(0);
  } finally {
    queue.close();
  }
});
