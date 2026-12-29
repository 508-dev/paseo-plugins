import { expect, it } from "vitest";
import { describe, describeReads, queryRead, summarize } from "./reads.js";

it("publishes counts without watch payloads or actions", () => {
  const [read] = describeReads.output.parse(describe()).reads;
  expect(read.id).toBe("watches.summary.v1");
  expect(read.inputSchema).toMatchObject({ properties: { workspaceId: { type: "string" } } });
  const request = { id: read.id, input: { workspaceId: "loop" } };
  expect(queryRead.input.parse(request)).toEqual(request);
  expect(() => queryRead.input.parse({ ...request, id: "watch.resume" })).toThrow();
  expect(() => queryRead.input.parse({ ...request, input: { action: "retry" } })).toThrow();
  const watches = [
    { workspaceId: "loop", status: "paused", lastError: "private details" },
    { workspaceId: "other", status: "uncertain", lastError: null },
    { status: "watching", lastError: null },
  ] as const;
  const data = summarize([...watches], "loop");
  expect(queryRead.output.parse({ id: read.id, data }).data).toEqual({
    workspaceId: "loop",
    paused: 1,
    uncertain: 0,
    watching: 0,
    closed: 0,
    withErrors: 1,
  });
  expect(summarize([...watches])).toMatchObject({ uncertain: 1, watching: 1 });
  expect(summarize([...watches], "empty")).toMatchObject({ paused: 0, withErrors: 0 });
});
