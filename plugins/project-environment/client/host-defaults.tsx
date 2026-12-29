import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { View, Text, Pressable } from "react-native";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Modal, Icon, useToast, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  hostChange,
  promoteVariable,
  variableInput,
  type VariableTarget,
  type CatalogueProject,
} from "../shared/environment";
import { Source, VaultDialog } from "./vault";
import { ActionButton } from "./action-button";
import { Field } from "./field";
import { messages } from "./messages";

type Common = { theme: PluginTheme; hostId: string };
type Variable = CatalogueProject["variables"][number];
function useStyles(theme: PluginTheme) {
  return useMemo(
    () => ({
      box: {
        padding: 12,
        gap: 10,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
      },
      group: { gap: 8 },
      heading: {
        color: theme.colors.foreground,
        fontWeight: "600" as const,
        fontSize: 15,
        flexShrink: 1,
      },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        flexWrap: "wrap" as const,
        gap: 8,
      },
      space: { flex: 1 },
      disclosure: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        minHeight: 40,
        flexWrap: "wrap" as const,
      },
      details: { maxHeight: 144 },
    }),
    [theme],
  );
}
function useSave(hostId: string, close: () => void) {
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const toast = useToast();
  const { t } = useTranslation(messages);
  const submit = useCallback(
    async (fn: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      setFailed(false);
      try {
        await fn();
        close();
        toast.show(t("hostUpdated"), { variant: "success" });
        for (const key of ["project-environment", "project-environment-catalogue"])
          void cache.invalidateQueries({ queryKey: [key, hostId] });
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [busy, cache, hostId, close, toast, t],
  );
  return { busy, failed, submit };
}
const defaultTarget = { kind: "host" } as const;
export function HostDefaults({
  theme,
  hostId,
  children,
  count,
  dedicated,
  searching,
  openHost,
}: Common & {
  children: React.ReactNode;
  count: number;
  dedicated: boolean;
  searching: boolean;
  openHost(): void;
}) {
  const { t } = useTranslation(messages);
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const styles = useStyles(theme);
  const heading = (
    <View style={styles.row}>
      <Icon name="Server" size={16} color={theme.colors.accent} />
      <Text style={styles.heading}>{t("hostDefaults")}</Text>
      <Text style={styles.detail}>{t("variableCount", { count })}</Text>
      <View style={styles.space} />
      <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
    </View>
  );
  if (!dedicated && !searching)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("hostDefaults")}
        onPress={openHost}
        style={styles.box}
      >
        {heading}
      </Pressable>
    );
  return (
    <View style={styles.box}>
      {dedicated ? (
        <View style={styles.row}>
          <ActionButton theme={theme} label={t("addVariable")} onPress={show} />
        </View>
      ) : (
        <Pressable accessibilityRole="button" onPress={openHost}>
          {heading}
        </Pressable>
      )}
      {children}
      {open && <HostForm {...{ theme, hostId, close }} />}
    </View>
  );
}
function HostForm({ theme, hostId, close }: Common & { close(): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const [vault, useVaultSource] = useState(false);
  const switchSource = useCallback(() => useVaultSource((v) => !v), []);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [value, setValue] = useState("");
  const { busy, failed, submit } = useSave(hostId, close);
  const change = useRpc(hostChange);
  const valid = variableInput.safeParse({ name, description, value }).success;
  const save = useCallback(
    () => void submit(() => change({ action: "add", variable: { name, value, description } })),
    [change, submit, name, value, description],
  );
  const dismiss = useCallback(
    (next: boolean) => {
      if (!next && !busy) close();
    },
    [busy, close],
  );
  if (vault)
    return (
      <VaultDialog
        theme={theme}
        hostId={hostId}
        target={defaultTarget}
        close={close}
        local={switchSource}
      />
    );
  return (
    <Modal open title={t("hostDefaults")} onOpenChange={dismiss}>
      <Modal.Content>
        <View style={styles.group}>
          {!busy && <Source theme={theme} vault={false} choose={switchSource} />}
          <Text style={styles.detail}>{t("hostAddHint")}</Text>
          <Field
            theme={theme}
            label={t("variableName")}
            value={name}
            onChangeText={setName}
            disabled={busy}
          />
          <Field
            theme={theme}
            label={t("value")}
            secure
            value={value}
            onChangeText={setValue}
            disabled={busy}
          />
          <Field
            theme={theme}
            label={t("description")}
            value={description}
            onChangeText={setDescription}
            disabled={busy}
          />
          {!valid && name && value ? (
            <Text style={styles.error}>{t("invalidVariable")}</Text>
          ) : null}
          {failed && <Text style={styles.error}>{t("hostError")}</Text>}
          <ActionButton
            theme={theme}
            label={t("addVariable")}
            onPress={save}
            disabled={busy || !valid}
            variant="primary"
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
export function HostAction({
  theme,
  hostId,
  name,
  target,
  askFirst,
  protectedValue,
  close,
}: Common & {
  name: string;
  target: VariableTarget;
  askFirst?: boolean;
  protectedValue: boolean;
  close(): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const { busy, failed, submit } = useSave(hostId, close);
  const change = useRpc(hostChange);
  const promote = useRpc(promoteVariable);

  const source = target.kind === "host" ? null : target;
  const preview = useQuery({
    queryKey: ["host-preview", hostId, target, name],
    enabled: !!source,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
    queryFn: () => promote({ source: source!, name }),
  });
  const info = preview.data;
  const [expanded, setExpanded] = useState(false);
  const disclosureState = useMemo(() => ({ expanded }), [expanded]);
  const toggleDetails = useCallback(() => setExpanded((old) => !old), []);
  const policy = (v: Variable, incoming = false) =>
    v.proxyUrl
      ? [v.proxyMethod ?? "GET", v.proxyUrl, v.requests?.length ? "+" + v.requests.length : ""]
          .join(" ")
          .trim()
      : t(incoming || v.askFirst ? "askHost" : "hostAutomatic");
  const dismiss = useCallback(
    (next: boolean) => {
      if (!next && !busy) close();
    },
    [busy, close],
  );
  const move = useCallback(() => {
    if (source && info)
      void submit(() => promote({ source, name, confirm: info.revision, overwrite: info.exists }));
  }, [source, info, promote, submit, name]);
  const toggle = useCallback(
    () => void submit(() => change({ action: "access", name, askFirst: !askFirst })),
    [submit, change, name, askFirst],
  );
  return (
    <Modal
      open
      title={t(source ? (info?.exists ? "overwriteHost" : "promoteHost") : "hostAccess")}
      onOpenChange={dismiss}
    >
      <Modal.Content>
        <View style={styles.group}>
          <Text style={styles.heading}>{name}</Text>
          {source ? (
            preview.isError ? (
              <Text style={styles.error}>{t("hostError")}</Text>
            ) : !info ? (
              <Text style={styles.detail}>{t("loading")}</Text>
            ) : (
              <>
                <Text style={styles.detail}>
                  {t("promotionHint", {
                    source:
                      info.sourceLabel ||
                      t(source.kind === "project" ? "projectDefaults" : "workspaceVariables"),
                  })}
                </Text>
                {info.exists && <Text style={styles.error}>{t("hostExists")}</Text>}
                <Text style={styles.heading}>
                  {t("hostAccess")} · {info.current ? policy(info.current) + " → " : ""}
                  {policy(info.incoming, true)}
                </Text>
                {info.current?.proxyUrl && !info.incoming.proxyUrl && (
                  <Text style={styles.error}>{t("replaceProtection")}</Text>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={disclosureState}
                  style={styles.disclosure}
                  onPress={toggleDetails}
                >
                  <Text style={styles.detail}>
                    {t("affectedHost")} · {info.projects.length}
                    {info.conflicts.length
                      ? "   " + t("hostOverrides") + " · " + info.conflicts.length
                      : ""}
                  </Text>
                  <Icon
                    name={expanded ? "ChevronUp" : "ChevronDown"}
                    size={16}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
                {expanded && (
                  <ScrollView style={styles.details}>
                    <Text style={styles.detail}>{info.projects.join(", ")}</Text>
                    {!!info.conflicts.length && (
                      <Text style={styles.detail}>
                        {t("hostOverrides")} · {info.conflicts.join(", ")}
                      </Text>
                    )}
                    {info.current && info.current.description !== info.incoming.description && (
                      <Text style={styles.detail}>
                        {t("description")} · {info.current.description || "—"} →{" "}
                        {info.incoming.description || "—"}
                      </Text>
                    )}
                    {[info.current, info.incoming].map((v, i) =>
                      v?.requests?.length ? (
                        <Text
                          key={v === info.current ? "current" : "incoming"}
                          style={styles.detail}
                        >
                          {i ? "→ " : ""}
                          {v.requests.map((r) => r.method + " " + r.url).join("\n")}
                        </Text>
                      ) : null,
                    )}
                  </ScrollView>
                )}
                {!!info.unavailable && (
                  <Text style={styles.error}>{t("unavailableDirectories")}</Text>
                )}
                <ActionButton
                  theme={theme}
                  label={t(info.exists ? "overwriteHost" : "moveHost")}
                  onPress={move}
                  variant={info.exists ? "destructive" : "primary"}
                  disabled={busy || preview.isFetching || failed}
                />
              </>
            )
          ) : (
            <>
              {!protectedValue && (
                <>
                  <Text style={styles.detail}>{t("automaticWarning")}</Text>
                  <ActionButton
                    theme={theme}
                    label={t(askFirst ? "nonSensitive" : "askHost")}
                    onPress={toggle}
                    disabled={busy}
                  />
                </>
              )}
            </>
          )}
          {failed && <Text style={styles.error}>{t("hostError")}</Text>}
          <ActionButton theme={theme} label={t("cancel")} onPress={close} disabled={busy} />
        </View>
      </Modal.Content>
    </Modal>
  );
}
export function InheritedHost({
  theme,
  hostId,
  variable,
  workspaceId,
  disabled,
  allowed,
  override,
}: Common & {
  variable: Variable;
  workspaceId: string;
  disabled: boolean;
  allowed: boolean;
  override(v: Variable): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const change = useRpc(hostChange);
  const { name } = variable;
  const noop = useCallback(() => {}, []);
  const { busy, failed, submit } = useSave(hostId, noop);
  const toggle = useCallback(
    () => void submit(() => change({ action: "enable", workspaceId, name, enabled: disabled })),
    [submit, change, name, workspaceId, disabled],
  );
  const start = useCallback(() => override(variable), [override, variable]);
  return (
    <View style={styles.box}>
      <Text style={styles.heading}>{name}</Text>
      <Text style={styles.detail}>
        {t("hostDefaults")}
        {disabled || variable.proxyUrl || allowed || !variable.askFirst
          ? " · " +
            t(
              disabled
                ? "disabledHost"
                : variable.proxyUrl
                  ? "keepProtected"
                  : allowed
                    ? "allowedHere"
                    : "hostAutomatic",
            )
          : ""}
      </Text>
      {!!variable.description && <Text style={styles.detail}>{variable.description}</Text>}
      <View style={styles.row}>
        <ActionButton
          theme={theme}
          label={t(disabled ? "enableHost" : "disableHost")}
          onPress={toggle}
          disabled={busy}
        />
        <ActionButton theme={theme} label={t("overrideHost")} onPress={start} disabled={busy} />
      </View>
      {failed && <Text style={styles.error}>{t("hostError")}</Text>}
    </View>
  );
}
