import { useCallback, useContext, useEffect, useRef, useState, useMemo } from "react";
import { Text, View } from "react-native";
import {
  useRpc,
  usePaseo,
  useTranslation,
  type PluginHostSummary,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { readVariableValue, type VariableTarget } from "../shared/environment";
import { HostDirectory, HostNavigation } from "./host-directory";
import { repositoryKey, type hostWorkspaces } from "./host-matching";
import { ActionButton } from "./action-button";
import { messages } from "./messages";
import { Field } from "./field";

type Entry = Awaited<ReturnType<typeof hostWorkspaces>>[number];
export function RemoteCopy({
  host,
  hostId,
  source,
  name,
  theme,
  close,
}: {
  host: PluginHostSummary;
  hostId: string;
  source: VariableTarget;
  name: string;
  theme: PluginScreenProps["theme"];
  close(): void;
}) {
  const { t } = useTranslation(messages);
  const navigation = useContext(HostNavigation);
  const [query, search] = useState("");
  const [entry, choose] = useState<Entry | null>(null);
  const [status, setStatus] = useState<"idle" | "pending" | "failed">("idle");
  const read = useRpc(readVariableValue);
  const local = usePaseo();
  const workspaceId = source.kind === "workspace" ? source.workspaceId : null;
  const repo = useQuery({
    queryKey: ["environment-repo", hostId, workspaceId],
    enabled: !!workspaceId,
    queryFn: async () =>
      workspaceId
        ? repositoryKey((await local.workspaces.ref(workspaceId).refresh())?.gitRuntime?.remoteUrl)
        : null,
    retry: false,
  });
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const copy = useCallback(async () => {
    if (!entry || !navigation || status === "pending" || host.status !== "online") return;
    setStatus("pending");
    try {
      const { value } = await read({ target: source, name });
      if (!active.current) return;
      if (/[\r\n]/.test(value)) throw new Error("Multiline value");
      await copyText(name + "=" + value);
      if (!active.current) return;
      navigation.openWorkspace({ serverId: host.serverId, workspaceId: entry.id });
      close();
    } catch {
      if (active.current) setStatus("failed");
    }
  }, [entry, navigation, status, host.status, host.serverId, read, source, name, close]);
  const change = useCallback(() => {
    choose(null);
    setStatus("idle");
  }, []);
  const styles = useMemo(
    () => ({
      group: { gap: 10 },
      title: { color: theme.colors.foreground, fontWeight: "600" as const },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13 },
    }),
    [theme],
  );
  if (!navigation || host.status !== "online")
    return <Text style={styles.detail}>{t("hostUnavailable")}</Text>;
  if (!entry)
    return (
      <View style={styles.group}>
        <Field label={t("searchWorkspaces")} theme={theme} value={query} onChangeText={search} />
        <HostDirectory {...{ host, theme, query }} onChoose={choose} repository={repo.data} />
      </View>
    );
  return (
    <View style={styles.group}>
      <Text style={styles.title}>
        {[host.label, entry.projectDisplayName, entry.name].filter(Boolean).join(" · ")}
      </Text>
      <Text style={styles.detail}>{entry.workspaceDirectory}</Text>
      <Text style={styles.detail}>{t("clipboardWarning")}</Text>
      <Text style={styles.detail}>{t("destinationSteps")}</Text>
      {status === "failed" && (
        <Text accessibilityRole="alert" style={styles.title}>
          {t("transferFailed")}
        </Text>
      )}
      <ActionButton
        theme={theme}
        label={t("copyAndOpen")}
        onPress={copy}
        variant="primary"
        disabled={status === "pending"}
      />
      <ActionButton
        theme={theme}
        label={t("changeDestination")}
        onPress={change}
        disabled={status === "pending"}
      />
    </View>
  );
}
