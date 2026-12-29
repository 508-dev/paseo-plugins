import { randomBytes, scrypt } from "node:crypto";
import { access, readFile, constants, lstat, realpath } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import type { Provider } from "../shared/security";

export interface KeyProvider {
  available(): Promise<Provider[]>;
  // Return a fresh buffer. The caller clears it after wrapping or unwrapping.
  key(
    kind: Provider,
    id: string,
    create: boolean,
    passphrase?: string,
    sealed?: string,
  ): Promise<Buffer>;
  sealUserKey?(id: string, key: Buffer): Promise<string>;
}
// Vault adapters resolve a reference only after authorization. Never persist the result.
export interface SecretProvider {
  readonly id: string;
  available(): Promise<boolean>;
  destination(name: string, signal: AbortSignal): Promise<{ id: string; name: string }>;
  create(vault: string, name: string, value: string, signal: AbortSignal): Promise<string>;
  resolve(reference: string, signal: AbortSignal): Promise<string>;
}
// Restrict the optional per-user executable to a fixed private directory.
export async function userHelper(home: string, uid: number) {
  if (!path.isAbsolute(home)) throw new Error("Invalid home");
  const dir = path.join(home, ".paseo-environment-keychain");
  const file = path.join(dir, "paseo-environment-key");
  const [folder, binary] = await Promise.all([lstat(dir), lstat(file)]);
  if (
    !folder.isDirectory() ||
    !binary.isFile() ||
    folder.uid !== uid ||
    binary.uid !== uid ||
    (folder.mode & 0o7777) !== 0o700 ||
    (binary.mode & 0o7777) !== 0o700 ||
    (await realpath(file)) !== file
  )
    throw new Error("Unsafe Keychain helper");
  return file;
}
async function macHelper() {
  if (process.platform !== "darwin" || !process.env.HOME || !process.getuid)
    throw new Error("Keychain unavailable");
  const system = "/usr/local/libexec/paseo-environment-key";
  const binary = await lstat(system).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!binary) return userHelper(process.env.HOME, process.getuid());
  if (!binary.isFile() || binary.uid !== 0 || (binary.mode & 0o6022) !== 0)
    throw new Error("Unsafe system helper");
  await access(system, constants.X_OK);
  return system;
}
const secretTool = "/usr/bin/secret-tool";
const creds = "/usr/bin/systemd-creds";
const credential = "paseo-environment";
function run(file: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: 8000,
        maxBuffer: 16384,
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          HOME: process.env.HOME,
          DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
          XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        },
      },
      (error, stdout) => {
        if (error) return reject(new Error("Key provider unavailable"));
        resolve(stdout.trim());
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
export function parseKey(value: string) {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error("Invalid key");
  return Buffer.from(value, "hex");
}
export class HostKeys implements KeyProvider {
  private credentialPath() {
    const dir = process.env.CREDENTIALS_DIRECTORY;
    return dir && path.isAbsolute(dir) ? path.join(dir, credential) : undefined;
  }
  async sealUserKey(id: string, key: Buffer) {
    return run(
      creds,
      ["encrypt", "--user", "--with-key=host+tpm2", "--name=" + credential + "-" + id, "-", "-"],
      key.toString("hex"),
    );
  }
  async available() {
    const result: Provider[] = [];
    const can = (file: string, mode: number) =>
      access(file, mode).then(
        () => true,
        () => false,
      );
    if (process.platform === "darwin" && (await macHelper().catch(() => null)))
      result.push("keychain");
    if (process.platform === "linux") {
      const file = this.credentialPath();
      if (file && (await can(file, constants.R_OK))) result.push("systemd");
      // Discovery must not initialize a machine key. Setup checks a real round trip.
      if (await can(creds, constants.X_OK)) {
        const supported = await run(creds, ["--user", "--refuse-null", "has-tpm2"]).catch(() => "");
        if (supported.split(/\s/)[0] === "yes") result.push("systemd-user");
      }
      if (
        (process.env.DBUS_SESSION_BUS_ADDRESS || process.env.XDG_RUNTIME_DIR) &&
        (await can(secretTool, constants.X_OK))
      )
        result.push("secret-service");
    }
    result.push("passphrase");
    return result;
  }
  async key(kind: Provider, id: string, create: boolean, passphrase?: string, sealed?: string) {
    if (kind === "systemd-user") {
      if (create) return randomBytes(32);
      if (!sealed) throw new Error("Missing sealed credential");
      return parseKey(
        await run(
          creds,
          ["decrypt", "--user", "--refuse-null", "--name=" + credential + "-" + id, "-", "-"],
          sealed,
        ),
      );
    }
    if (kind === "passphrase") {
      if (!passphrase || passphrase.length < 14 || passphrase.length > 1024)
        throw new Error("Passphrase required");
      return new Promise<Buffer>((resolve, reject) =>
        scrypt(
          passphrase,
          "project-environment:v1:" + id,
          32,
          { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
          (error, key) => {
            if (error) return reject(error);
            resolve(key);
          },
        ),
      );
    }
    if (kind === "systemd") {
      const file = this.credentialPath();
      if (!file) throw new Error("Credential unavailable");
      return parseKey((await readFile(file, "utf8")).trim());
    }
    const attributes = ["application", "project-environment", "installation", id];
    if (create) {
      const value = randomBytes(32).toString("hex");
      if (kind === "keychain") await run(await macHelper(), ["create", id], value);
      else
        await run(secretTool, ["store", "--label=Paseo Project Environment", ...attributes], value);
      return parseKey(value);
    }
    return parseKey(
      kind === "keychain"
        ? await run(await macHelper(), ["read", id])
        : await run(secretTool, ["lookup", ...attributes]),
    );
  }
}
