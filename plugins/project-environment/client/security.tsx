import { ConnectionSettings } from "./connections";
import { RequestSettings } from "./request-settings";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View, AppState } from "react-native";
import { useRpc, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsSelect, ScrollView, Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  storageStatus,
  storageChange,
  type StorageState,
  type StorageChange,
  type Provider,
} from "../shared/security";
import { messages } from "./messages";
import { Field } from "./field";
import { ActionButton } from "./action-button";
const labels = {
  keychain: "macOS Keychain",
  "secret-service": "Secret Service",
  systemd: "systemd",
  "systemd-user": "TPM2 + systemd",
};
export function StorageSettings({ host, theme, back }: PluginSurfaceProps & { back?: () => void }) {
  const { t } = useTranslation(messages);
  const cache = useQueryClient();
  const status = useRpc(storageStatus);
  const change = useRpc(storageChange);
  const [info, setInfo] = useState<StorageState>();
  const [phase, show] = useState<"summary" | "setup" | "confirm" | "unlock" | "recovery">(
    "summary",
  );
  const [provider, select] = useState<Provider>("passphrase");
  const [secret, enter] = useState("");
  const [repeat, again] = useState("");
  const [recovery, display] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState<"storageBusy" | "storageChanged" | "storageFailed">();
  const reset = useCallback(() => {
    enter("");
    again("");
    display("");
    fail(undefined);
    show("summary");
  }, []);
  const refresh = useCallback(async () => {
    try {
      const result = await status({});
      setInfo(result);
      select(result.available[0] ?? "passphrase");
    } catch {
      setInfo({ status: "unavailable", available: [] });
    }
  }, [status]);
  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") {
        enter("");
        again("");
        display("");
      }
    });
    return () => sub.remove();
  }, [refresh]);
  useEffect(() => {
    if (phase !== "confirm") return;
    const timer = setTimeout(reset, 600000);
    return () => clearTimeout(timer);
  }, [phase, reset]);
  const setup = useCallback(() => show("setup"), []);
  const unlock = useCallback(() => show("unlock"), []);
  const recover = useCallback(() => {
    reset();
    show("recovery");
  }, [reset]);
  const toast = useToast();
  const copyRecovery = useCallback(async () => {
    if (!recovery) return;
    try {
      await copyText(recovery);
    } catch {
      toast.show(t("copyError"));
      return;
    }
    toast.show(t("copied"), { variant: "success" });
  }, [recovery, t, toast]);
  const hide = useCallback(() => display(""), []);
  const pick = useCallback((value: Provider) => {
    enter("");
    again("");
    select(value);
  }, []);
  const name = useCallback(
    (value: Provider) => (value === "passphrase" ? t("passphrase") : labels[value]),
    [t],
  );
  const options = useMemo(
    () => (info?.available ?? []).map((value) => ({ value, label: name(value) })),
    [info, name],
  );
  const encrypted = info?.status === "encrypted";
  const locked = info?.status === "locked" || info?.status === "interrupted";
  const needsPass =
    phase === "setup"
      ? provider === "passphrase"
      : phase === "unlock" && info?.provider === "passphrase";
  const submit = useCallback(async () => {
    if (busy) return;
    const input: StorageChange =
      phase === "setup"
        ? {
            action: encrypted ? "rewrap" : "prepare",
            provider,
            passphrase: needsPass ? secret : undefined,
          }
        : phase === "confirm"
          ? { action: "confirm", recovery: secret.trim() }
          : {
              action: "unlock",
              secret: phase === "recovery" ? secret.trim() : secret,
              recovery: phase === "recovery",
            };
    wait(true);
    fail(undefined);
    try {
      const result = await change(input);
      if (result.error) {
        if (result.error === "changed") reset();
        fail(
          result.error === "busy"
            ? "storageBusy"
            : result.error === "changed"
              ? "storageChanged"
              : "storageFailed",
        );
        await refresh();
        return;
      }
      reset();
      if (result.recovery) {
        display(result.recovery);
        show("confirm");
        return;
      }
      await refresh();
      for (const key of ["project-environment", "project-environment-catalogue"])
        void cache.invalidateQueries({ queryKey: [key, host.id] });
    } catch {
      fail("storageFailed");
      await refresh();
    } finally {
      wait(false);
    }
  }, [busy, phase, encrypted, provider, needsPass, secret, change, refresh, reset, cache, host.id]);
  const styles = useMemo(
    () => ({
      body: {
        gap: 14,
        padding: 16,
        maxWidth: 620,
        width: "100%" as const,
        alignSelf: "center" as const,
      },
      card: {
        backgroundColor: theme.colors.surface1,
        padding: 14,
        gap: 12,
        borderRadius: 10,
        borderColor: theme.colors.border,
        borderWidth: 1,
      },
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        flexWrap: "wrap" as const,
      },
      title: { fontSize: 16, fontWeight: "600" as const, color: theme.colors.foreground },
      text: { fontSize: 14, color: theme.colors.foreground },
      detail: { fontSize: 13, lineHeight: 19, color: theme.colors.foregroundMuted },
      danger: { color: theme.colors.statusDanger, fontSize: 13 },
      keyRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        backgroundColor: theme.colors.surface0,
        borderRadius: 8,
        padding: 8,
        gap: 8,
      },
      key: {
        flex: 1,
        minWidth: 0,
        fontFamily: "monospace",
        color: theme.colors.foreground,
        fontSize: 15,
      },
    }),
    [theme],
  );
  if (!info) return <Text style={styles.detail}>{t("loading")}</Text>;
  const state = {
    encrypted: "encrypted",
    plaintext: "unencrypted",
    locked: "locked",
    interrupted: "interrupted",
    unavailable: "storageUnavailable",
  } as const;
  const choose = info.provider ?? info.available[0];
  const disabled =
    busy ||
    (needsPass && (phase === "setup" ? secret.length < 14 || secret !== repeat : !secret)) ||
    ((phase === "recovery" || phase === "confirm") && !/^[a-f0-9]{64}$/.test(secret.trim()));
  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      {back && (
        <>
          <View style={styles.row}>
            <ActionButton
              label={t("variables")}
              compact
              icon="ArrowLeft"
              onPress={back}
              theme={theme}
            />
            <Text style={styles.title}>
              {t("pluginSettings")} · {host.label}
            </Text>
          </View>
          <RequestSettings />
        </>
      )}
      {phase === "summary" && ["encrypted", "plaintext"].includes(info.status) && (
        <View style={styles.card}>
          <ConnectionSettings key={host.id} theme={theme} />
        </View>
      )}
      <View style={styles.row}>
        <Icon name="ShieldCheck" size={18} color={theme.colors.accent} />
        <Text style={styles.title}>{t("storageTitle")}</Text>
        <Text style={styles.detail}>{host.label}</Text>
      </View>
      <View style={styles.card}>
        <Text style={styles.title}>{t(state[info.status])}</Text>
        {choose && (
          <Text style={styles.text}>
            {t(info.provider ? "keyStorage" : "recommended")} · {name(choose)}
          </Text>
        )}
        {info.status === "plaintext" && choose === "passphrase" && phase === "summary" && (
          <Text style={styles.detail}>{t("manualUnlockHint")}</Text>
        )}
        {info.provider && (
          <Text style={styles.detail}>
            {t(info.provider === "passphrase" ? "manualUnlock" : "autoUnlock")} ·{" "}
            {t("recoveryReady")}
          </Text>
        )}
        {info.status === "plaintext" && (
          <Text style={styles.text}>
            {t("migrationCount", { variables: info.variables ?? 0, scopes: info.scopes ?? 0 })}
          </Text>
        )}
        {phase === "summary" ? (
          <>
            {locked && <Text style={styles.detail}>{t("lockedHelp")}</Text>}
            {info.status === "unavailable" ? (
              <ActionButton theme={theme} label={t("retry")} onPress={refresh} />
            ) : (
              <ActionButton
                theme={theme}
                variant={encrypted ? "outline" : "primary"}
                label={t(locked ? "unlock" : encrypted ? "manageKey" : "enableEncryption")}
                onPress={locked ? unlock : setup}
              />
            )}
            {locked && <ActionButton theme={theme} label={t("useRecovery")} onPress={recover} />}
          </>
        ) : (
          <>
            {phase === "setup" && (
              <>
                <SettingsSelect
                  label={t("keyStorage")}
                  value={provider}
                  options={options}
                  onValueChange={pick}
                  disabled={busy}
                />
                {!encrypted && <Text style={styles.detail}>{t("backupWarning")}</Text>}
                {needsPass && <Text style={styles.detail}>{t("passHelp")}</Text>}
              </>
            )}
            {phase === "confirm" && (
              <>
                <Text style={styles.text}>{t("saveRecovery")}</Text>
                {!!recovery && (
                  <>
                    <View style={styles.keyRow}>
                      <Text selectable style={styles.key}>
                        {recovery}
                      </Text>
                      <ActionButton
                        label={t("copyRecovery")}
                        icon="Copy"
                        theme={theme}
                        onPress={copyRecovery}
                      />
                    </View>
                    <ActionButton label={t("storedRecovery")} theme={theme} onPress={hide} />
                  </>
                )}
              </>
            )}
            {phase === "unlock" && !needsPass && <Text style={styles.detail}>{t("retryKey")}</Text>}
            {(needsPass || phase === "recovery" || (phase === "confirm" && !recovery)) && (
              <Field
                theme={theme}
                label={t(needsPass ? "passphrase" : "recoveryKey")}
                value={secret}
                secure
                disabled={busy}
                onChangeText={enter}
              />
            )}
            {phase === "setup" && needsPass && (
              <Field
                theme={theme}
                label={t("repeatPass")}
                value={repeat}
                secure
                disabled={busy}
                onChangeText={again}
              />
            )}
            <View style={styles.row}>
              <ActionButton theme={theme} label={t("cancel")} onPress={reset} disabled={busy} />
              {!recovery && (
                <ActionButton
                  theme={theme}
                  label={t(
                    busy
                      ? "saving"
                      : phase === "setup"
                        ? encrypted
                          ? "saveValue"
                          : "prepareKey"
                        : phase === "confirm"
                          ? "migrate"
                          : "unlock",
                  )}
                  variant="primary"
                  onPress={submit}
                  disabled={disabled}
                />
              )}
            </View>
          </>
        )}
        {error && (
          <Text accessibilityRole="alert" style={styles.danger}>
            {t(error)}
          </Text>
        )}
      </View>
      <Text style={styles.detail}>{t("storageLimits")}</Text>
    </ScrollView>
  );
}
