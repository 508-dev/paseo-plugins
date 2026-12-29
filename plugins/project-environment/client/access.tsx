import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View, Pressable } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Modal, Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  commandApprovals,
  decideApproval,
  revokeDefaultAccess,
  setAccess,
  type Approval,
} from "../shared/environment";
import { ActionButton } from "./action-button";

type Context = { workspaceId: string; theme: PluginTheme };
type Choice = { name: string; askFirst?: boolean; proxyUrl?: string };
function useStyles(theme: PluginTheme) {
  return useMemo(
    () => ({
      card: {
        padding: 16,
        gap: 10,
        borderRadius: 10,
        borderColor: theme.colors.border,
        borderWidth: 1,
        backgroundColor: theme.colors.surface1,
      },
      title: { fontWeight: "600" as const, color: theme.colors.foreground, fontSize: 15 },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13 },
      code: {
        fontFamily: "monospace",
        fontSize: 13,
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface0,
        borderRadius: 6,
        padding: 10,
      },
      actions: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        flexWrap: "wrap" as const,
        gap: 8,
      },
      row: { flexDirection: "row" as const, alignItems: "center" as const, minHeight: 44, gap: 10 },
      name: { flex: 1, color: theme.colors.foreground, fontSize: 14 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
      group: { gap: 10 },
    }),
    [theme],
  );
}

export function WorkspaceApprovals({
  agentId,
  theme,
  host,
}: Pick<PluginTimelineItemProps, "agentId" | "theme" | "host">) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  return workspaceId ? (
    <ApprovalQueue
      key={host.id + ":" + workspaceId}
      theme={theme}
      hostId={host.id}
      workspaceId={workspaceId}
      footer
    />
  ) : null;
}

export function ChatApproval({
  agentId,
  theme,
  host,
  item,
}: PluginTimelineItemProps<{ approvalId: string }>) {
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  if (!workspaceId) return null;
  return (
    <ApprovalQueue
      theme={theme}
      hostId={host.id}
      workspaceId={workspaceId}
      approvalId={item.data.approvalId}
    />
  );
}

type QueueProps = Context & { hostId: string; approvalId?: string; footer?: boolean };

export function ApprovalQueue(props: QueueProps) {
  return <ScopedApprovalQueue key={JSON.stringify([props.hostId, props.workspaceId])} {...props} />;
}

function ScopedApprovalQueue({ theme, workspaceId, hostId, approvalId, footer }: QueueProps) {
  const read = useRpc(commandApprovals);
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ["environment-approvals", hostId, workspaceId],
    queryFn: () => read({ workspaceId }),
    refetchInterval: ({ state }) =>
      approvalId && state.data && !state.data.entries.some((entry) => entry.id === approvalId)
        ? false
        : 2000,
    gcTime: 0,
    // Give a brief outage a chance to recover before the next two-second poll.
    retry: 1,
    retryDelay: 250,
  });
  const styles = useStyles(theme);
  const { refetch } = query;
  const refresh = useCallback(async () => {
    await Promise.all([
      refetch(),
      cache.invalidateQueries({ queryKey: ["project-environment", hostId, workspaceId] }),
      cache.invalidateQueries({ queryKey: ["project-environment-catalogue", hostId] }),
    ]);
  }, [refetch, cache, hostId, workspaceId]);
  // With no cached data a new poll briefly returns to pending. Only a
  // successful read should end an ongoing failure across those polls.
  const failing =
    query.failureCount > 0 || query.isError || (query.isPending && query.errorUpdateCount > 0);
  const [showWarning, setShowWarning] = useState(false);
  useEffect(() => {
    if (!failing) {
      setShowWarning(false);
      return;
    }
    const timer = setTimeout(() => setShowWarning(true), 1000);
    return () => clearTimeout(timer);
  }, [failing]);
  if (failing && showWarning)
    return <Text style={styles.error}>Could not check command approvals. Retrying…</Text>;
  // A failed refresh must not offer actions from a stale approval list.
  const entries = failing
    ? undefined
    : query.data?.entries.filter((entry) =>
        footer ? entry.state === "pending" : !approvalId || entry.id === approvalId,
      );
  if (!entries?.length) {
    if (!approvalId) return null;
    return (
      <Text style={styles.detail}>
        Environment · Request {approvalId.slice(0, 8)} ·{" "}
        {query.isPending || failing ? "Checking access…" : "No longer active"}
      </Text>
    );
  }
  return (
    <View style={styles.group}>
      {entries.map((request) => (
        <ApprovalCard key={request.id} {...{ theme, workspaceId, request }} refresh={refresh} />
      ))}
    </View>
  );
}

function ApprovalCard({
  theme,
  workspaceId,
  request,
  refresh,
}: Context & { request: Approval; refresh(): Promise<unknown> }) {
  const styles = useStyles(theme);
  const decide = useRpc(decideApproval);
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const choose = useCallback(() => {
    setChoosing(true);
    setSelected([]);
  }, []);
  const cancel = useCallback(() => setChoosing(false), []);
  const select = useCallback(
    (name: string, checked: boolean) =>
      setSelected((prev) => (checked ? [...prev, name] : prev.filter((n) => n !== name))),
    [],
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const act = useCallback(
    async (decision: "once" | "timed" | "deny" | "always") => {
      setPending(true);
      setFailed(false);
      try {
        await decide({
          workspaceId,
          id: request.id,
          decision,
          names: decision === "always" ? selected : undefined,
        });
      } catch {
        setFailed(true);
      } finally {
        await refresh();
        setPending(false);
      }
    },
    [decide, workspaceId, request.id, refresh, selected],
  );
  const always = useCallback(() => void act("always"), [act]);
  const once = useCallback(() => void act("once"), [act]);
  const timed = useCallback(() => void act("timed"), [act]);
  const deny = useCallback(() => void act("deny"), [act]);
  const waiting = request.state === "pending";
  const selecting = waiting && choosing;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>
        {waiting
          ? "Run this command with workspace variables?"
          : request.state === "once"
            ? "Allowed once"
            : "Allowed for 10 minutes"}
      </Text>
      <Text style={styles.detail}>{request.cwd}</Text>
      <Text selectable style={styles.code}>
        {request.command}
      </Text>
      <Text style={styles.title}>{request.names.join(", ")}</Text>
      {!selecting && (
        <Text style={styles.detail}>
          {waiting
            ? "If you allow access, the command runs automatically and can send these values over the network."
            : request.state === "once"
              ? "Approved for this command only. The agent will continue automatically."
              : "The agent can reuse this grant for the same command until it expires."}
        </Text>
      )}
      <Text style={styles.detail}>
        Request {request.id.slice(0, 8)} · Expires{" "}
        {new Date(request.expiresAt).toLocaleTimeString()}
      </Text>
      {failed && (
        <Text style={styles.error}>
          Could not confirm this decision. Check the request and retry.
        </Text>
      )}
      {selecting ? (
        <View style={styles.group}>
          <Text style={styles.title}>Always allow in this workspace</Text>
          <Text style={styles.detail}>
            Future commands can read the selected raw values without asking, including after
            rotation. Other workspaces keep their settings. This command runs immediately with all
            listed variables.
          </Text>
          {request.eligible.map((name) => (
            <AccessRow
              key={name}
              theme={theme}
              name={name}
              checked={selected.includes(name)}
              toggle={select}
              disabled={pending}
              choosing
            />
          ))}
          <View style={styles.actions}>
            <ActionButton
              label="Always allow selected"
              variant="primary"
              theme={theme}
              onPress={always}
              disabled={!selected.length || pending}
            />
            <ActionButton label="Cancel" theme={theme} onPress={cancel} disabled={pending} />
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          {waiting && (
            <>
              <ActionButton
                theme={theme}
                label="Allow once"
                variant="primary"
                disabled={pending}
                onPress={once}
              />
              <ActionButton
                theme={theme}
                label="Allow for 10 minutes"
                disabled={pending}
                onPress={timed}
              />
              {request.eligible.length > 0 && (
                <ActionButton
                  label="Always allow…"
                  theme={theme}
                  onPress={choose}
                  disabled={pending}
                />
              )}
            </>
          )}
          <ActionButton
            theme={theme}
            label={waiting ? "Deny" : "Revoke"}
            disabled={pending}
            onPress={deny}
          />
        </View>
      )}
    </View>
  );
}

export function AccessSettings({
  theme,
  workspaceId,
  scope,
  variables,
  allowedDefaults,
  refresh,
}: Context & {
  scope: "workspace" | "project";
  variables: Choice[];
  allowedDefaults: string[];
  refresh(): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const apply = useRpc(setAccess);
  const styles = useStyles(theme);
  const editable = variables.filter((v) => !v.proxyUrl);
  const dismiss = useCallback(
    (next: boolean) => {
      if (pending) return;
      setOpen(next);
      setChanges({});
      setFailed(false);
    },
    [pending],
  );
  const toggle = useCallback(
    (name: string, value: boolean) => setChanges((prev) => ({ ...prev, [name]: value })),
    [],
  );
  const all = useCallback(
    (value: boolean) =>
      setChanges(
        Object.fromEntries(variables.filter((v) => !v.proxyUrl).map((v) => [v.name, value])),
      ),
    [variables],
  );
  const ask = useCallback(() => all(true), [all]);
  const automatic = useCallback(() => all(false), [all]);
  const updates = editable.filter(
    (v) => changes[v.name] !== undefined && changes[v.name] !== Boolean(v.askFirst),
  );
  const save = useCallback(async () => {
    setPending(true);
    setFailed(false);
    try {
      await apply({
        workspaceId,
        scope,
        changes: updates.map((v) => ({
          name: v.name,
          askFirst: changes[v.name],
          previous: Boolean(v.askFirst),
        })),
      });
      await refresh();
      setOpen(false);
      setChanges({});
    } catch {
      setFailed(true);
      await refresh();
    } finally {
      setPending(false);
    }
  }, [workspaceId, scope, apply, updates, changes, refresh]);
  const revoke = useRpc(revokeDefaultAccess);
  const reset = useCallback(
    async (name: string) => {
      setPending(true);
      setFailed(false);
      try {
        await revoke({ workspaceId, name });
        await refresh();
      } catch {
        setFailed(true);
      } finally {
        setPending(false);
      }
    },
    [revoke, workspaceId, refresh],
  );
  if (!editable.length && !allowedDefaults.length) return null;
  return (
    <>
      <ActionButton theme={theme} label="Agent access" onPress={show} />
      {open && (
        <Modal
          open
          title={
            scope === "project" ? "Agent access · Project defaults" : "Agent access · Workspace"
          }
          onOpenChange={dismiss}
        >
          <Modal.Content>
            {allowedDefaults.length > 0 && (
              <View style={styles.group}>
                <Text style={styles.title}>Always allowed · Inherited defaults</Text>
                <Text style={styles.detail}>
                  These project values are automatic in this workspace when there is no local
                  override.
                </Text>
                {allowedDefaults.map((name) => (
                  <InheritedRow key={name} {...{ name, theme, reset, pending }} />
                ))}
              </View>
            )}
            {editable.length > 0 && (
              <>
                {allowedDefaults.length > 0 && (
                  <Text style={styles.title}>
                    {scope === "project" ? "Project-wide settings" : "Workspace variables"}
                  </Text>
                )}
                <Text style={styles.detail}>
                  Checked variables require approval before a command can use them. Unchecked
                  variables are automatic. Protected credentials use their approved routes.
                </Text>
                <View style={styles.actions}>
                  <ActionButton
                    label="Ask for all"
                    theme={theme}
                    onPress={ask}
                    disabled={pending}
                  />
                  <ActionButton
                    label="Automatic for all"
                    theme={theme}
                    onPress={automatic}
                    disabled={pending}
                  />
                </View>
                <View>
                  {editable.map((v) => (
                    <AccessRow
                      key={v.name}
                      theme={theme}
                      name={v.name}
                      checked={changes[v.name] ?? Boolean(v.askFirst)}
                      toggle={toggle}
                      disabled={pending}
                    />
                  ))}
                </View>

                <ActionButton
                  label={pending ? "Saving…" : "Save access"}
                  variant="primary"
                  theme={theme}
                  disabled={pending || !updates.length}
                  onPress={save}
                />
              </>
            )}
            {failed && (
              <Text style={styles.error}>
                Could not save access. Review the current settings and retry.
              </Text>
            )}
          </Modal.Content>
        </Modal>
      )}
    </>
  );
}
function InheritedRow({
  name,
  theme,
  reset,
  pending,
}: {
  name: string;
  theme: PluginTheme;
  reset(name: string): void;
  pending: boolean;
}) {
  const styles = useStyles(theme);
  const revoke = useCallback(() => reset(name), [name, reset]);
  return (
    <View style={styles.row}>
      <Text style={styles.name}>{name}</Text>
      <ActionButton theme={theme} label="Restore Ask first" disabled={pending} onPress={revoke} />
    </View>
  );
}
function AccessRow({
  theme,
  name,
  checked,
  toggle,
  choosing = false,
  disabled,
}: {
  theme: PluginTheme;
  name: string;
  checked: boolean;
  toggle(name: string, value: boolean): void;
  choosing?: boolean;
  disabled: boolean;
}) {
  const styles = useStyles(theme);
  const change = useCallback(() => toggle(name, !checked), [name, checked, toggle]);
  const state = useMemo(() => ({ checked, disabled }), [checked, disabled]);
  return (
    <Pressable
      style={styles.row}
      accessibilityRole="checkbox"
      accessibilityState={state}
      disabled={disabled}
      onPress={change}
    >
      <Icon
        name={checked ? "SquareCheck" : "Square"}
        color={checked ? theme.colors.accent : theme.colors.foregroundMuted}
        size={18}
      />
      <Text style={styles.name}>{name}</Text>
      <Text style={styles.detail}>
        {choosing ? (checked ? "Always allow" : "Ask first") : checked ? "Ask first" : "Automatic"}
      </Text>
    </Pressable>
  );
}
