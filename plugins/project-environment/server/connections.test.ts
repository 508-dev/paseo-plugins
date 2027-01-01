import { secretChoices } from "../client/secret-choices";
import { discoverDesktopAccounts } from "./connections";
import { accountName as desktopName } from "../shared/vault";
import { test, expect, vi, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Item } from "@1password/sdk";
import { adapter, Connections, type Adapter } from "./connections";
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
    manual: true,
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

test("desktop and service account choose explicit SDK auth and map vault metadata", async () => {
  const createClient = vi.fn(async (_config: unknown) => ({
    vaults: { list: async () => [{ id: "v", title: "Team", notes: "withheld" }] },
  }));
  vi.doMock("@1password/sdk", () => ({
    createClient,
    DesktopAuth: class {
      constructor(readonly accountName: string) {}
    },
  }));
  try {
    const c = { ...config, connected: true, id: crypto.randomUUID() };
    const signal = new AbortController().signal;
    expect(await (await adapter(c, signal)).vaults()).toEqual([{ id: "v", name: "Team" }]);
    await adapter({ ...c, mode: "service", token: "synthetic-only" }, signal);
    expect(createClient.mock.calls[0][0]).toMatchObject({ auth: { accountName: c.account } });
    expect(createClient.mock.calls[1][0]).toMatchObject({ auth: "synthetic-only" });
  } finally {
    vi.doUnmock("@1password/sdk");
  }
});
test("release gate denies write settings and update reviews even with a previously writable connection", async () => {
  const { file, api, root, link, put } = await fixture();
  const gated = new Connections(file, plainDocuments, async () => api);
  await expect(gated.command({ ...config, id: link.connection })).rejects.toThrow();
  const store = new EnvironmentStore(path.join(root, "projects"), plainDocuments, undefined, gated);
  expect(
    (await store.changeVault(hostScope, { ...link, action: "reviewUpdate" })).revision,
  ).toBeUndefined();
  expect(put).not.toHaveBeenCalled();
});
test("sharing, alias changes, approval boundaries and permission loss", async () => {
  const { store, api, workspace, project, entry, link } = await fixture();
  expect(await store.copy(hostScope, workspace, entry.name)).toBe("copied");
  const [local] = await store.read(workspace);
  expect(local.accessId).not.toBe(entry.accessId);
  expect(local.reference).toBe(entry.reference);
  await store.changeVault(workspace, {
    ...link,
    action: "edit",
    alias: "LOCAL",
    previous: true,
    askFirst: true,
  });
  expect((await store.accessSnapshot(project)).effective.get("LOCAL")?.reference).toBe(
    entry.reference,
  );
  api.get = async () => {
    throw new Error("synthetic-only");
  };
  await expect(store.resolve(entry)).rejects.toThrow("1Password");
});
test("creation replaces only the verified local value after confirmation", async () => {
  const { store, api, item, link } = await fixture();
  await store.addHost({ name: "LOCAL", description: "", value: "synthetic-only" });
  const create = vi.fn(async () => {
    item.fields[0].id = "password";
    return item.id;
  });
  api.create = create;
  const args = { name: "LOCAL", target: link.target, vault: "v", connection: link.connection };
  const { revision } = await store.changeVault(hostScope, { ...args, action: "review" });
  expect(create).not.toHaveBeenCalled();
  expect(
    (await store.changeVault(hostScope, { ...args, action: "move", revision: revision! })).status,
  ).toBe("saved");
  expect((await store.read(hostScope)).find((v) => v.name === "LOCAL")).toMatchObject({
    linked: true,
    value: "",
    reference: "op://v/i/password",
  });
});

test("disconnect while a second field is loading blocks the whole command", async () => {
  const { store, manager, project, entry, id } = await fixture();
  await store.save(project, { name: "LOCAL", description: "", value: "fixture" });
  const local = (await store.read(project))[0];
  await store.resolve(entry);
  await manager.command({ action: "disconnect", id });
  await expect(store.recheckLinks(project, [entry, local])).rejects.toThrow("1Password");
});

test("desktop discovery returns only domains and account IDs, manual names can contain spaces", async () => {
  expect(desktopName.parse(" Example Team ")).toBe("Example Team");
  const run = vi.fn(async () =>
    JSON.stringify([
      {
        account_uuid: "demo",
        url: "https://team.1password.com/",
        email: "private@example.test",
        user_uuid: "user",
      },
    ]),
  );
  expect(await discoverDesktopAccounts(run)).toEqual([
    { domain: "team.1password.com", id: "demo" },
  ]);
  expect(run).toHaveBeenCalledWith(
    ["account", "list", "--format=json"],
    "",
    expect.any(AbortSignal),
  );
});

test("composer respects inheritance and only inserts validated names and operation IDs", () => {
  const v = { name: "DEMO_KEY", description: "do not insert", askFirst: true };
  const data = {
    scopeId: "x",
    variables: [v],
    workspaceVariables: [
      {
        ...v,
        proxyUrl: "https://example.com/self",
        requests: [{ id: "list_dns", method: "GET" as const, url: "https://example.com/records" }],
      },
    ],
    hostVariables: [v, { ...v, name: "EXCLUDED" }],
    disabledHost: ["EXCLUDED"],
    allowedDefaults: ["DEMO_KEY"],
  };
  const choices = secretChoices(data, "");
  expect(choices.map((c) => c.scope)).toEqual(["Workspace", "Workspace"]);
  expect(secretChoices(data, "records")[0].text).toBe(
    "Use DEMO_KEY via project_environment_request with operation list_dns. ",
  );
  expect(secretChoices({ ...data, workspaceVariables: [] }, "")).toEqual([
    {
      name: v.name,
      scope: "Project",
      policy: "Automatic",
      destination: "",
      text: "Use DEMO_KEY via project_environment_run. ",
    },
  ]);
  expect(secretChoices({ ...data, workspaceVariables: [v] }, "")[0].policy).toBe("Ask first");
});

test("the composer works without Array.prototype.toSorted and preserves cached input order", () => {
  const variables = [
    { name: "Z_KEY", description: "" },
    { name: "A_KEY", description: "" },
  ];
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
  let names: string[];
  try {
    Reflect.deleteProperty(Array.prototype, "toSorted");
    names = secretChoices(
      {
        scopeId: "fixture",
        variables,
        workspaceVariables: [],
        hostVariables: [],
        disabledHost: [],
        allowedDefaults: [],
      },
      "",
    ).map((option) => option.name);
  } finally {
    // Restore the original descriptor after simulating an older runtime.
    // oxlint-disable-next-line no-extend-native
    if (descriptor) Object.defineProperty(Array.prototype, "toSorted", descriptor);
  }
  expect(names).toEqual(["A_KEY", "Z_KEY"]);
  expect(variables.map((v) => v.name)).toEqual(["Z_KEY", "A_KEY"]);
});
