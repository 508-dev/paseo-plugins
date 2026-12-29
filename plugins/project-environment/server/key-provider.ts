import { randomBytes, scrypt } from "node:crypto";
import { access, readFile, constants } from "node:fs/promises";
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
  resolve(reference: string, signal: AbortSignal): Promise<string>;
}
const macHelper = "/usr/local/libexec/paseo-environment-key";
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
    if (process.platform === "darwin" && (await can(macHelper, constants.X_OK)))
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
      if (kind === "keychain") await run(macHelper, ["create", id], value);
      else
        await run(secretTool, ["store", "--label=Paseo Project Environment", ...attributes], value);
      return parseKey(value);
    }
    return parseKey(
      kind === "keychain"
        ? await run(macHelper, ["read", id])
        : await run(secretTool, ["lookup", ...attributes]),
    );
  }
}
