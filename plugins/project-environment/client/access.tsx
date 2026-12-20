import { useCallback, useMemo, useState } from "react";
import { Text, View, Pressable } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, Icon } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { commandApprovals, decideApproval, setAccess, type Approval } from "../shared/environment";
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

export function ApprovalQueue({ theme, workspaceId, hostId }: Context & { hostId: string }) {
  const read = useRpc(commandApprovals);
  const query = useQuery({
    queryKey: ["environment-approvals", hostId, workspaceId],
    queryFn: () => read({ workspaceId }),
    refetchInterval: 4000,
    gcTime: 0,
    retry: false,
  });
  const styles = useStyles(theme);
  if (query.isError)
    return <Text style={styles.error}>Could not check command approvals. Retrying…</Text>;
  if (!query.data?.entries.length) return null;
  return (
    <View style={styles.group}>
      {query.data.entries.map((request) => (
        <ApprovalCard
          key={request.id}
          {...{ theme, workspaceId, request }}
          refresh={query.refetch}
        />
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
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const act = useCallback(
    async (decision: "once" | "timed" | "deny") => {
      setPending(true);
      setFailed(false);
      try {
        await decide({ workspaceId, id: request.id, decision });
      } catch {
        setFailed(true);
      } finally {
        await refresh();
        setPending(false);
      }
    },
    [decide, workspaceId, request.id, refresh],
  );
  const once = useCallback(() => void act("once"), [act]);
  const timed = useCallback(() => void act("timed"), [act]);
  const deny = useCallback(() => void act("deny"), [act]);
  const waiting = request.state === "pending";
  return (
    <View style={styles.card}>
      <Text style={styles.title}>
        {waiting
          ? "Allow this command?"
          : request.state === "once"
            ? "Allowed once"
            : "Allowed for 10 minutes"}
      </Text>
      <Text style={styles.detail}>{request.cwd}</Text>
      <Text selectable style={styles.code}>
        {request.command}
      </Text>
      <Text style={styles.title}>{request.names.join(", ")}</Text>
      <Text style={styles.detail}>
        The command receives these values and can send them over the network. Approval applies to
        this exact command on retry.
      </Text>
      <Text style={styles.detail}>
        Request {request.id.slice(0, 8)} · Expires{" "}
        {new Date(request.expiresAt).toLocaleTimeString()}
      </Text>
      {failed && (
        <Text style={styles.error}>
          Could not confirm this decision. Check the request and retry.
        </Text>
      )}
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
          </>
        )}
        <ActionButton
          theme={theme}
          label={waiting ? "Deny" : "Revoke"}
          disabled={pending}
          onPress={deny}
        />
      </View>
    </View>
  );
}

export function AccessSettings({
  theme,
  workspaceId,
  scope,
  variables,
  refresh,
}: Context & { scope: "workspace" | "project"; variables: Choice[]; refresh(): Promise<void> }) {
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
  if (!editable.length) return null;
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
            <Text style={styles.detail}>
              Checked variables require approval before a command can use them. Unchecked variables
              are automatic. Protected credentials use their approved routes.
            </Text>
            <View style={styles.actions}>
              <ActionButton label="Ask for all" theme={theme} onPress={ask} disabled={pending} />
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
            {failed && (
              <Text style={styles.error}>
                Could not save access. Review the current settings and retry.
              </Text>
            )}
            <ActionButton
              label={pending ? "Saving…" : "Save access"}
              variant="primary"
              theme={theme}
              disabled={pending || !updates.length}
              onPress={save}
            />
          </Modal.Content>
        </Modal>
      )}
    </>
  );
}
function AccessRow({
  theme,
  name,
  checked,
  toggle,
  disabled,
}: {
  theme: PluginTheme;
  name: string;
  checked: boolean;
  toggle(name: string, value: boolean): void;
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
      <Text style={styles.detail}>{checked ? "Ask first" : "Automatic"}</Text>
    </Pressable>
  );
}
