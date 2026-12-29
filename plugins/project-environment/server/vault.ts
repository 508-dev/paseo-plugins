import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { z } from "zod";
import { reference, vaultName } from "../shared/vault";
import { variableInput, variableName } from "../shared/environment";
import type { SecretProvider } from "./key-provider";

export class VaultError extends Error {
  constructor() {
    super("1Password is unavailable. Check the CLI, account and field access on this host.");
  }
}
async function binary() {
  const paths =
    process.platform === "darwin"
      ? ["/opt/homebrew/bin/op", "/usr/local/bin/op"]
      : ["/usr/bin/op", "/usr/local/bin/op"];
  for (const file of paths) {
    if (
      await access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
  throw new VaultError();
}
async function cli(args: string[], input: string, signal: AbortSignal) {
  const file = await binary();
  return new Promise<string>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", OP_CACHE: "false" };
    for (const k of [
      "HOME",
      "USER",
      "LANG",
      "TMPDIR",
      "XDG_CONFIG_HOME",
      "XDG_RUNTIME_DIR",
      "OP_ACCOUNT",
      "OP_SERVICE_ACCOUNT_TOKEN",
    ])
      if (process.env[k]) env[k] = process.env[k];
    const child = execFile(
      file,
      args,
      { env, signal, timeout: 30000, maxBuffer: 256 * 1024, encoding: "utf8" },
      (error, stdout) => {
        if (error) return reject(new VaultError());
        resolve(stdout);
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
const id = z.string().regex(/^[a-z0-9]{26}$/);
const created = z.object({ id, vault: z.object({ id }) });
export class OnePassword implements SecretProvider {
  readonly id = "1password";
  constructor(private run = cli) {}
  async available() {
    return (
      this.run !== cli ||
      binary().then(
        () => true,
        () => false,
      )
    );
  }
  async destination(name: string, signal: AbortSignal) {
    try {
      const output = await this.run(
        ["vault", "get", "--format=json", "--", vaultName.parse(name)],
        "",
        signal,
      );
      return z.object({ id, name: z.string().min(1).max(256) }).parse(JSON.parse(output));
    } catch {
      // oxlint-disable-next-line preserve-caught-error
      throw new VaultError();
    }
  }
  async resolve(ref: string, signal: AbortSignal) {
    try {
      const output = await this.run(["read", "--no-newline", reference.parse(ref)], "", signal);
      return variableInput.shape.value.parse(output);
    } catch {
      // oxlint-disable-next-line preserve-caught-error
      throw new VaultError();
    }
  }
  async create(vault: string, name: string, value: string, signal: AbortSignal) {
    try {
      const template = JSON.stringify({
        category: "PASSWORD",
        title: variableName.parse(name),
        fields: [
          { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", value },
        ],
      });
      const output = await this.run(
        ["item", "create", "-", "--format=json", "--vault=" + id.parse(vault)],
        template,
        signal,
      );
      const item = created.parse(JSON.parse(output));
      if (item.vault.id !== vault) throw new VaultError();
      const ref = "op://" + item.vault.id + "/" + item.id + "/password";
      if ((await this.resolve(ref, signal)) !== value) throw new VaultError();
      return ref;
    } catch {
      // oxlint-disable-next-line preserve-caught-error
      throw new VaultError();
    }
  }
}
