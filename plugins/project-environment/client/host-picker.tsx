import { useCallback, useMemo, useRef, useState, useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import {
  getPaseoClient,
  useHosts,
  usePaseo,
  useRpc,
  useTranslation,
  type PluginWorkspacePanelProps,
  type PluginHostSummary,
} from "@getpaseo/plugin/client";
import { Icon, Modal, copyText } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { bulkPasteLimit, readVariableValue, type VariableTarget } from "../shared/environment";
import { messages } from "./messages";
import { ActionButton } from "./action-button";
import { matchingWorkspaces, repositoryKey } from "./host-matching";

type Panel = Pick<PluginWorkspacePanelProps, "host" | "theme" | "navigation" | "workspaceId">;
type Props = Panel & { target: VariableTarget | null; names: string[] };

export function HostPicker(props: Props) {
  const { host, theme, navigation } = props;
  const configured = useHosts();
  const hosts = useMemo(
    () => configured.filter((h) => h.serverId !== host.id),
    [configured, host.id],
  );
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const styles = useMemo(
    () => ({
      trigger: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        minHeight: 36,
        flexShrink: 1,
      },
      label: { color: theme.colors.foregroundMuted, fontSize: 13, flexShrink: 1 },
    }),
    [theme],
  );
  const enabled = Boolean(navigation && hosts.length);
  return (
    <>
      <Pressable
        style={styles.trigger}
        accessibilityRole={enabled ? "button" : "text"}
        disabled={!enabled}
        onPress={show}
      >
        <Icon name="Server" size={15} color={theme.colors.foregroundMuted} />
        <Text style={styles.label}>{host.label}</Text>
        {enabled && <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />}
      </Pressable>
      {open && <HostDialog {...props} hosts={hosts} setOpen={setOpen} />}
    </>
  );
}

function HostDialog({
  host,
  theme,
  workspaceId,
  navigation,
  target,
  names,
  hosts,
  setOpen,
}: Props & { hosts: PluginHostSummary[]; setOpen(open: boolean): void }) {
  const { t } = useTranslation(messages);
  const local = usePaseo();
  const read = useRpc(readVariableValue);
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState<"idle" | "pending" | "copied" | "failed">("idle");
  useEffect(() => {
    setSelected((current) =>
      current.some((name) => !names.includes(name))
        ? current.filter((name) => names.includes(name))
        : current,
    );
  }, [names]);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const repo = useQuery({
    queryKey: ["environment-repo", host.id, workspaceId],
    queryFn: async () =>
      repositoryKey((await local.workspaces.ref(workspaceId).refresh())?.gitRuntime?.remoteUrl),
    retry: false,
  });
  const repository = repo.data;
  const styles = useMemo(
    () => ({
      title: { fontWeight: "600" as const, color: theme.colors.foreground, fontSize: 14 },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13 },
      group: { gap: 6 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, minHeight: 40 },
      name: { flex: 1, color: theme.colors.foreground, fontSize: 14 },
    }),
    [theme],
  );
  const toggle = useCallback((name: string) => {
    setStatus("idle");
    setSelected((current) =>
      current.includes(name) ? current.filter((n) => n !== name) : [...current, name],
    );
  }, []);
  const allSelected = names.every((name) => selected.includes(name));
  const toggleAll = useCallback(() => {
    setSelected(allSelected ? [] : names);
    setStatus("idle");
  }, [allSelected, names]);
  const copy = useCallback(async () => {
    if (!target || !selected.length || status === "pending") return;
    if (selected.some((name) => !names.includes(name))) {
      setStatus("failed");
      return;
    }
    setStatus("pending");
    try {
      const lines: string[] = [];
      for (const name of selected) {
        if (!active.current) return;
        const { value } = await read({ target, name });
        if (/[\r\n]/.test(value)) throw new Error("Multiline value");
        lines.push(`${name}=${value}`);
      }
      const text = lines.join("\n");
      if (text.length > bulkPasteLimit) throw new Error("Paste too large");
      if (!active.current) return;
      await copyText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }, [target, read, selected, status, names]);
  return (
    <Modal open title={t("otherHosts")} onOpenChange={setOpen}>
      <Modal.Content>
        <View style={styles.group}>
          <Text style={styles.title}>
            {host.label} ·{" "}
            {t(target?.kind === "workspace" ? "workspaceVariables" : "projectDefaults")}
          </Text>
          <Text style={styles.detail}>{t("hostLocal")}</Text>
        </View>
        {repo.isPending ? (
          <Text style={styles.detail}>{t("loading")}</Text>
        ) : repository ? (
          hosts.map((other) => (
            <RemoteHost
              key={other.serverId}
              other={other}
              repository={repository}
              {...{ theme, navigation, setOpen }}
            />
          ))
        ) : (
          <Text style={styles.detail}>{t("missingRemote")}</Text>
        )}
        {target && names.length > 0 && (
          <View style={styles.group}>
            <View style={styles.row}>
              <Text style={styles.name}>{t("transferTitle")}</Text>
              {names.length > 1 && (
                <ActionButton
                  theme={theme}
                  label={t(allSelected ? "clearSelection" : "selectAll")}
                  onPress={toggleAll}
                  disabled={status === "pending"}
                />
              )}
            </View>
            <Text style={styles.detail}>{t("transferHint")}</Text>
            {names.map((name) => (
              <PickerRow
                key={name}
                id={name}
                checked={selected.includes(name)}
                disabled={status === "pending"}
                style={styles.row}
                onSelect={toggle}
              >
                <Icon
                  name={selected.includes(name) ? "SquareCheck" : "Square"}
                  size={17}
                  color={theme.colors.foregroundMuted}
                />
                <Text style={styles.name}>{name}</Text>
              </PickerRow>
            ))}
            <ActionButton
              variant="primary"
              label={t(status === "pending" ? "copying" : "copyAssignments")}
              theme={theme}
              disabled={!selected.length || status === "pending"}
              onPress={copy}
            />
            {status === "copied" && (
              <Text accessibilityRole="alert" style={styles.detail}>
                {t("pasteOnHost")}
              </Text>
            )}
            {status === "failed" && (
              <Text accessibilityRole="alert" style={styles.detail}>
                {t("transferFailed")}
              </Text>
            )}
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

function RemoteHost({
  other,
  repository,
  theme,
  navigation,
  setOpen,
}: { other: PluginHostSummary; repository: string; setOpen(open: boolean): void } & Pick<
  Panel,
  "theme" | "navigation"
>) {
  const { t } = useTranslation(messages);
  const openWorkspace = useCallback(
    (workspaceId: string) => {
      setOpen(false);
      navigation?.openWorkspace({ serverId: other.serverId, workspaceId });
    },
    [navigation, other.serverId, setOpen],
  );
  const online = other.status === "online";
  const results = useQuery({
    queryKey: ["environment-matches", other.serverId, repository],
    enabled: online,
    queryFn: () => matchingWorkspaces(getPaseoClient(other.serverId), repository),
    retry: false,
  });
  const styles = useMemo(
    () => ({
      group: { gap: 4 },
      title: { fontSize: 14, fontWeight: "600" as const, color: theme.colors.foreground },
      detail: { fontSize: 12, color: theme.colors.foregroundMuted },
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderColor: theme.colors.border,
      },
      text: { flex: 1, gap: 3 },
    }),
    [theme],
  );
  return (
    <View style={styles.group}>
      <Text style={styles.title}>{other.label}</Text>
      {!online || results.isError ? (
        <Text style={styles.detail}>{t("hostUnavailable")}</Text>
      ) : results.isPending ? (
        <Text style={styles.detail}>{t("loading")}</Text>
      ) : !results.data.length ? (
        <Text style={styles.detail}>{t("noRepoMatch")}</Text>
      ) : (
        results.data.map((workspace) => (
          <PickerRow
            key={workspace.id}
            id={workspace.id}
            style={styles.row}
            onSelect={openWorkspace}
          >
            <View style={styles.text}>
              <Text style={styles.title}>
                {workspace.projectDisplayName} · {workspace.name}
              </Text>
              <Text style={styles.detail}>{workspace.workspaceDirectory}</Text>
            </View>
            <Icon name="ArrowUpRight" size={16} color={theme.colors.foregroundMuted} />
          </PickerRow>
        ))
      )}
    </View>
  );
}

function PickerRow({
  id,
  checked,
  disabled,
  style,
  onSelect,
  children,
}: {
  id: string;
  checked?: boolean;
  disabled?: boolean;
  style: import("react-native").ViewStyle;
  onSelect(id: string): void;
  children: import("react").ReactNode;
}) {
  const press = useCallback(() => onSelect(id), [id, onSelect]);
  const state = useMemo(() => ({ checked, disabled }), [checked, disabled]);
  return (
    <Pressable
      style={style}
      disabled={disabled}
      accessibilityRole={checked === undefined ? "link" : "checkbox"}
      accessibilityState={state}
      onPress={press}
    >
      {children}
    </Pressable>
  );
}
