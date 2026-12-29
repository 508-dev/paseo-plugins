import type { RequestNotice } from "./notifications";
import { VariableProposals } from "./proposals";
import { ApprovalError, ApprovalRequired, CommandApprovals } from "./approvals";
import { EventEmitter, once } from "node:events";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  CancelledNotificationSchema,
  JSONRPCNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import path from "node:path";
import { z } from "zod";
import { execute, executionInput, ProxyOnlyError } from "./execute";
import { EncryptedDocuments } from "./encryption";
import { EnvironmentStore, hostScope, type ProjectScope } from "./store";

import { VaultError } from "./vault";
import { proxyRequest, ProxySetupError } from "./ironproxy";
import { allowedRequest, type AllowedRequest, variableName } from "../shared/environment";

const brokerState = z.object({
  port: z.number().int().min(1).max(65535),
  bindings: z
    .array(
      z.object({
        token: z.string().regex(/^[a-f0-9]{64}$/),
        scope: z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), cwd: z.string() }),
      }),
    )
    .max(4096),
});
type BrokerState = z.infer<typeof brokerState>;
export const toolInstructions =
  "Use project_environment_list to discover available variable names and descriptions. For credentials marked IronProxy, use project_environment_request with the name. For commands needing ordinary variables, use project_environment_run and request only the variable names needed. Reference values through environment variables in code; never put values in tool arguments, source files, chat, or logs. Do not print or encode credentials. Commands have host filesystem/network access and can perform actions allowed by the credentials. Values are read fresh on every execution. To save generated variables, use project_environment_propose_variable with randomBytes or a generator command. Ask the user to review and check project_environment_proposal_status.";

// A cancellation is a separate HTTP POST. When the four execution slots are
// busy, accept only a small, validated notification on the overflow path.
async function readCancellation(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
    return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) return;
    chunks.push(chunk);
  }
  const notification = JSONRPCNotificationSchema.safeParse(
    JSON.parse(Buffer.concat(chunks).toString("utf8")),
  );
  if (notification.success) return CancelledNotificationSchema.safeParse(notification.data).data;
}

export class EnvironmentBroker {
  private server: Server | null = null;
  private state: BrokerState = { port: 1, bindings: [] };
  private changes: Promise<unknown> = Promise.resolve();
  private lifetime = new AbortController();
  private active = 0;
  private controlRequests = 0;
  private slots = new EventEmitter().setMaxListeners(128);
  private pendingCalls = new Map<
    AbortController,
    { binding: BrokerState["bindings"][number]; id: string | number }
  >();
  private transports = new Set<StreamableHTTPServerTransport>();
  readonly documents: EncryptedDocuments;
  paused = false;
  get busy() {
    return !!(this.transports.size || this.active || this.pendingCalls.size);
  }
  get running() {
    return !!this.server;
  }
  readonly store: EnvironmentStore;
  readonly variableProposals: VariableProposals;
  readonly approvals: CommandApprovals;

  constructor(
    private directory: string,
    private resolvePlacement: (scope: ProjectScope) => Promise<ProjectScope> = async (scope) =>
      scope,
    deadline?: () => number,
    notify?: RequestNotice,
  ) {
    this.approvals = new CommandApprovals(deadline, notify);
    this.documents = new EncryptedDocuments(
      directory,
      (value) => brokerState.safeParse(value).success,
    );
    this.store = new EnvironmentStore(path.join(directory, "projects"), this.documents);
    this.variableProposals = new VariableProposals(this.store, deadline, notify);
  }

  private drafts = new Map<string, AllowedRequest[]>();
  private draftUpdates = new EventEmitter();
  proposals(id: string, scope: string, name: string) {
    return this.drafts.get(JSON.stringify([id, scope, name])) ?? [];
  }
  private revisions = new Map<string, number>();
  async watchProposals(id: string, scope: string, name: string, revision?: number) {
    const key = JSON.stringify([id, scope, name]);
    if (revision === (this.revisions.get(key) ?? 0)) {
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(8000)]);
      try {
        await once(this.draftUpdates, key, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
    return { requests: this.proposals(id, scope, name), revision: this.revisions.get(key) ?? 0 };
  }
  async start(): Promise<void> {
    if (process.platform === "win32")
      throw new Error("Project environment requires a macOS or Linux daemon");
    await this.documents.initialize();
    if (this.documents.locked || this.server) return;
    const stored = await this.documents.read(path.join(this.directory, "broker.json"));
    const parsed = brokerState.safeParse(stored);
    if (stored !== null && !parsed.success)
      throw new Error("Environment broker storage is invalid");
    if (parsed.success) this.state = parsed.data;
    const port = stored === null ? 0 : this.state.port;
    const server = createServer((request, response) => {
      if (this.paused || this.documents.locked) {
        response.writeHead(503).end("Unlock Project Environment in Storage & security");
        return;
      }
      const binding = this.state.bindings.find((entry) => request.url === `/mcp/${entry.token}`);
      const validHost = request.headers.host === `127.0.0.1:${this.state.port}`;
      if (!binding || !validHost || request.headers.origin) {
        response.writeHead(403).end();
        return;
      }
      if (request.method !== "POST") {
        response.writeHead(405, { Allow: "POST" }).end();
        return;
      }
      const cancelWait = (id: string | number | undefined) => {
        for (const [controller, call] of this.pendingCalls) {
          if (call.binding === binding && call.id === id) controller.abort();
        }
      };
      if (this.active >= 4) {
        if (this.controlRequests >= 4 || !this.pendingCalls.size) {
          response.writeHead(429).end();
          return;
        }
        this.controlRequests++;
        request.setTimeout(5000, () => request.destroy());
        void readCancellation(request)
          .then((notification) => {
            if (!notification) {
              response.writeHead(429, { Connection: "close" }).end();
              return;
            }
            cancelWait(notification.params.requestId);
            return response.writeHead(202).end();
          })
          .catch(() => response.writeHead(400).end())
          .finally(() => {
            this.controlRequests--;
          });
        return;
      }
      this.active += 1;
      let placement = binding.scope;
      let holdsSlot = true;
      const releaseSlot = () => {
        if (!holdsSlot) return;
        holdsSlot = false;
        this.active -= 1;
        this.slots.emit("available");
      };
      const disconnected = new AbortController();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      this.transports.add(transport);
      const mcp = new McpServer(
        { name: "project-environment", version: "0.1.0" },
        { instructions: toolInstructions },
      );
      // Stateless HTTP delivers cancellation on a separate POST. IDs may overlap
      // across clients, so fail closed for matching waits in this workspace only.
      mcp.server.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
        cancelWait(params.requestId);
      });
      mcp.registerTool(
        "project_environment_list",
        {
          description:
            "List available environment variable names and descriptions for this workspace. Never returns values. " +
            toolInstructions,
          inputSchema: z.object({}).strict(),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        async () => {
          const { variables } = await this.store.readEffective(placement);
          const metadata = variables.map(
            ({ name, description, proxyUrl, proxyMethod, requests, askFirst }) =>
              proxyUrl
                ? {
                    name,
                    description,
                    mode: "ironproxy",
                    method: proxyMethod ?? "GET",
                    url: proxyUrl,
                    operations: [
                      { id: "default", method: proxyMethod ?? "GET", url: proxyUrl },
                      ...(requests ?? []),
                    ],
                    usage:
                      "Use project_environment_request with this name and operation ID. To suggest another operation use project_environment_propose_request, then ask the user to approve it in Protected settings. IronProxy supplies the Authorization header.",
                  }
                : askFirst
                  ? {
                      name,
                      description,
                      mode: "ask-first",
                      usage:
                        "Use project_environment_run. The call waits for approval in chat or Environment and continues automatically. Do not submit a duplicate command.",
                    }
                  : { name, description },
          );
          return { content: [{ type: "text", text: JSON.stringify({ variables: metadata }) }] };
        },
      );
      mcp.registerTool(
        "project_environment_run",
        {
          description:
            "Run a shell command in this workspace with named environment variables injected from current storage. Ask first commands wait for approval and run automatically. Only reuse a returned approvalId for an identical command during a timed grant. " +
            toolInstructions,
          inputSchema: executionInput,
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true,
          },
        },
        async (input, extra) => {
          const signal = AbortSignal.any([this.lifetime.signal, extra.signal, disconnected.signal]);
          const options = {
            approvals: this.approvals,
            store: this.store,
            scope: placement,
            input,
            signal,
          };
          try {
            const result = await execute(options).catch(async (error: unknown) => {
              if (!(error instanceof ApprovalRequired)) throw error;
              const { approvalId } = error;
              // Human review must not occupy one of the four execution slots.
              releaseSlot();
              this.pendingCalls.set(disconnected, { binding, id: extra.requestId });
              try {
                const grant = await this.approvals.wait(approvalId, signal);
                // Several decisions can arrive together. Queue behind running commands
                // without exceeding the normal broker limit or reviving a canceled call.
                if (this.active >= 4) {
                  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
                  while (this.active >= 4)
                    await once(this.slots, "available", { signal: deadline });
                }
                if (signal.aborted) throw new ApprovalError("Command canceled before execution.");
                // Request IDs are only unique within a client. Once execution
                // starts, only its own connection can cancel the process.
                this.pendingCalls.delete(disconnected);
                holdsSlot = true;
                this.active += 1;
                // Re-read storage and consume the exact grant before spawning.
                const scope = await this.resolvePlacement(binding.scope);
                const completed = await execute({
                  ...options,
                  scope,
                  input: { ...input, approvalId },
                });
                return grant === "timed" ? { ...completed, approvalId } : completed;
              } catch (failure) {
                this.approvals.discard(approvalId);
                throw failure;
              } finally {
                this.pendingCalls.delete(disconnected);
              }
            });
            const isError = result.exitCode !== 0 || result.stopped !== null;
            return { content: [{ type: "text", text: JSON.stringify(result) }], isError };
          } catch (error) {
            return {
              content: [
                {
                  type: "text",
                  text:
                    error instanceof VaultError ||
                    error instanceof ApprovalError ||
                    error instanceof ProxyOnlyError
                      ? error.message
                      : "Environment command failed. Check the selected variable names and workspace availability.",
                },
              ],
              isError: true,
            };
          }
        },
      );
      mcp.registerTool(
        "project_environment_request",
        {
          description:
            "Call an approved operation by ID. Omit operation for a default GET. For write operations body may be a JSON string.",
          inputSchema: z
            .object({
              name: variableName,
              operation: z.string().max(64).optional(),
              body: z.string().max(65536).optional(),
            })
            .strict(),
        },
        async ({ name, operation, body }, extra) => {
          try {
            const { variables, secrets } = await this.store.readEffective(placement);
            const credential = variables.find((v) => v.name === name);
            if (!credential?.proxyUrl)
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: "No IronProxy route is configured for this name in this workspace.",
                  },
                ],
              };
            const selected =
              operation === "default" || (!operation && (credential.proxyMethod ?? "GET") === "GET")
                ? { method: credential.proxyMethod ?? "GET", url: credential.proxyUrl }
                : credential.requests?.find((r) => r.id === operation);
            if (!selected || (selected.method === "GET" && body !== undefined))
              return {
                isError: true,
                content: [{ type: "text", text: "Request is outside the approved operation." }],
              };
            if (body !== undefined) JSON.parse(body);
            const signal = AbortSignal.any([extra.signal, this.lifetime.signal]);
            const value = await this.store.resolve(credential, signal);
            await this.store.recheckLinks(placement, [credential]);
            const result = await proxyRequest(
              selected.url,
              value,
              [...secrets, value],
              signal,
              selected.method,
              body,
            );
            return {
              isError: result.status >= 400,
              content: [{ type: "text", text: JSON.stringify(result) }],
            };
          } catch (error) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text:
                    error instanceof VaultError || error instanceof ProxySetupError
                      ? error.message
                      : "IronProxy request failed. Check the approved endpoint and proxy availability.",
                },
              ],
            };
          }
        },
      );
      mcp.registerTool(
        "project_environment_propose_request",
        {
          description:
            "Suggest a documented HTTPS operation for a protected credential. This creates a temporary draft for this credential and scope. The owner must choose Allow in Protected settings before use.",
          inputSchema: z.object({ name: variableName, request: allowedRequest }).strict(),
        },
        async ({ name, request: draft }) => {
          const snapshot = await this.store.accessSnapshot(placement);
          const credential = snapshot.effective.get(name);
          if (!credential?.proxyUrl)
            return {
              isError: true,
              content: [{ type: "text", text: "Choose an existing protected credential." }],
            };
          const local = snapshot.overrides.includes(credential);
          const shared = snapshot.host.includes(credential);
          const id = local ? snapshot.workspace.id : shared ? hostScope.id : placement.id;
          const key = JSON.stringify([id, local ? "workspace" : shared ? "host" : "project", name]);
          const drafts = (this.drafts.get(key) ?? []).filter((d) => d.id !== draft.id);
          if (drafts.length >= 32 || (!this.drafts.has(key) && this.drafts.size >= 1024))
            return { isError: true, content: [{ type: "text", text: "Proposal limit reached." }] };
          this.drafts.set(key, [...drafts, draft]);
          this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1);
          this.draftUpdates.emit(key);
          return {
            content: [
              {
                type: "text",
                text: "Draft ready in Protected settings. Choose Allow to activate it immediately.",
              },
            ],
          };
        },
      );

      response.on("close", () => {
        this.pendingCalls.delete(disconnected);
        disconnected.abort();
        releaseSlot();
        this.transports.delete(transport);
        void mcp.close();
      });
      void this.resolvePlacement(binding.scope)
        .then((scope) => {
          placement = scope;
          this.variableProposals.register(mcp, scope, this.lifetime.signal);
          return mcp.connect(transport);
        })
        .then(() => transport.handleRequest(request, response))
        .catch(() => {
          if (!response.headersSent) response.writeHead(500).end();
          else response.end();
        });
    });
    server.requestTimeout = 130000;
    server.headersTimeout = 10000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    this.server = server;
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Environment broker has no TCP address");
    this.state.port = address.port;
    try {
      await this.persist();
    } catch {
      await this.close();
      throw new Error("Cannot persist environment broker connection");
    }
  }

  scopes(): ProjectScope[] {
    return this.state.bindings.map(({ scope }) => ({ ...scope }));
  }

  async endpoint(scope: ProjectScope): Promise<string> {
    const change = this.changes.then(async () => {
      const existing = this.state.bindings.find(
        (entry) => entry.scope.id === scope.id && entry.scope.cwd === scope.cwd,
      );
      if (existing) return existing.token;
      if (this.state.bindings.length >= 4096)
        throw new Error("Environment broker workspace limit reached");
      const token = randomBytes(32).toString("hex");
      this.state.bindings.push({ token, scope });
      try {
        await this.persist();
      } catch (error) {
        this.state.bindings.pop();
        throw error;
      }
      return token;
    });
    this.changes = change.catch(() => {});
    const token = await change;
    return `http://127.0.0.1:${this.state.port}/mcp/${token}`;
  }

  private persist(): Promise<void> {
    return this.documents.write(path.join(this.directory, "broker.json"), this.state);
  }

  async close(): Promise<void> {
    this.lifetime.abort();
    this.variableProposals.close();
    await Promise.all([...this.transports].map((transport) => transport.close()));
    const server = this.server;
    if (server) {
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        }),
      );
      server.closeAllConnections();
      await closed;
      this.server = null;
    }
    this.documents.close();
  }
}
