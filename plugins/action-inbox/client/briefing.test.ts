import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastFailure, recordFailure, runnerFailure } from "../server/briefing-diagnostics";
import { readBriefingStatus } from "../server/briefing";
import { briefingProviders } from "../server/briefing-providers";
import { candidates, facts, priorityRows } from "../shared/briefing-model";
import type { ActionRow, HostedPr } from "../shared/next-actions";
import { describe, expect, it, vi } from "vitest";
import { briefingCommand, createBriefingHandler, parseHighlights } from "../server/briefing";

function prRow(
  key: string,
  status?: HostedPr["watches"][number]["status"],
  lastError: string | null = null,
): ActionRow {
  return {
    key,
    pr: {
      hostId: "host",
      hostLabel: "Host",
      repository: "example/demo",
      number: 1,
      title: key,
      url: "https://github.com/example/demo/pull/1",
      status: "open",
      targets: [],
      issues: ["changesRequested"],
      watches: status ? [{ id: key, agentId: "agent", status, lastError }] : [],
    },
  };
}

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
  const pr = prRow("pr");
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

it("fills all available decision slots even when the model picks only PRs", () => {
  const rows = ["approval", "question", "attention"].map((kind, i) => ({
    key: String(i),
    agent: { kind, updatedAt: String(i) },
  })) as ActionRow[];
  const prs = [3, 4, 5].map((i) => prRow(String(i)));
  const items = candidates([...prs, ...rows]);
  expect(
    priorityRows(
      items,
      [3, 4, 5].map((index) => ({ index, sentence: "Fix conflict" })),
    ).map((x) => x.row.key),
  ).toEqual(["0", "1", "2"]);
});

it("keeps broken watches visible and reduces priority only for healthy watched issues", () => {
  const items = candidates([
    prRow("active", "watching"),
    prRow("manual"),
    prRow("broken", "watching", "Failed"),
  ]);
  expect(items.map((x) => x.key)).toEqual(["broken", "manual", "active"]);
  expect(
    priorityRows(items, [
      { index: 2, sentence: "Review feedback" },
      { index: 0, sentence: "Check watch" },
    ]).map((x) => x.row.key),
  ).toEqual(["broken", "manual"]);
  expect(priorityRows([prRow("active", "watching")])).toHaveLength(1);
});

describe("host briefing diagnostics", () => {
  it("classifies runner errors without returning output", () => {
    expect(runnerFailure({ killed: true }, "")).toBe("timeout");
    expect(runnerFailure({ code: "ENOENT" }, "")).toBe("unavailable");
    expect(runnerFailure({}, "Please sign in")).toBe("login");
    expect(runnerFailure({}, "You've hit your 5-hour limit")).toBe("limit");
    expect(runnerFailure({}, "sensitive text")).toBe("runner");
  });

  it("stores only the last sanitized failure, visible without generation", async () => {
    const root = await mkdtemp(join(tmpdir(), "briefing-"));
    vi.stubEnv("PASEO_HOME", root);
    try {
      const path = join(root, "plugins", "action-inbox-last-failure.json");
      const model = "claude/claude-haiku-5-5";
      const context = {
        paseo: {
          providers: {
            snapshot: async () => ({
              entries: ["codex", "claude"].map((provider) => ({
                provider,
                enabled: true,
                status: "ready",
                models: [
                  {
                    id: provider === "codex" ? "gpt-6.1-terra" : "claude-haiku-5-5",
                    label: "fixture",
                  },
                ],
              })),
            }),
          },
          config: { get: async () => ({ config: { metadataGeneration: { providers: [] } } }) },
        },
      } as unknown as Parameters<typeof readBriefingStatus>[1];
      expect(await readBriefingStatus({}, context)).toEqual({ model, lastFailure: null });
      await recordFailure("busy", null);
      await recordFailure(runnerFailure({}, "private inbox content, quota exceeded"), model);
      const failure = { model, at: expect.any(String), reason: "limit" };
      expect(await lastFailure()).toEqual(failure);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(failure);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect(await readBriefingStatus({}, context)).toEqual({ model, lastFailure: failure });
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});
