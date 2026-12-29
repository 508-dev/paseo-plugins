import { randomUUID } from "node:crypto";
import type { Item } from "@1password/sdk";
import { z } from "zod";
import { connectionInfo, connections, identifier, reference, type Option } from "../shared/vault";
import { variableInput } from "../shared/environment";
import type { Documents } from "./documents";
import { cli, VaultError } from "./vault";

const stored = connectionInfo.extend({ token: z.string().min(1).optional() }).strict();
type Stored = z.infer<typeof stored>;
export const connectionFile = z.array(stored).max(64);
type Command = z.infer<typeof connections.input>;
// The CLI also returns email and user identifiers. Keep those out of RPC responses.
export async function discoverDesktopAccounts(run = cli) {
  const data = JSON.parse(
    await run(["account", "list", "--format=json"], "", AbortSignal.timeout(5000)),
  );
  return z
    .array(z.object({ account_uuid: identifier, url: z.string() }))
    .parse(data)
    .map(({ account_uuid: id, url }) => ({
      id,
      domain: new URL(url.includes("://") ? url : "https://" + url).hostname,
    }));
}
export interface Adapter {
  vaults(): Promise<Option[]>;
  items(vault: string): Promise<Option[]>;
  get(
    vault: string,
    item: string,
  ): Promise<Pick<Item, "id" | "vaultId" | "title" | "fields" | "version" | "sections">>;
  create?(vault: string, name: string, value: string): Promise<string>;
  put?(item: Item): Promise<Item>;
}
export async function adapter(c: Stored, signal: AbortSignal): Promise<Adapter> {
  if (c.mode === "cli") {
    const run = async (...args: string[]) =>
      JSON.parse(await cli(["--format=json", "--account=" + c.account, ...args], "", signal));
    const id = identifier;
    return {
      vaults: async () =>
        z.array(z.object({ id, name: z.string() })).parse(await run("vault", "list")),
      items: async (v) =>
        z
          .array(z.object({ id, title: z.string() }))
          .parse(await run("item", "list", "--vault=" + v))
          .map(({ id: key, title }) => ({ id: key, name: title })),
      async get(v, i) {
        const item = z
          .object({
            id,
            vault: z.object({ id }),
            version: z.number(),
            title: z.string(),
            sections: z.array(z.object({ id, label: z.string() })).default([]),
            fields: z.array(
              z.object({
                id: z.string(),
                label: z.string().optional(),
                value: z.string().optional(),
                type: z.string(),
                section: z.object({ id }).optional(),
              }),
            ),
          })
          .parse(await run("item", "get", "--vault=" + v, "--", i));
        return {
          id: item.id,
          vaultId: item.vault.id,
          title: item.title,
          version: item.version,
          sections: item.sections.map((s) => ({ id: s.id, title: s.label })),
          fields: item.fields
            .filter((f) => ["STRING", "CONCEALED", "EMAIL", "URL"].includes(f.type))
            .map((f) => ({
              id: f.id,
              title: f.label ?? f.id,
              sectionId: f.section?.id,
              value: f.value ?? "",
              fieldType: "Text" as Item["fields"][number]["fieldType"],
            })),
        };
      },
    };
  }
  const sdk = await import("@1password/sdk");
  const client = await sdk.createClient({
    auth: c.mode === "desktop" ? new sdk.DesktopAuth(c.account) : c.token!,
    integrationName: "Project Environment",
    integrationVersion: "0.2.1",
  });
  return {
    vaults: async () =>
      (await client.vaults.list()).map(({ id: key, title }) => ({ id: key, name: title })),
    items: async (v) =>
      (await client.items.list(v)).map(({ id: key, title }) => ({ id: key, name: title })),
    get: (v, i) => client.items.get(v, i),
    put: (item) => client.items.put(item),
    create: async (v, title, value) =>
      (
        await client.items.create({
          category: sdk.ItemCategory.Password,
          vaultId: v,
          title,
          fields: [
            { id: "password", fieldType: sdk.ItemFieldType.Concealed, title: "password", value },
          ],
        })
      ).id,
  };
}
function only<T>(matches: T[]): T {
  if (matches.length !== 1) throw new VaultError();
  return matches[0]!;
}
function match(list: Option[], input: string, manual: boolean) {
  return only(list.filter((o) => o.id === input || (manual && o.name === input)));
}
function fields(item: Awaited<ReturnType<Adapter["get"]>>) {
  return item.fields.filter(
    (f) =>
      identifier.safeParse(f.id).success &&
      (!f.sectionId || identifier.safeParse(f.sectionId).success) &&
      ["Text", "Concealed", "Email", "Url"].includes(f.fieldType),
  );
}
export class Connections {
  constructor(
    private file: string,
    private docs: Documents & { readonly encrypted?: boolean },
    private open = adapter,
    // Release gate until a dedicated, authorized synthetic vault passes write verification.
    readonly writes = false,
  ) {}
  private async load() {
    const rows = connectionFile.parse((await this.docs.read(this.file)) ?? []);
    if (!this.docs.encrypted && rows.some((c) => c.token)) throw new VaultError();
    return rows;
  }
  async checkConnected(links: { connection?: string; account?: string }[]) {
    const rows = await this.load();
    if (
      links.some(
        (link) =>
          !rows.some((c) => c.connected && c.id === link.connection && c.account === link.account),
      )
    )
      throw new VaultError();
  }
  async session(id: string, signal = AbortSignal.timeout(30000)) {
    const c = only((await this.load()).filter((r) => r.id === id && r.connected));
    if (c.mode === "service" && (!this.docs.encrypted || !c.token)) throw new VaultError();
    const api = await this.open(c, signal);
    return {
      api,
      account: c.account,
      permission: this.writes && c.mode !== "cli" ? c.permission : ("read" as const),
    };
  }
  async command(input: Command) {
    const rows = await this.load();
    let options: Option[] = [];
    if (input.action === "connect") {
      const { action: _, ...data } = input;
      if (data.mode !== "desktop" && !identifier.safeParse(data.account).success)
        throw new VaultError();
      const previous = rows.find((r) => r.id === data.id);
      if (
        data.id &&
        (!previous || previous.account !== data.account || previous.mode !== data.mode)
      )
        throw new VaultError();
      if (data.permission !== "read" && (!this.writes || data.mode === "cli"))
        throw new VaultError();
      if (data.mode === "service" ? !this.docs.encrypted || !data.token : !!data.token)
        throw new VaultError();
      if (rows.some((c) => c.id !== data.id && c.name === data.name)) throw new VaultError();
      const record = { ...data, id: data.id ?? randomUUID(), connected: true };
      options = await (await this.open(record, AbortSignal.timeout(30000))).vaults();
      if (previous) Object.assign(previous, record);
      else rows.push(record);
      await this.docs.write(this.file, connectionFile.parse(rows));
    } else if (input.action === "disconnect") {
      const row = only(rows.filter((r) => r.id === input.id));
      delete row.token;
      row.connected = false;
      row.permission = "read";
      await this.docs.write(this.file, rows);
    } else if (input.action === "browse") {
      const { api } = await this.session(input.id);
      if (input.vault && input.item) {
        const item = await api.get(input.vault, input.item);
        if (item.vaultId !== input.vault || item.id !== input.item) throw new VaultError();
        options = fields(item).map((f) => ({
          id: f.id,
          name: f.title || f.id,
          section: f.sectionId || undefined,
        }));
      } else options = input.vault ? await api.items(input.vault) : await api.vaults();
    }
    return {
      connections: rows.map((c) => connectionInfo.parse(c)),
      options,
      writes: this.writes,
      encrypted: !!this.docs.encrypted,
    };
  }
  async field(id: string, ref: string, manual = false, signal?: AbortSignal) {
    const { api, account, permission } = await this.session(id, signal);
    const [v, i, ...parts] = reference.parse(ref).slice(5).split("/");
    const vault = manual
      ? match(await api.vaults(), v!, true)
      : { id: identifier.parse(v), name: v! };
    const itemId = manual ? match(await api.items(vault.id), i!, true).id : identifier.parse(i);
    const item = await api.get(vault.id, itemId);
    if (item.vaultId !== vault.id || item.id !== itemId) throw new VaultError();
    const key = parts.pop()!;
    const section = parts.length
      ? match(
          item.sections.map((s) => ({ id: s.id, name: s.title })),
          parts[0]!,
          manual,
        ).id
      : undefined;
    const field = only(
      fields(item).filter(
        (f) =>
          (f.id === key || (manual && f.title === key)) &&
          ((manual && !section) || (f.sectionId || undefined) === section),
      ),
    );
    const path = reference.parse(
      "op://" + [vault.id, itemId, field.sectionId, field.id].filter(Boolean).join("/"),
    );
    return {
      api,
      permission,
      item,
      field,
      account,
      path,
      label: [vault.id, item.title, field.title || field.id].join(" / "),
    };
  }
  async resolve(id: string, account: string, ref: string, signal?: AbortSignal) {
    try {
      const current = await this.field(id, ref, false, signal);
      if (current.account !== account || current.path !== ref) throw new VaultError();
      const connected = (await this.load()).some(
        (c) => c.id === id && c.account === account && c.connected,
      );
      if (!connected) throw new VaultError();
      signal?.throwIfAborted();
      return variableInput.shape.value.parse(current.field.value);
    } catch {
      throw new VaultError();
    }
  }
}
