import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentListener, Agents } from "../client/agents";
import { createReplies } from "../client/replies";
import { contributeReplies } from "../client/reply-surfaces";

vi.mock("../client/reply-picker", () => ({ ReplyPicker: () => null }));
vi.mock("../client/messages", () => ({
  messages: { message: (key: string) => key },
}));

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  let listener: AgentListener | undefined;
  const statuses = new Map([["agent", "idle"]]);
  const workspaces = new Map([["agent", "workspace"]]);
  const release = vi.fn();
  const agents: Agents = {
    statuses,
    workspaces,
    listen(next) {
      listener = next;
      return release;
    },
    stop() {},
  };

  const composer = {
    prompt: "",
    setPrompt: vi.fn((text: string) => {
      composer.prompt = text;
    }),
    focus: vi.fn(async () => {}),
  };
  const rpc = vi.fn(async () => ({ replies: ["Check fonts first"] }));
  const refetch = vi.fn(async () => ({
    entries: [
      { item: { type: "user_message", text: "Fix fonts" } },
      { item: { type: "assistant_message", text: "Ready to merge?" } },
    ],
  }));
  const removePill = vi.fn();
  const addComposerPill = vi.fn(() => ({ remove: removePill, update: vi.fn() }));
  const client = {
    paseo: { agents: { ref: () => ({ timeline: { refetch } }) } },
    rpc,
    composers: () => [composer as unknown as PluginComposer],
    addComposerPill,
  } as unknown as PluginClientContext;
  const status = (next: string) => {
    statuses.set("agent", next);
    listener?.changed("agent");
  };
  return {
    client,
    composer,
    agents,
    rpc,
    refetch,
    release,
    addComposerPill,
    removePill,
    status,
    reset: () => listener?.reset(),
    remove() {
      statuses.delete("agent");
      workspaces.delete("agent");
      listener?.changed("agent");
    },
    finish() {
      status("running");
      status("idle");
    },
  };
}

describe("reply surfaces", () => {
  it("registers only the section on a patched app and cleans it up", async () => {
    const f = fixture();
    const removeSection = vi.fn();
    const addComposerSection = vi.fn(() => removeSection);
    const stop = contributeReplies(Object.assign(f.client, { addComposerSection }), f.agents);
    f.finish();
    await vi.waitFor(() => expect(f.rpc).toHaveBeenCalledTimes(1));
    expect(addComposerSection).toHaveBeenCalledExactlyOnceWith({
      id: "suggested-replies",
      Component: expect.any(Function),
    });
    expect(f.addComposerPill).not.toHaveBeenCalled();
    await stop();
    expect(removeSection).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it("registers the pill on stock Paseo and removes it on cleanup", async () => {
    const f = fixture();
    const stop = contributeReplies(f.client, f.agents);
    f.finish();
    await vi.waitFor(() =>
      expect(f.addComposerPill).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "replies", agentId: "agent", workspaceId: "workspace" }),
      ),
    );
    await stop();
    expect(f.removePill).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
});

describe("reply lifecycle", () => {
  function setup(inline = true) {
    const f = fixture();
    const replies = createReplies(f.client, f.agents, inline);
    const snapshot = () => replies.snapshot("agent");
    const ready = async () => {
      await vi.waitFor(() => expect(snapshot()?.kind).toBe("ready"));
      return snapshot()!;
    };
    return { ...f, replies, snapshot, ready };
  }

  it("generates once for an observed turn and skips an idle snapshot", async () => {
    const f = setup();
    f.reset();
    f.status("idle");
    expect(f.refetch).not.toHaveBeenCalled();
    f.status("initializing");
    f.finish();
    f.status("idle");
    await f.ready();
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      message: "Ready to merge?",
      userMessage: "Fix fonts",
    });
  });

  it("keeps a single retry in flight and replaces the error", async () => {
    const f = setup();
    f.rpc.mockRejectedValueOnce(new Error("Login required"));
    f.finish();
    await vi.waitFor(() =>
      expect(f.snapshot()).toEqual({
        kind: "error",
        detail: "Login required",
        retrying: false,
      }),
    );
    const error = f.snapshot()!;
    const pending = f.replies.retry("agent", error);
    expect(f.snapshot()).toMatchObject({ retrying: true });
    await f.replies.retry("agent", f.snapshot()!);
    await pending;
    await f.ready();
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });

  it.each(["new turn", "removal", "reconnect", "unload", "typing"] as const)(
    "drops a pending response on %s",
    async (reason) => {
      const f = setup();
      const pending = deferred<{ replies: string[] }>();
      f.rpc.mockReturnValueOnce(pending.promise);
      f.finish();
      await vi.waitFor(() => expect(f.rpc).toHaveBeenCalledTimes(1));
      const invalidate = {
        "new turn": () => f.status("running"),
        removal: f.remove,
        reconnect: f.reset,
        unload: f.replies.stop,
        typing: () => f.replies.dismiss("agent"),
      };
      invalidate[reason]();
      pending.resolve({ replies: ["Obsolete"] });
      await pending.promise;
      expect(f.snapshot()).toBeUndefined();
    },
  );

  it("rejects a choice from a previous turn even when the text repeats", async () => {
    const f = setup();
    f.finish();
    const old = await f.ready();
    f.finish();
    await f.ready();
    await expect(f.replies.accept("agent", old, "Check fonts first")).rejects.toThrow("current");
    expect(f.composer.setPrompt).not.toHaveBeenCalled();
  });

  it("skips inline generation over whitespace and keeps the stock picker available", async () => {
    const inline = setup();
    inline.composer.prompt = " ";
    inline.finish();
    expect(inline.refetch).not.toHaveBeenCalled();

    const stock = setup(false);
    stock.composer.prompt = " ";
    stock.finish();
    const state = await stock.ready();
    await expect(stock.replies.accept("agent", state, "Check fonts first")).rejects.toThrow(
      "Clear your draft",
    );
    expect(stock.composer.prompt).toBe(" ");
    expect(stock.snapshot()).toBe(state);
  });

  it("consumes the suggestion after writing and keeps the draft after a focus failure", async () => {
    const f = setup();
    f.finish();
    const state = await f.ready();
    const focus = deferred<void>();
    f.composer.focus.mockImplementationOnce(async () => {
      await focus.promise;
      throw new Error("Input refused focus");
    });
    const acceptance = f.replies.accept("agent", state, "Check fonts first");
    expect(f.snapshot()).toBeUndefined();
    expect(f.composer.prompt).toBe("Check fonts first");
    focus.resolve();
    await expect(acceptance).rejects.toThrow("Input refused focus");
    expect(f.composer.focus).toHaveBeenCalledExactlyOnceWith({
      selection: { start: 17, end: 17 },
    });
    expect(f.composer.prompt).toBe("Check fonts first");
  });
});
