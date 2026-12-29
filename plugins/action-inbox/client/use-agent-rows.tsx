import { useEffect, useState, useSyncExternalStore } from "react";
import { getPaseoClient, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { inboxPreferences } from "../shared/preferences";
import {
  isUnread,
  markRead,
  respondToCard,
  type PermissionAction,
  type InboxCard,
} from "../shared/inbox-model";
import { createApprovalStore } from "./inbox-approvals";
import { InboxRow, InboxActions, approvalActions } from "./inbox-row";
import { useInbox } from "./use-inbox";

export function useAgentRows({ theme, layout, navigation }: PluginScreenProps) {
  const [receipt, setReceipt] = useState<{
    label: "didAllow" | "didDeny" | "didRead" | "didUnread";
    item: string;
  } | null>(null);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(null), 6000);
    return () => clearTimeout(timer);
  }, [receipt]);
  function confirm(card: InboxCard, label: NonNullable<typeof receipt>["label"]) {
    const detail = card.permission?.detail;
    const request =
      detail?.type === "edit"
        ? detail.filePath.split(/[\\/]/).pop()
        : card.permission?.description || card.permission?.title;
    setReceipt({
      label,
      item: [card.workspaceName ?? card.agentTitle, request].filter(Boolean).join(" · "),
    });
  }
  const inbox = useInbox();
  const preferences = useSettings(inboxPreferences);
  const [approvalStore] = useState(createApprovalStore);
  const approvals = useSyncExternalStore(
    approvalStore.subscribe,
    approvalStore.getSnapshot,
    approvalStore.getSnapshot,
  );
  useEffect(() => {
    if (approvals.size > 0) approvalStore.prune(new Set(inbox.cards.map(({ key }) => key)));
  }, [approvalStore, approvals, inbox.cards]);
  const readReady = preferences.status === "ready";
  const read = readReady ? preferences.values.readTokens : {};
  const showFailures = readReady && preferences.values.showFailures;
  const showSubagents = readReady && preferences.values.showSubagents;
  const visibility = { showFailures, showSubagents };
  async function setRead(cards: InboxCard[], value: boolean) {
    cards = cards.filter((c) => !inbox.stale.has(c.hostId));
    if (!cards.length || preferences.status !== "ready" || preferences.saving) return;
    const next = value
      ? markRead(preferences.values.readTokens, cards)
      : { ...preferences.values.readTokens };
    if (!value) for (const card of cards) delete next[card.key];
    return preferences.save({ ...preferences.values, readTokens: next }, preferences.revision);
  }

  function openAgent(card: InboxCard) {
    if (!navigation?.openAgent || inbox.stale.has(card.hostId)) return;
    void setRead([card], true);
    navigation.openAgent({ agentId: card.agentId, serverId: card.hostId });
  }

  function approvalProps(card: InboxCard) {
    return {
      approval: approvals.get(card.key),
      onRespond: (action: PermissionAction) =>
        void approvalStore.run(card.key, action.id, async () => {
          try {
            await respondToCard(card, action, () =>
              getPaseoClient(card.hostId).agents.ref(card.agentId),
            );
            confirm(card, action.behavior === "allow" ? "didAllow" : "didDeny");
          } finally {
            await inbox.refreshHost(card.hostId);
          }
        }),
    };
  }
  function renderApproval(card: InboxCard) {
    const actions = approvalActions(card);
    return actions.length ? (
      <InboxActions
        priority
        card={card}
        theme={theme}
        compact={layout.compact}
        actions={actions}
        {...approvalProps(card)}
      />
    ) : null;
  }
  async function toggleRead(card: InboxCard) {
    const value = isUnread(card, read);
    if (await setRead([card], value)) confirm(card, value ? "didRead" : "didUnread");
  }
  function renderAgent(card: InboxCard) {
    return (
      <InboxRow
        card={card}
        theme={theme}
        compact={layout.compact}
        tapToOpen={layout.compact || layout.platform === "ios" || layout.platform === "android"}
        unread={readReady ? isUnread(card, read) : null}
        readDisabled={!readReady || preferences.saving}
        onToggleRead={() => toggleRead(card)}
        onOpen={navigation?.openAgent ? () => openAgent(card) : undefined}
        {...approvalProps(card)}
      />
    );
  }
  return {
    receipt,
    inbox,
    preferences,
    readReady,
    read,
    visibility,
    showFailures,
    showSubagents,
    setRead,
    toggleRead,
    openAgent: navigation?.openAgent ? openAgent : undefined,
    renderApproval,
    renderAgent,
  };
}
