import { ApprovalError, type CommandApprovals } from "./approvals";
import { workspaceScope } from "./store";
import { spawn } from "node:child_process";
import { z } from "zod";
import { variableName } from "../shared/environment";
import type { EnvironmentStore, ProjectScope } from "./store";

export const executionInput = z
  .object({
    approvalId: z.string().uuid().optional(),
    command: z.string().min(1).max(32768),
    variables: z.array(variableName).min(1).max(256),
    timeoutMs: z.number().int().min(100).max(120000).default(30000),
  })
  .strict();
export type ExecutionInput = z.input<typeof executionInput>;
export interface ExecutionResult {
  output: string;
  exitCode: number | null;
  signal: string | null;
  stopped: "timeout" | "output_limit" | "canceled" | null;
}
export interface ExecutionOptions {
  store: EnvironmentStore;
  scope: ProjectScope;
  input: ExecutionInput;
  signal?: AbortSignal;
  approvals?: CommandApprovals;
}
const OUTPUT_LIMIT = 1024 * 1024;
const BASE_ENVIRONMENT = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "SYSTEMROOT",
  "WINDIR",
];

export function redact(text: string, secrets: string[]): string {
  const ordered = [...new Set(secrets)].filter(Boolean).toSorted((a, b) => b.length - a.length);
  let result = text;
  for (const secret of ordered) result = result.split(secret).join("[REDACTED]");
  return result;
}

export class ProxyOnlyError extends Error {}

export async function execute(options: ExecutionOptions): Promise<ExecutionResult> {
  const input = executionInput.parse(options.input);
  if (options.signal?.aborted) throw new Error("Environment command canceled");
  const { variables, secrets } = await options.store.readEffective(options.scope);
  const env = baseEnvironment();
  const requested = input.variables.map((name) => {
    const variable = variables.find((entry) => entry.name === name);
    if (!variable)
      throw new Error(`Variable ${name} is unavailable. List available variables first.`);
    if (variable.proxyUrl)
      throw new ProxyOnlyError(
        "Use project_environment_request for " + name + ". Shell injection is disabled.",
      );
    return variable;
  });
  if (input.approvalId || requested.some((v) => v.askFirst)) {
    if (!options.approvals) throw new ApprovalError("Command requires approval");
    const workspace = await workspaceScope(options.scope);
    options.approvals.authorize(workspace.id, options.scope, input, requested);
  }
  if (options.signal?.aborted) throw new Error("Canceled");
  for (const v of new Set(requested)) {
    const value = await options.store.resolve(v, options.signal);
    env[v.name] = value;
    if (v.linked) secrets.push(value);
  }
  await options.store.recheckLinks(options.scope, requested);
  return run(options.scope.cwd, input, env, options.signal, secrets);
}

function baseEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of BASE_ENVIRONMENT) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

export async function capture(cwd: string, command: string, signal: AbortSignal) {
  const result = await run(cwd, { command, timeoutMs: 30000 }, baseEnvironment(), signal, null);
  if (result.stopped || result.exitCode !== 0) throw new Error("Generation failed");
  return result.output;
}

// A null redaction list is internal capture mode. Never merge stderr into a proposed value.
function run(
  cwd: string,
  input: { command: string; timeoutMs: number },
  env: NodeJS.ProcessEnv,
  abort: AbortSignal | undefined,
  secrets: string[] | null,
): Promise<ExecutionResult> {
  if (abort?.aborted) throw new Error("Canceled");
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", input.command], {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let stopped: ExecutionResult["stopped"] = null;
    function stop(reason: NonNullable<ExecutionResult["stopped"]>) {
      if (stopped) return;
      stopped = reason;
      // Detached descendants can keep inherited pipe descriptors open after the shell exits.
      child.stdout.destroy();
      child.stderr.destroy();
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
            reject(new Error("Cannot stop environment command"));
        }
      }
    }
    function collect(chunks: Buffer[], chunk: Buffer) {
      bytes += chunk.length;
      // Withhold an over-limit output completely; truncation could expose part of a secret.
      if (bytes > OUTPUT_LIMIT) {
        stdout.length = 0;
        stderr.length = 0;
        stop("output_limit");
        return;
      }
      if (!stopped) chunks.push(chunk);
    }
    function cancel() {
      stop("canceled");
    }
    const timer = setTimeout(() => stop("timeout"), input.timeoutMs);
    abort?.addEventListener("abort", cancel, { once: true });
    if (abort?.aborted) cancel();
    function cleanup() {
      clearTimeout(timer);
      abort?.removeEventListener("abort", cancel);
    }
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.on("error", () => {
      cleanup();
      reject(new Error("Cannot start environment command"));
    });
    child.on("close", (exitCode, signal) => {
      cleanup();
      // A killed command may have printed only a prefix of a credential.
      const output = stopped
        ? "Command stopped; output withheld."
        : secrets === null
          ? Buffer.concat(stdout).toString("utf8")
          : [stdout, stderr]
              .map((chunks) => redact(Buffer.concat(chunks).toString("utf8"), secrets))
              .join("");
      resolve({ output, exitCode, signal, stopped });
    });
  });
}
