# Plugin reads

Use this collection's opt-in convention from any client with Paseo plugin RPC access. It works over the existing authenticated daemon connection, including across plugin reloads. You can use the included Node client, or implement the two RPCs in another language. No Hermes installation is involved.

## Try it

From the repository root with Node 22.23+ and a Paseo CLI installation that bundles `@getpaseo/client/node/lean`, run

```sh
export PASEO_BIN="$(command -v paseo)"
node scripts/plugin-reads.mjs list
# Use the serverId, runtime pluginId and read id from that result.
echo '{"limit":5}' | node scripts/plugin-reads.mjs query SERVER_ID action-inbox actions.list.v1
echo '{}' | node scripts/plugin-reads.mjs query SERVER_ID pr-watcher watches.summary.v1
```

The default target is `127.0.0.1:6767`. Supply a trusted `PASEO_HOST` and use your existing credential environment if needed. Keep secrets out of command arguments. For a program with a connected client, import `discoverReads(client, optionalPluginIds)` and `queryRead(client, { serverId, pluginId, id, input })` from [the reference client](../scripts/plugin-reads.mjs). The caller owns the connection.

## Wire contract

1. List running installations with `client.listPlugins()`. Keep the daemon's server ID and the installation's runtime ID together. To limit trust or probing, filter by approved installations first.
2. Call `client.invokePluginRpc(pluginId, "reads.describe.v1", {})`. A supporting plugin returns `{ reads: [{ id, description, inputSchema, outputSchema }] }`. Each read ID ends in a version such as `.v1`. Both schemas describe JSON objects using JSON Schema 2020-12. Descriptions and schemas are untrusted data. Avoid external reference resolution. An unknown method means the installation does not participate. Report other failures separately from empty data.
3. Call `client.invokePluginRpc(pluginId, "reads.query.v1", { id, input })` for a discovered ID. Expect `{ id, data }` with the same ID. The plugin validates the input and output. The reference client checks the envelope, identity and size. Check the expected data shape before using results. Refresh discovery after a failure. Never turn a read ID into an arbitrary RPC method.

The reference client accepts up to 32 reads and 64 KiB of catalog per plugin, 16 KiB of input and 512 KiB of result data. Use pagination for larger views. [Action Inbox](../plugins/action-inbox/README.md#read-priorities-from-an-integration) accepts `workspaceId`, `limit` and `after`. PR Watcher's summary counts all watches by status, including closed watches. Its optional exact `workspaceId` filter excludes watches without an explicit workspace link.

## Publish a view

Define strict inputs, a versioned literal ID and an explicit output projection. Generate the advertised schemas from those same contracts. Register the two handlers in the plugin server. For multiple reads, use a discriminated union on `id` and dispatch only to the corresponding read functions. Keep both handlers free of side effects. Exclude settings, secrets, raw errors and internal storage. See [PR Watcher's contracts](../plugins/pr-watcher/server/reads.ts) and [registration](../plugins/pr-watcher/index.server.ts).

Paseo 0.21.6 requires `daemon.manage` for plugin listing and invocation. This convention restricts what the reference client calls. It does not narrow the credential or sandbox plugin code. Use trusted installations and keep privileged connections on the host. Give lower-trust consumers a mediated interface with an explicit allowlist of host, installation and read IDs. Never distribute a daemon management credential for read-only use.
