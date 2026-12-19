import assert from "node:assert/strict";
import test from "node:test";
import { discoverReads, queryRead } from "./plugin-reads.mjs";

const request = { serverId: "host", pluginId: "custom", id: "summary.v1", input: { limit: 2 } };
const read = {
  id: request.id,
  description: "Example",
  inputSchema: { type: "object" },
  outputSchema: { type: "object" },
};
function fixture() {
  return {
    calls: [],
    reads: [read],
    getLastServerInfoMessage: () => ({ serverId: "host" }),
    listPlugins: async () => [
      { id: "custom", status: "running", path: "private" },
      { id: "old", status: "running" },
      { id: "disabled", status: "disabled" },
      { id: "broken", status: "running" },
    ],
    async invokePluginRpc(plugin, method, args) {
      this.calls.push([plugin, method, args]);
      if (plugin === "old") throw new Error("Plugin old does not contribute RPC reads.describe.v1");
      if (plugin === "broken") throw new Error("private failure");
      assert.equal(plugin, "custom");
      if (method === "reads.describe.v1") return { reads: this.reads };
      assert.equal(method, "reads.query.v1");
      assert.deepEqual(args, { id: request.id, input: request.input });
      return { id: request.id, data: { items: [] }, private: "secret" };
    },
  };
}
test("discovers any opt-in plugin, omitting disabled, private and unsupported data", async () => {
  const client = fixture();
  assert.deepEqual(await discoverReads(client), {
    serverId: "host",
    providers: [{ pluginId: "custom", reads: [read] }],
    unavailable: ["broken"],
  });
  assert.equal(client.calls.length, 3);
  assert.deepEqual(await queryRead(client, request), {
    serverId: "host",
    pluginId: "custom",
    id: read.id,
    data: { items: [] },
  });
  client.reads = [];
  await assert.rejects(queryRead(client, request), /unavailable/);
  assert.equal(client.calls.at(-1)[1], "reads.describe.v1");
});
test("fails closed on host mismatch, auth denial, malformed catalogs and unadvertised actions", async () => {
  const client = fixture();
  await assert.rejects(queryRead(client, { ...request, serverId: "other" }));
  assert.equal(client.calls.length, 0);
  await assert.rejects(queryRead(client, { ...request, id: "watch.remove" }));
  for (const reads of [[read, read], [{}], null]) {
    client.reads = reads;
    await assert.rejects(queryRead(client, request));
  }
  assert.ok(client.calls.every(([, method]) => method === "reads.describe.v1"));
  client.listPlugins = async () => {
    throw new Error("unauthorized");
  };
  await assert.rejects(discoverReads(client), /unauthorized/);
});
test("rejects malformed or oversized read results", async () => {
  for (const result of [
    { id: "other", data: {} },
    { id: read.id, data: null },
    { id: read.id, data: { msg: "x".repeat(524288) } },
  ]) {
    const client = fixture();
    const invoke = client.invokePluginRpc.bind(client);
    client.invokePluginRpc = async (p, m, a) => (m === "reads.query.v1" ? result : invoke(p, m, a));
    await assert.rejects(queryRead(client, request), /Incompatible/);
  }
});
