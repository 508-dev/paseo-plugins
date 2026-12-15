import { briefingProviders } from "../server/briefing-providers";
import { candidates, facts, priorityRows } from "./briefing-model";
import type { ActionRow } from "./next-actions";
import { describe, expect, it, vi } from "vitest";
import { briefingCommand, createBriefingHandler, parseHighlights } from "../server/briefing";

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

describe("briefing provider selection", () => {
  const entry = (provider: string, ids: string[]) => ({
    provider,
    status: "ready" as const,
    enabled: true,
    models: ids.map((id) => ({ provider, id, label: id })),
  });
  const terra = entry("codex", ["gpt-6.1-terra", "gpt-6.10-terra", "gpt-premium"]);
  const flash = entry("custom-gateway", ["gemini-3-flash"]);
  const haiku = entry("claude", ["claude-haiku-5-5"]);
  it("discovers current lightweight models across providers and skips unavailable hosts' models", () => {
    const entries = [
      terra,
      flash,
      { ...haiku, enabled: false },
      { ...haiku, status: "error" as const },
    ];
    expect(briefingProviders(entries, []).map((c) => [c.provider, c.model])).toEqual([
      ["codex", "gpt-6.10-terra"],
      ["custom-gateway", "gemini-3-flash"],
    ]);
  });
  it("honors a configured model ahead of detected defaults, skipping stale preferences", () => {
    const prefs = [
      { provider: "unknown" },
      { provider: "codex", model: "gone" },
      { provider: "custom-gateway", model: "gemini-3-flash" },
    ];
    expect(briefingProviders([haiku, flash], prefs).map((c) => c.model)).toEqual([
      "gemini-3-flash",
      "claude-haiku-5-5",
    ]);
  });
});

it("requires a tool-free runner before submitting inbox data", () => {
  expect(briefingCommand("codex", "gpt-6.1-terra")).toBeNull();
  expect(briefingCommand("custom", "test")).toBeNull();
  const claude = briefingCommand("claude", "haiku")!;
  expect(
    claude.args.slice(claude.args.indexOf("--tools"), claude.args.indexOf("--tools") + 2),
  ).toEqual(["--tools", ""]);
  expect(claude.args).toEqual(expect.arrayContaining(["--safe-mode", "--strict-mcp-config"]));
  expect(briefingCommand("pi", "google/gemini-flash")?.args).toEqual(
    expect.arrayContaining(["--no-tools", "--no-extensions"]),
  );
});

it("allows a filter switch during generation and reuses each filter's result", async () => {
  const result = { model: "fixture", picks: [{ index: 0, sentence: "Review the release." }] };
  const generate = vi.fn(async () => result);
  const brief = createBriefingHandler(generate);
  const context = {} as Parameters<typeof brief>[1];
  const first = {
    locale: "en",
    items: [{ kind: "approval" as const, workspace: "Demo", title: "Release", state: "waiting" }],
  };
  const second = { ...first, items: [{ ...first.items[0], workspace: "Storefront" }] };
  const inFlight = brief(first, context);
  expect(brief(first, context)).toBe(inFlight);
  await Promise.all([inFlight, brief(second, context)]);
  expect(await brief(first, context)).toEqual(result);
  expect(generate).toHaveBeenCalledTimes(2);
});

it("pins a missing decision and keeps the briefing to three clickable rows", () => {
  const items = ["question", "review", "review", "review"].map((kind, i) => ({
    key: String(i),
    agent: { kind },
  })) as ActionRow[];
  const picks = [3, 1, 2].map((index) => ({ index, sentence: String(index) }));
  expect(priorityRows(items, picks).map(({ row, sentence }) => [row.key, sentence])).toEqual([
    ["0", ""],
    ["3", "3"],
    ["1", "1"],
  ]);
  expect(
    priorityRows(items, [picks[0], { index: 0, sentence: "Question" }]).map((x) => x.row.key),
  ).toEqual(["0", "3"]);
  expect(priorityRows(items.slice(1))).toHaveLength(3);
});
