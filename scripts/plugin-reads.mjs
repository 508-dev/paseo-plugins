#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bounded = (v, max) => object(v) && Buffer.byteLength(JSON.stringify(v)) <= max;

async function describe(client, pluginId) {
  const result = await client.invokePluginRpc(pluginId, "reads.describe.v1", {});
  if (!bounded(result, 65536) || !Array.isArray(result.reads) || result.reads.length > 32)
    throw new Error("Invalid read catalog");
  const seen = new Set();
  return result.reads.map(({ id, description, inputSchema, outputSchema }) => {
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9_.-]{0,95}\.v[1-9]\d{0,3}$/.test(id) ||
      seen.has(id) ||
      typeof description !== "string" ||
      description.length > 500 ||
      inputSchema?.type !== "object" ||
      outputSchema?.type !== "object"
    )
      throw new Error("Invalid read descriptor");
    seen.add(id);
    return { id, description, inputSchema, outputSchema };
  });
}

function identity(client) {
  const serverId = client.getLastServerInfoMessage()?.serverId;
  if (typeof serverId !== "string" || !serverId.trim()) throw new Error("Missing host identity");
  return serverId;
}

// Callers may restrict probing to trusted runtime plugin IDs. Never return installation metadata.
export async function discoverReads(client, allowed) {
  const serverId = identity(client);
  const plugins = await client.listPlugins();
  const providers = [];
  const unavailable = [];
  for (const { id, status } of plugins) {
    if (status !== "running" || (allowed && !allowed.includes(id))) continue;
    try {
      const reads = await describe(client, id);
      if (reads.length) providers.push({ pluginId: id, reads });
    } catch (error) {
      if (
        !/(?:Unknown RPC method:|does not contribute RPC) reads\.describe\.v1\b/.test(
          String(error?.message),
        )
      )
        unavailable.push(id);
    }
  }
  if (identity(client) !== serverId) throw new Error("Host changed during discovery");
  return { serverId, providers, unavailable };
}

export async function queryRead(client, { serverId, pluginId, id, input = {} }) {
  if (identity(client) !== serverId || !bounded(input, 16384))
    throw new Error("Invalid host or input");
  const { providers } = await discoverReads(client, [pluginId]);
  if (identity(client) !== serverId || !providers[0]?.reads.some((read) => read.id === id))
    throw new Error("Read unavailable. Discover again on the requested host.");
  // The read ID is data. It must never become the RPC method.
  const result = await client
    .invokePluginRpc(pluginId, "reads.query.v1", { id, input })
    .catch(() => {
      throw new Error("Read failed. Check input and refresh discovery.");
    });
  if (identity(client) !== serverId || result?.id !== id || !bounded(result.data, 524288))
    throw new Error("Incompatible read response");
  return { serverId, pluginId, id, data: result.data };
}

async function main() {
  const [command, serverId, pluginId, id, ...extra] = process.argv.slice(2);
  if (command === "--help" || command === "-h") {
    console.log("Usage: plugin-reads.mjs list | query SERVER PLUGIN READ < input.json");
    return;
  }
  if (
    !(command === "list" && !serverId) &&
    !(command === "query" && serverId && pluginId && id && !extra.length)
  )
    throw new Error("Usage: plugin-reads.mjs list | query SERVER PLUGIN READ < input.json");
  let input = {};
  if (command === "query" && !process.stdin.isTTY) {
    let raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 16384) throw new Error("Input too large");
    }
    if (raw.trim()) input = JSON.parse(raw);
  }
  const launcher = process.env.PASEO_BIN || join(homedir(), ".local/bin/paseo");
  const require = createRequire(realpathSync(launcher));
  const { createLeanHostClient } = await import(
    pathToFileURL(require.resolve("@getpaseo/client/node/lean")).href
  );
  const client = createLeanHostClient(process.env.PASEO_HOST || "127.0.0.1:6767", {
    clientId: randomUUID(),
    clientType: "cli",
    password: process.env.PASEO_PASSWORD,
    connectTimeoutMs: 15000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    const result =
      command === "list"
        ? await discoverReads(client)
        : await queryRead(client, { serverId, pluginId, id, input });
    console.log(JSON.stringify(result));
  } finally {
    await client.close();
  }
}

if (
  import.meta.main ??
  (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
) {
  main().catch(() => {
    console.error(
      "Plugin read failed. Check Paseo installation, access, host, read ID and JSON input.",
    );
    process.exitCode = 1;
  });
}
