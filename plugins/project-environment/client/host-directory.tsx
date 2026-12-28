import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  getPaseoClient,
  useHosts,
  useTranslation,
  type PluginHostSummary,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { Icon, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { catalogueMatcher } from "../shared/environment";
import { hostWorkspaces } from "./host-matching";
import { messages } from "./messages";
import { ActionButton } from "./action-button";

type Theme = PluginScreenProps["theme"];
export const HostNavigation = createContext<PluginScreenProps["navigation"]>(undefined);
export function useHostFilter(id: string, label?: string, allowAll = false) {
  const { t } = useTranslation(messages);
  const hosts = useHosts();
  const [selection, select] = useState(id);
  const others = useMemo(() => hosts.filter((h) => h.serverId !== id), [hosts, id]);
  const options = useMemo(
    () => [
      ...(allowAll ? [{ label: t("allHosts"), value: "*" }] : []),
      {
        label: label ?? hosts.find((h) => h.serverId === id)?.label ?? t("currentHost"),
        value: id,
      },
      ...others.map((h) => ({ label: h.label, value: h.serverId })),
    ],
    [allowAll, t, hosts, others, id, label],
  );
  const selected = options.some((o) => o.value === selection) ? selection : id;
  const remote = others.filter((h) => selected === "*" || selected === h.serverId);
  const selector = others.length ? (
    <SettingsSelect
      label={t("hostFilter")}
      options={options}
      value={selected}
      onValueChange={select}
    />
  ) : null;
  return { selector, remote, local: selected === id || selected === "*", select };
}

type Entry = Awaited<ReturnType<typeof hostWorkspaces>>[number];
type PickWorkspace = (entry: Entry) => void;
export function HostDirectory({
  host,
  theme,
  query,
  onChoose,
  repository,
}: {
  host: PluginHostSummary;
  theme: Theme;
  query: string;
  onChoose?: PickWorkspace;
  repository?: string | null;
}) {
  const { t } = useTranslation(messages);
  const navigation = useContext(HostNavigation);
  const online = host.status === "online";
  const results = useQuery({
    queryKey: ["environment-host-directory", host.serverId],
    enabled: online,
    retry: false,
    queryFn: () => hostWorkspaces(getPaseoClient(host.serverId)),
  });
  const matches = catalogueMatcher(query);
  const rows = results.data
    ?.filter((w) => matches(host.label, w.projectDisplayName ?? "", w.name ?? ""))
    .toSorted(
      (a, b) =>
        Number(Boolean(repository && b.repository === repository)) -
        Number(Boolean(repository && a.repository === repository)),
    );
  const choose = useCallback(
    (entry: Entry) => {
      if (onChoose) onChoose(entry);
      else navigation?.openWorkspace({ serverId: host.serverId, workspaceId: entry.id });
    },
    [navigation, host.serverId, onChoose],
  );
  const { refetch } = results;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const styles = useMemo(() => directoryStyles(theme), [theme]);
  return (
    <View style={styles.group}>
      <View style={styles.heading}>
        <Icon name="Server" size={16} color={theme.colors.foregroundMuted} />
        <Text style={styles.title}>{host.label}</Text>
        {online && (
          <ActionButton
            label={t("refresh")}
            icon="RefreshCw"
            compact
            theme={theme}
            disabled={results.isFetching}
            onPress={retry}
          />
        )}
      </View>
      {!online || results.isError ? (
        <Text style={styles.muted}>{t("hostUnavailable")}</Text>
      ) : results.isPending ? (
        <Text style={styles.muted}>{t("loading")}</Text>
      ) : !rows?.length ? (
        <Text style={styles.muted}>{t("noDestinations")}</Text>
      ) : (
        rows.map((entry) => (
          <HostRow
            key={entry.id}
            entry={entry}
            styles={styles}
            choose={choose}
            disabled={!navigation && !onChoose}
            matched={!!repository && entry.repository === repository}
          />
        ))
      )}
    </View>
  );
}
function HostRow({
  entry,
  styles,
  choose,
  disabled,
  matched,
}: {
  entry: Entry;
  styles: ReturnType<typeof directoryStyles>;
  choose: PickWorkspace;
  disabled: boolean;
  matched: boolean;
}) {
  const press = useCallback(() => choose(entry), [choose, entry]);
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={press} style={styles.row}>
      <Icon name={matched ? "GitBranch" : "Folder"} size={16} color={String(styles.muted.color)} />
      <View style={styles.text}>
        <Text style={styles.name}>{entry.name || entry.workspaceDirectory}</Text>
        <Text style={styles.muted} numberOfLines={1}>
          {[entry.projectDisplayName, entry.workspaceDirectory].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {!disabled && <Icon name="ArrowUpRight" size={16} color={String(styles.muted.color)} />}
    </Pressable>
  );
}
function directoryStyles(theme: Theme) {
  return {
    group: { gap: 8 },
    heading: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
    title: { flex: 1, color: theme.colors.foreground, fontSize: 15, fontWeight: "600" as const },
    muted: { fontSize: 13, color: theme.colors.foregroundMuted },
    row: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderColor: theme.colors.border,
    },
    text: { flex: 1, gap: 3 },
    name: { color: theme.colors.foreground, fontSize: 14, fontWeight: "500" as const },
  };
}
