import type { PluginClientContext } from "@getpaseo/plugin/client";
import { lastExchange, suggestRepliesRpc } from "../shared/suggestions";
import type { Agents } from "./agents";
import { ReplyInsertError, writeReply } from "./insert-reply";

export type ReplyState =
  | { kind: "ready"; replies: readonly string[] }
  | { kind: "error"; detail?: string; retrying: boolean };

const BUSY = new Set(["running", "initializing"]);
const TAIL = 30;

export function createReplies(
  client: Pick<PluginClientContext, "paseo" | "rpc" | "composers">,
  agents: Agents,
  inline: boolean,
) {
  const states = new Map<string, ReplyState>();
  const requests = new Map<string, symbol>();
  const statuses = new Map(agents.statuses);
  const listeners = new Set<(agentId: string) => void>();
  let stopped = false;

  const composer = (agentId: string) => client.composers({ agentId })[0];
  const isBusy = (agentId: string) => BUSY.has(agents.statuses.get(agentId) ?? "");
  const workspace = (agentId: string) => agents.workspaces.get(agentId);
  const notify = (agentId: string) => {
    for (const listener of listeners) listener(agentId);
  };

  function publish(agentId: string, state: ReplyState) {
    states.set(agentId, state);
    notify(agentId);
  }

  function dismiss(agentId: string) {
    requests.delete(agentId);
    if (states.delete(agentId)) notify(agentId);
  }

  async function suggest(agentId: string) {
    if (stopped || !workspace(agentId) || isBusy(agentId) || requests.has(agentId)) return;
    if (inline && composer(agentId)?.prompt.length) return dismiss(agentId);

    const request = Symbol();
    requests.set(agentId, request);
    const previous = states.get(agentId);
    if (previous?.kind === "error") publish(agentId, { ...previous, retrying: true });

    const canPublish = () => {
      if (requests.get(agentId) !== request) return false;
      if (inline && composer(agentId)?.prompt.length) {
        dismiss(agentId);
        return false;
      }
      return true;
    };

    try {
      const { entries } = await client.paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: TAIL });
      if (!canPublish()) return;
      const { message, userMessage } = lastExchange(
        entries.map(({ item }) => ({
          type: item.type,
          text: "text" in item && typeof item.text === "string" ? item.text : undefined,
        })),
      );
      const { replies } = message
        ? await client.rpc(suggestRepliesRpc, { message, userMessage })
        : { replies: [] };
      if (!canPublish()) return;
      if (replies.length) publish(agentId, { kind: "ready", replies });
      else dismiss(agentId);
    } catch (error) {
      if (!canPublish()) return;
      publish(agentId, {
        kind: "error",
        detail: error instanceof Error ? error.message : undefined,
        retrying: false,
      });
    } finally {
      if (requests.get(agentId) === request) requests.delete(agentId);
    }
  }

  const release = agents.listen({
    reset() {
      requests.clear();
      statuses.clear();
      for (const [id, status] of agents.statuses) statuses.set(id, status);
      // Initial snapshots and reconnects never generate for idle agents.
      for (const id of states.keys()) dismiss(id);
    },
    changed(agentId) {
      const wasBusy = BUSY.has(statuses.get(agentId) ?? "");
      const status = agents.statuses.get(agentId);
      if (status === undefined) statuses.delete(agentId);
      else statuses.set(agentId, status);
      if (!workspace(agentId) || isBusy(agentId)) return dismiss(agentId);
      if (wasBusy) void suggest(agentId);
      else if (states.has(agentId)) notify(agentId);
    },
  });

  return {
    workspace,
    subscribe(listener: (agentId: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: (agentId: string) => states.get(agentId),
    dismiss,
    async retry(agentId: string, expected: ReplyState) {
      if (expected.kind === "error" && states.get(agentId) === expected) await suggest(agentId);
    },
    async accept(agentId: string, expected: ReplyState, text: string) {
      if (isBusy(agentId)) throw new ReplyInsertError("newTurn", "The agent started another turn.");
      if (
        states.get(agentId) !== expected ||
        expected.kind !== "ready" ||
        !expected.replies.includes(text)
      )
        throw new ReplyInsertError("staleSuggestion", "This suggestion is no longer current.");
      const focus = writeReply(composer(agentId), text);
      // Consume the reply after a successful write, before focus can fail or another turn can end.
      if (states.get(agentId) === expected) dismiss(agentId);
      await focus();
    },
    stop() {
      stopped = true;
      release();
      requests.clear();
      statuses.clear();
      states.clear();
      listeners.clear();
    },
  };
}

export type Replies = ReturnType<typeof createReplies>;
