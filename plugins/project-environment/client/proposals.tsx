import { vaultChange } from "../shared/vault";
import { Impact } from "./vault";
import type { z } from "zod";
import { useState, useMemo, useCallback } from "react";
import { View, Text, Pressable } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useWorkspace,
  useRpc,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQueueRead } from "./queue-read";
import { useQueryClient } from "@tanstack/react-query";
import {
  pendingVariables,
  decideVariables,
  revealProposal,
  generateProposal,
  type Proposal,
  type ExpiredProposal,
  type Decision,
} from "../shared/proposals";
import { ActionButton } from "./action-button";
import { Field } from "./field";

type Context = { workspaceId: string; hostId: string; theme: PluginTheme };
type Row = Decision["selected"][number] & { checked: boolean };
const line = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 } as const;

const group = { gap: 10 };
function useStyles({ colors }: PluginTheme) {
  return useMemo(() => {
    const title = { color: colors.foreground, fontWeight: "600", fontSize: 15 } as const;
    return {
      detail: { color: colors.foregroundMuted, fontSize: 13 },
      danger: { color: colors.statusDanger, fontSize: 13 },
      title,
      heading: { ...title, fontSize: 17 },
      name: { ...title, flex: 1 },
      card: {
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 12,
        backgroundColor: colors.surface1,
        padding: 16,
        gap: 12,
      },
      code: {
        color: colors.foreground,
        backgroundColor: colors.surface0,
        padding: 10,
        fontFamily: "monospace",
      },
      row: { borderTopWidth: 1, borderColor: colors.border, paddingTop: 10, gap: 7 },
      check: {
        flexDirection: "row" as const,
        flex: 1,
        alignItems: "center" as const,
        gap: 8,
        minHeight: 40,
      },
    };
  }, [colors]);
}
type FooterProps = Pick<PluginTimelineItemProps, "agentId" | "host" | "theme">;
export function WorkspaceProposals({ agentId, host, theme }: FooterProps) {
  const workspaceId = useAgent(agentId, (a) => a.workspaceId);
  return workspaceId ? (
    <ProposalQueue
      key={host.id + ":" + workspaceId}
      theme={theme}
      workspaceId={workspaceId}
      hostId={host.id}
      footer
    />
  ) : null;
}

function ExpiredRequests({ entries, theme }: { entries: ExpiredProposal[]; theme: PluginTheme }) {
  const styles = useStyles(theme);
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((v) => !v), []);
  const shown = expanded ? entries : entries.slice(0, 1);
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Expired variable requests · {entries.length}</Text>
      {shown.map((entry) => (
        <View key={entry.id}>
          <Text style={styles.title}>{entry.names.join(", ")}</Text>
          <Text style={styles.detail}>
            Expired {new Date(entry.expiresAt).toLocaleString()} · {entry.id.slice(0, 8)}
          </Text>
        </View>
      ))}
      <Text style={styles.detail}>Nothing was saved. Ask the agent to submit a new request.</Text>
      {entries.length > 1 && (
        <ActionButton
          theme={theme}
          onPress={toggle}
          label={expanded ? "Show latest only" : "Show all expired requests"}
        />
      )}
    </View>
  );
}

export function ChatProposal({
  agentId,
  host,
  theme,
  item,
}: PluginTimelineItemProps<{ proposalId: string }>) {
  const workspaceId = useAgent(agentId, (a) => a.workspaceId);
  return workspaceId ? (
    <ProposalQueue
      workspaceId={workspaceId}
      hostId={host.id}
      theme={theme}
      proposalId={item.data.proposalId}
    />
  ) : null;
}
type ProposalQueueProps = Context & { proposalId?: string; footer?: boolean };
export function ProposalQueue(props: ProposalQueueProps) {
  return <ScopedProposalQueue key={JSON.stringify([props.hostId, props.workspaceId])} {...props} />;
}
function ScopedProposalQueue({ proposalId, footer, ...ctx }: ProposalQueueProps) {
  const { workspaceId, hostId, theme } = ctx;
  const styles = useStyles(theme);
  const list = useRpc(pendingVariables);
  const { query, failing, showWarning } = useQueueRead({
    queryKey: ["environment-proposals", hostId, workspaceId],
    queryFn: () => list({ workspaceId }),
    refetchInterval: ({ state }) =>
      proposalId && state.data && !state.data.entries.some((p) => p.id === proposalId)
        ? false
        : 4000,
  });
  const [receipt, setReceipt] = useState("");
  const entries = query.data?.entries.filter((p) => !proposalId || proposalId === p.id);
  const expired = footer
    ? undefined
    : query.data?.expired?.filter((p) => !proposalId || proposalId === p.id);
  const warning = showWarning && (!footer || !!entries?.length) && (
    <Text style={styles.danger}>
      {entries?.length
        ? "Project Environment couldn’t refresh these changes. Your edits are here while it checks again."
        : "Project Environment can’t show suggested changes to your settings. It’ll check again automatically."}
    </Text>
  );
  if (warning && !entries?.length && !expired?.length) return warning;
  if (!entries?.length && !expired?.length)
    return proposalId ? (
      <Text style={styles.detail}>
        {query.isPending || failing
          ? "Checking proposal…"
          : receipt || "Variable proposal closed or expired"}
      </Text>
    ) : receipt ? (
      <Text style={styles.detail}>{receipt}</Text>
    ) : null;
  return (
    <View style={group}>
      {warning}
      {entries?.map((p) => (
        <Review key={p.id} {...ctx} proposal={p} onResult={setReceipt} />
      ))}
      {!!receipt && <Text style={styles.detail}>{receipt}</Text>}
      {!!expired?.length && <ExpiredRequests entries={expired} theme={theme} />}
    </View>
  );
}

function Review({
  workspaceId,
  hostId,
  theme,
  proposal,
  onResult,
}: Context & { proposal: Proposal; onResult(message: string): void }) {
  const { id, rows, command } = proposal;
  const rotate = useRpc(vaultChange);
  const [review, show] = useState<z.infer<typeof vaultChange.output>>();
  const projectless = useWorkspace(workspaceId, (w) => w.projectId === null);
  const decide = useRpc(decideVariables);
  const generate = useRpc(generateProposal);
  const reveal = useRpc(revealProposal);
  const cache = useQueryClient();
  const [scope, setScope] = useState<Decision["scope"]>("workspace");
  const [draft, setDraft] = useState<Row[]>(() =>
    rows.map((r) => ({
      name: r.name,
      description: r.description,
      askFirst: true,
      checked: r.workspace !== "protected",
      overwrite: false,
    })),
  );
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const colors = theme.colors;
  const styles = useStyles(theme);
  const { detail } = styles;
  const selected = useMemo(() => draft.filter((r) => r.checked), [draft]);
  const conflicts = useMemo(
    () => rows.filter((r, i) => draft[i].checked && r[scope] !== "new"),
    [rows, draft, scope],
  );
  const valid =
    selected.length > 0 && selected.every((r) => r.value !== "" && r.description.length <= 500);
  const change = useCallback((i: number, patch: Partial<Row>) => {
    setDraft((prev) => prev.map((row, index) => (index === i ? { ...row, ...patch } : row)));
    setConfirm(false);
  }, []);
  const destination = useCallback(
    (next: Decision["scope"]) => {
      if (scope === next) return;
      setScope(next);
      setConfirm(false);
      setEditing(undefined);
      setDraft((prev) =>
        prev.map((r, i) => ({ ...r, checked: r.checked && rows[i][next] !== "protected" })),
      );
    },
    [scope, rows],
  );
  const edit = useCallback(
    async (i: number) => {
      const row = draft[i];
      if (editing === row.name) {
        setEditing(undefined);
        return;
      }
      setBusy(true);
      setError("");
      try {
        if (row.value === undefined) change(i, await reveal({ workspaceId, id, name: row.name }));
        setEditing(row.name);
      } catch {
        setError("Value unavailable. Check whether the proposal expired.");
      } finally {
        setBusy(false);
      }
    },
    [draft, editing, change, reveal, workspaceId, id],
  );
  const act = useCallback(
    async (action: "save" | "reject" | "generate") => {
      if (action === "save" && conflicts.length && !confirm) {
        setConfirm(true);
        return;
      }
      setBusy(true);
      setError("");
      try {
        if (action === "generate") await generate({ workspaceId, id });
        else {
          const chosen =
            action === "reject"
              ? []
              : selected.map(({ name, value, description, askFirst }) => ({
                  name,
                  value,
                  description,
                  askFirst,
                  overwrite: confirm && conflicts.some((r) => r.name === name),
                }));
          await decide({ workspaceId, id, scope, selected: chosen });
          onResult(
            chosen.length
              ? `Saved to ${scope === "project" ? "project defaults" : "this workspace"} · ${chosen.map((v) => v.name).join(", ")}`
              : "Variable proposal rejected",
          );
        }
      } catch {
        const message =
          action === "generate"
            ? "Generation failed. Check the command before proposing again."
            : "Could not apply this proposal. Check for changes or expiry and request a new proposal.";
        setError(message);
        onResult(message);
        setConfirm(false);
      } finally {
        await Promise.all(
          [
            ["environment-proposals", hostId, workspaceId],
            ["project-environment", hostId],
            ["project-environment-catalogue", hostId],
          ].map((queryKey) => cache.invalidateQueries({ queryKey })),
        );
        setBusy(false);
      }
    },
    [
      conflicts,
      confirm,
      generate,
      workspaceId,
      id,
      selected,
      decide,
      scope,
      onResult,
      hostId,
      cache,
    ],
  );
  const destinations = useMemo(
    () => ({ workspace: () => destination("workspace"), project: () => destination("project") }),
    [destination],
  );
  const handlers = useMemo(
    () =>
      draft.map((r, i) => ({
        state: { checked: r.checked, disabled: rows[i][scope] === "protected" || busy },
        check: () => change(i, { checked: !r.checked }),
        edit: () => void edit(i),
        value: (value: string) => change(i, { value }),
        description: (description: string) => change(i, { description }),
        ask: () => change(i, { askFirst: true }),
        automatic: () => change(i, { askFirst: false }),
      })),
    [draft, rows, scope, busy, change, edit],
  );
  const submit = useCallback(() => void act(command ? "generate" : "save"), [act, command]);
  const dismiss = useCallback(
    () => (confirm ? setConfirm(false) : void act("reject")),
    [act, confirm],
  );
  const approve = useCallback(async () => {
    setBusy(true);
    setError("");
    const args = {
      target: { kind: "workspace" as const, workspaceId },
      name: rows[0].name,
      proposalId: id,
    };
    try {
      const result = await rotate(
        review?.revision
          ? { ...args, action: "update", revision: review.revision }
          : { ...args, action: "reviewUpdate" },
      );
      if (result.status === "review") show(result);
      else if (result.status === "saved") onResult("1Password field updated");
      else if (result.status === "uncertain")
        onResult("Write unconfirmed. Check 1Password before retrying.");
      else setError("Review expired or access changed. Request a new proposal.");
    } catch {
      setError("Check 1Password before requesting another update.");
      show(undefined);
    } finally {
      setBusy(false);
      void cache.invalidateQueries({ queryKey: ["environment-proposals", hostId, workspaceId] });
    }
  }, [workspaceId, rows, id, rotate, review, onResult, hostId, cache]);
  if (proposal.vaultUpdate && !command)
    return (
      <View style={styles.card}>
        <Text style={styles.heading}>Update 1Password · {rows[0].name}</Text>
        <Text style={detail}>
          {proposal.cwd} · {proposal.vaultUpdate} · Expires{" "}
          {new Date(proposal.expiresAt).toLocaleTimeString()}
        </Text>
        <Text style={detail}>{rows[0].description}</Text>
        {review && <Impact theme={theme} review={review} />}
        {!!error && <Text style={styles.danger}>{error}</Text>}
        <View style={line}>
          <ActionButton theme={theme} label="Reject" onPress={dismiss} disabled={busy} />
          <ActionButton
            theme={theme}
            label={review ? "Approve update" : "Review field"}
            onPress={approve}
            disabled={busy || !!error}
            variant="primary"
          />
        </View>
      </View>
    );
  return (
    <View style={styles.card}>
      <Text style={styles.heading}>
        {command ? "Generate environment variable" : "Save environment variable"}
        {rows.length > 1 ? "s" : ""}
      </Text>
      <Text style={detail}>
        {proposal.cwd} · Expires {new Date(proposal.expiresAt).toLocaleTimeString()}
      </Text>
      {command ? (
        <>
          <Text style={styles.title}>{rows.map((r) => r.name).join(", ")}</Text>
          <Text style={detail}>
            Step 1 of 2 · Run the command to preview the result. You’ll choose what to save next.
          </Text>
          <Text selectable style={styles.code}>
            {command}
          </Text>
          <Text style={detail}>
            This command can change files and use the network. Paseo won’t inject saved variables.
          </Text>
        </>
      ) : (
        <>
          <View style={line}>
            {(["workspace", "project"] as const)
              .filter((s) => !projectless || s === "workspace")
              .map((s) => (
                <ActionButton
                  theme={theme}
                  key={s}
                  label={s === "project" ? "Project defaults" : "This workspace"}
                  selected={s === scope}
                  variant={s === scope ? "primary" : "outline"}
                  disabled={busy}
                  onPress={destinations[s]}
                />
              ))}
          </View>
          {scope === "project" && (
            <Text style={detail}>
              All workspaces inherit these values unless they have overrides.
            </Text>
          )}
          {rows.map((row, i) => {
            const r = draft[i],
              blocked = row[scope] === "protected";
            return (
              <View key={row.name} style={styles.row}>
                <View style={line}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={handlers[i].state}
                    disabled={blocked || busy}
                    onPress={handlers[i].check}
                    style={styles.check}
                  >
                    <Icon
                      name={r.checked ? "SquareCheck" : "Square"}
                      color={r.checked ? colors.accent : colors.foregroundMuted}
                      size={19}
                    />
                    <Text style={styles.name}>{r.name}</Text>
                  </Pressable>
                  {r.checked && (
                    <ActionButton
                      theme={theme}
                      label={editing === r.name ? "Done" : "Edit"}
                      disabled={busy}
                      onPress={handlers[i].edit}
                    />
                  )}
                </View>
                {row[scope] !== "new" && (
                  <Text style={styles.danger}>
                    {blocked
                      ? "Protected · cannot replace"
                      : row[scope] === "override"
                        ? "Overrides a project default"
                        : "Replaces an existing value"}
                  </Text>
                )}
                {editing === r.name && r.checked ? (
                  <>
                    <Field
                      theme={theme}
                      label="Proposed value"
                      secure
                      value={r.value ?? ""}
                      onChangeText={handlers[i].value}
                      disabled={busy}
                    />
                    <Field
                      theme={theme}
                      label="Description"
                      value={r.description}
                      onChangeText={handlers[i].description}
                      disabled={busy}
                    />
                  </>
                ) : (
                  <Text style={detail}>•••••••• {r.description}</Text>
                )}
                {r.checked && (
                  <View style={line}>
                    <Text style={detail}>Agent access</Text>
                    <ActionButton
                      theme={theme}
                      label={r.askFirst ? "✓ Ask first" : "Ask first"}
                      selected={r.askFirst}
                      disabled={busy}
                      onPress={handlers[i].ask}
                    />
                    <ActionButton
                      theme={theme}
                      label={r.askFirst ? "Automatic" : "✓ Automatic"}
                      selected={!r.askFirst}
                      disabled={busy}
                      onPress={handlers[i].automatic}
                    />
                  </View>
                )}
              </View>
            );
          })}
          {selected.some((v) => !v.askFirst) && (
            <Text style={detail}>Commands can read automatic values without approval.</Text>
          )}
          {selected.length < rows.length && (
            <Text style={detail}>Saving discards unselected proposals.</Text>
          )}
          {confirm && (
            <Text style={styles.danger}>
              Replace or override {conflicts.map((r) => r.name).join(", ")} with the selected values
              and access settings?
            </Text>
          )}
        </>
      )}
      {!!error && <Text style={styles.danger}>{error}</Text>}
      <View style={line}>
        <ActionButton
          theme={theme}
          disabled={busy || (!command && !valid)}
          variant={confirm ? "destructive" : "primary"}
          label={
            busy
              ? "Working…"
              : command
                ? "Run command & preview"
                : confirm
                  ? "Confirm overwrite"
                  : rows.length === 1
                    ? "Save"
                    : `Save selected (${selected.length})`
          }
          onPress={submit}
        />
        <ActionButton
          theme={theme}
          label={confirm ? "Cancel" : "Reject"}
          disabled={busy}
          onPress={dismiss}
        />
      </View>
    </View>
  );
}
