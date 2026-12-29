import { connectionFile } from "./connections";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { privateWrite, readJson, type Documents } from "./documents";
import { HostKeys, parseKey, type KeyProvider } from "./key-provider";
import { providers, type Provider, type StorageState } from "../shared/security";
import { documentSchema } from "./store";

const box = z
  .object({ v: z.literal(1), iv: z.string(), tag: z.string(), data: z.string() })
  .strict();
type Box = z.infer<typeof box>;
function seal(key: Buffer, aad: string, value: unknown): Box {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("project-environment:v1:" + aad));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return {
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}
function unseal(key: Buffer, aad: string, input: unknown): unknown {
  try {
    const b = box.parse(input);
    const iv = Buffer.from(b.iv, "base64");
    if (iv.length !== 12) throw new Error();
    const cipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from("project-environment:v1:" + aad));
    cipher.setAuthTag(Buffer.from(b.tag, "base64"));
    return JSON.parse(
      Buffer.concat([cipher.update(Buffer.from(b.data, "base64")), cipher.final()]).toString(
        "utf8",
      ),
    );
  } catch {
    // oxlint-disable-next-line preserve-caught-error
    throw new Error("Cannot authenticate encrypted storage");
  }
}
const header = z
  .object({
    version: z.literal(1),
    id: z.string().uuid(),
    provider: providers,
    keyId: z.string().uuid(),
    wrapped: box,
    sealed: z.string().min(1).max(16384).optional(),
    recovery: box,
    journal: box.optional(),
  })
  .strict();
type Header = z.infer<typeof header>;
const manualError = "Unlock Project Environment in Storage & security";
const filePattern =
  /^(connections\.json|broker\.json|projects\/(host|[a-f0-9]{64}|workspaces\/[a-f0-9]{64}\/[a-f0-9]{64})\.json)$/;
const inventory = z.array(z.string().regex(filePattern)).min(1);
const wrapId = (h: Pick<Header, "id" | "provider" | "keyId">) =>
  h.id + ":" + h.provider + ":" + h.keyId;
const unwrap = (k: Buffer, id: string, b: Box) => parseKey(z.string().parse(unseal(k, id, b)));
type Stage = "snapshot" | "journal" | "replace" | "verify" | "activate";
type Pending = { header: Header; key: Buffer; fingerprint: string; expires: number };

export class EncryptedDocuments implements Documents {
  private header?: Header;
  private key?: Buffer;
  private pending?: Pending;
  private expires?: ReturnType<typeof setTimeout>;
  private initialized = false;
  private get config() {
    return path.join(this.root, "security.json");
  }
  constructor(
    private root: string,
    private validateBroker: (value: unknown) => boolean,
    private keys: KeyProvider = new HostKeys(),
    private checkpoint?: (stage: Stage) => void,
  ) {}
  get locked() {
    return !this.initialized || (!!this.header && (!this.key || !!this.header.journal));
  }
  get encrypted() {
    return !!this.header;
  }
  private relative(file: string) {
    const name = path.relative(this.root, file);
    if (!filePattern.test(name)) throw new Error("Invalid storage path");
    return name;
  }
  async initialize() {
    if (this.initialized) return;
    const value = await readJson(this.config);
    if (value === null) {
      // An encrypted file without its header must never be treated as a new store.
      if (
        (await exists(this.config)) ||
        (await exists(path.join(this.root, "security.required"))) ||
        box.safeParse(await readJson(path.join(this.root, "broker.json"))).success
      )
        throw new Error("Missing storage header");
    } else {
      const parsed = header.safeParse(value);
      if (!parsed.success) throw new Error("Invalid storage header");
      this.header = parsed.data;
    }
    this.initialized = true;
    if (this.header && this.header.provider !== "passphrase")
      await this.unlock("", false).catch(() => {});
  }
  async read(file: string) {
    if (!this.initialized) await this.initialize();
    if (this.locked) throw new Error(manualError);
    const value = await readJson(file);
    if (value === null) {
      if ((await exists(file)) || (this.header && this.relative(file) === "broker.json"))
        throw new Error("Storage document missing");
      return null;
    }
    return this.header
      ? unseal(this.key!, this.header.id + ":" + this.relative(file), value)
      : value;
  }
  async write(file: string, value: unknown) {
    if (!this.initialized) await this.initialize();
    if (this.locked) throw new Error(manualError);
    await privateWrite(
      file,
      this.header ? seal(this.key!, this.header.id + ":" + this.relative(file), value) : value,
    );
  }
  private async files() {
    const files = ["broker.json"];
    if (await exists(path.join(this.root, "connections.json"))) files.push("connections.json");
    const scan = async (relative: string): Promise<void> => {
      const directory = path.join(this.root, relative);
      if (!(await exists(directory))) return;
      if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid directory");
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const name = relative + "/" + entry.name;
        if (entry.isDirectory() && /^projects\/workspaces(\/[a-f0-9]{64})?$/.test(name))
          await scan(name);
        else if (entry.isFile() && filePattern.test(name)) files.push(name);
        else throw new Error("Unexpected storage entry");
      }
    };
    await scan("projects");
    return files.toSorted();
  }
  private validate(name: string, value: unknown) {
    if (name === "connections.json") {
      connectionFile.parse(value);
      return 0;
    }
    if (name === "broker.json") {
      if (!this.validateBroker(value)) throw new Error("Invalid connection document");
      return 0;
    }
    const parsed = documentSchema.extend({ directory: z.string().optional() }).safeParse(value);
    if (!parsed.success) throw new Error("Invalid environment document");
    return parsed.data.variables.length;
  }
  private async inspect() {
    const files = await this.files();
    let variables = 0;
    const digest = createHash("sha256");
    for (const name of files) {
      const file = path.join(this.root, name);
      if (!(await lstat(file)).isFile()) throw new Error("Invalid storage file");
      const value = await this.read(file);
      variables += this.validate(name, value);
      digest.update(JSON.stringify([name, value]));
    }
    return { files, variables, fingerprint: digest.digest("hex") };
  }
  async status(): Promise<StorageState> {
    const available = await this.keys.available();
    if (!this.initialized) return { available, status: "unavailable" };
    if (this.header)
      return {
        available,
        provider: this.header.provider,
        status: this.header.journal ? "interrupted" : this.locked ? "locked" : "encrypted",
      };
    const { files, variables } = await this.inspect();
    return {
      available,
      status: "plaintext",
      scopes: files.filter((f) => f.startsWith("projects/")).length,
      variables,
    };
  }
  private async wrap(provider: Provider, id: string, key: Buffer, passphrase?: string) {
    if (!(await this.keys.available()).includes(provider))
      throw new Error("Unavailable key provider");
    const keyId = randomUUID();
    const kek = await this.keys.key(provider, keyId, true, passphrase);
    const aad = wrapId({ provider, id, keyId });
    try {
      const sealed =
        provider === "systemd-user" ? await this.keys.sealUserKey?.(keyId, kek) : undefined;
      if (provider === "systemd-user" && !sealed) throw new Error("Cannot seal credential");
      const wrapped = seal(kek, aad, key.toString("hex"));
      const readback = await this.keys.key(provider, keyId, false, passphrase, sealed);
      let verified: Buffer | undefined;
      try {
        verified = unwrap(readback, aad, wrapped);
        if (!timingSafeEqual(key, verified)) throw new Error("Key verification failed");
        return { keyId, provider, wrapped, sealed };
      } finally {
        verified?.fill(0);
        readback.fill(0);
      }
    } finally {
      kek.fill(0);
    }
  }
  async prepare(provider: Provider, passphrase?: string) {
    if (this.locked || this.header) throw new Error("Storage already configured");
    const { fingerprint } = await this.inspect();
    this.cancel();
    const id = randomUUID(),
      key = randomBytes(32),
      recovery = randomBytes(32);
    try {
      const data: Header = {
        version: 1,
        id,
        ...(await this.wrap(provider, id, key, passphrase)),
        recovery: seal(recovery, id + ":recovery", key.toString("hex")),
      };
      this.pending = { header: data, key, fingerprint, expires: Date.now() + 600000 };
      this.expires = setTimeout(() => this.cancel(), 600000);
      return recovery.toString("hex");
    } finally {
      recovery.fill(0);
      if (this.pending?.key !== key) key.fill(0);
    }
  }
  private cancel() {
    clearTimeout(this.expires);
    this.pending?.key.fill(0);
    this.pending = undefined;
  }
  private backup(id: string, name: string) {
    return path.join(this.root, "encrypted-backup", id, name);
  }
  async confirm(recovery: string) {
    const pending = this.pending;
    if (!pending || pending.expires <= Date.now() || this.header || this.locked)
      throw new Error("Review setup again");
    const { header: h } = pending;
    const supplied = parseKey(recovery);
    let verified: Buffer | undefined;
    try {
      verified = unwrap(supplied, h.id + ":recovery", h.recovery);
      if (!timingSafeEqual(pending.key, verified)) throw new Error("Check recovery key");
    } finally {
      supplied.fill(0);
      verified?.fill(0);
    }
    const key = Buffer.from(pending.key);
    try {
      const { files, fingerprint } = await this.inspect();
      if (fingerprint !== pending.fingerprint) {
        this.cancel();
        return false;
      }
      // The verified encrypted snapshot also serves as the write-ahead staging area.
      for (const name of files) {
        const value = await this.read(path.join(this.root, name));
        const aad = h.id + ":" + name;
        const destination = this.backup(h.id, name);
        await privateWrite(destination, seal(key, aad, value));
        if (JSON.stringify(unseal(key, aad, await readJson(destination))) !== JSON.stringify(value))
          throw new Error("Backup verification failed");
      }
      if ((await this.inspect()).fingerprint !== fingerprint) {
        this.cancel();
        return false;
      }
      await privateWrite(this.backup(h.id, "security.json"), h);
      this.checkpoint?.("snapshot");
      const next = { ...h, journal: seal(key, h.id + ":journal", files) };
      this.header = next;
      try {
        await privateWrite(this.config, next);
      } catch {
        // A rename may have succeeded even if directory sync failed. Require reload.
        this.initialized = false;
        // oxlint-disable-next-line preserve-caught-error
        throw new Error("Reload to verify storage");
      }
      this.cancel();
      this.checkpoint?.("journal");
      await this.resume(key);
      return true;
    } finally {
      if (this.key !== key) key.fill(0);
    }
  }
  private async resume(key: Buffer) {
    const h = this.header!;
    if (h.journal) {
      await privateWrite(path.join(this.root, "security.required"), { version: 1 });
      const files = inventory.parse(unseal(key, h.id + ":journal", h.journal));
      if (!files.includes("broker.json")) throw new Error("Incomplete migration");
      for (const name of files) {
        const staged = await readJson(this.backup(h.id, name));
        const aad = h.id + ":" + name;
        const value = unseal(key, aad, staged);
        this.validate(name, value);
        await privateWrite(path.join(this.root, name), staged);
        this.checkpoint?.("replace");
        const check = unseal(key, aad, await readJson(path.join(this.root, name)));
        if (JSON.stringify(check) !== JSON.stringify(value)) throw new Error("Verification failed");
        this.checkpoint?.("verify");
      }
      const complete = { ...h, journal: undefined };
      this.checkpoint?.("activate");
      await privateWrite(this.config, complete);
      this.header = complete;
    }
    this.key = key;
  }
  async unlock(secret: string, recovery: boolean) {
    if (!this.initialized) throw new Error("Storage unavailable");
    const h = this.header;
    if (!h || !this.locked) throw new Error("Storage is not locked");
    const kek = recovery
      ? parseKey(secret)
      : await this.keys.key(h.provider, h.keyId, false, secret, h.sealed);
    let key: Buffer | undefined;
    try {
      key = unwrap(
        kek,
        recovery ? h.id + ":recovery" : wrapId(h),
        recovery ? h.recovery : h.wrapped,
      );
      await this.resume(key);
    } finally {
      kek.fill(0);
      if (this.key !== key) key?.fill(0);
    }
  }
  async rewrap(provider: Provider, passphrase?: string) {
    if (this.locked || !this.header || !this.key) throw new Error(manualError);
    const next = {
      ...this.header,
      ...(await this.wrap(provider, this.header.id, this.key, passphrase)),
    };
    await privateWrite(this.config, next);
    this.header = next;
  }
  close() {
    this.cancel();
    this.key?.fill(0);
    this.key = undefined;
  }
}
async function exists(file: string) {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("Storage unavailable", { cause: error });
  }
}
