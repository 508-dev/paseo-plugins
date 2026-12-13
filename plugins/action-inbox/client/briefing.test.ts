import { candidates, facts } from "./briefing-model";
import type { ActionRow } from "./next-actions";
import { describe, expect, it } from "vitest";
import { parseHighlights } from "../server/briefing";

describe("generated briefing", () => {
  it("preserves ranked selections and binds them to actual candidates", () => {
    const result = [
      { index: 2, sentence: "Payments CI is failing." },
      { index: 0, sentence: "Storefront is waiting." },
    ];
    expect(parseHighlights(JSON.stringify(result), 3)).toEqual(result);
    expect(() => parseHighlights(JSON.stringify(result), 2)).toThrow();
  });

  it("rejects duplicate references, empty summaries, and unbounded prose", () => {
    const pick = { index: 0, sentence: "Review the release." };
    for (const entries of [[pick, pick], [], [{ ...pick, sentence: "x".repeat(181) }]]) {
      expect(() => parseHighlights(JSON.stringify(entries), 1)).toThrow();
    }
  });
});

it("includes the oldest pending decisions and reserves space for other work", () => {
  const approvals = Array.from({ length: 15 }, (_, i) => ({
    key: String(i),
    agent: {
      kind: "approval",
      updatedAt: new Date(i * 1000).toISOString(),
      projectName: "Demo",
      agentTitle: "Deploy",
      permission: { input: { command: "private command" } },
    },
  })) as unknown as ActionRow[];
  const pr = { key: "pr", pr: {} } as ActionRow;
  const shortlist = candidates([...approvals].reverse().concat(pr));
  expect(shortlist).toHaveLength(12);
  expect(shortlist[0]).toBe(approvals[0]);
  expect(shortlist).toContain(pr);
  expect(facts(approvals[0])).toEqual({
    kind: "approval",
    state: "approval",
    title: "Deploy",
    workspace: "Demo",
  });
});
