import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation, useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { reference, vaultName, vaultChange } from "../shared/vault";
import { variableName, type VariableTarget } from "../shared/environment";
import { messages } from "./messages";
import { Field } from "./field";
import { ActionButton } from "./action-button";

type Context = { theme: PluginTheme; hostId: string; target: VariableTarget };
export function LinkButton(props: Context) {
  const [open, set] = useState(false);
  const show = useCallback(() => set(true), []);
  const close = useCallback(() => set(false), []);
  return (
    <>
      <ActionButton theme={props.theme} label="1Password" onPress={show} />
      {open && <VaultDialog {...props} close={close} />}
    </>
  );
}
export function VaultDialog({
  theme,
  hostId,
  target,
  close,
  existing,
  linked,
  description = "",
  askFirst = false,
  protectedValue,
}: Context & {
  close(): void;
  existing?: string;
  linked?: boolean;
  description?: string;
  askFirst?: boolean;
  protectedValue?: boolean;
}) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const change = useRpc(vaultChange);
  const cache = useQueryClient();
  const [name, setName] = useState(existing ?? "");
  const [note, setNote] = useState(description);
  const [field, setField] = useState("");
  const [ask, setAsk] = useState(askFirst);
  const [destination, setDestination] = useState("");
  const [revision, review] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState<"failed" | "missing" | "conflict" | "uncertain">();
  const rename = useCallback((text: string) => {
    setName(text);
    fail((old) => (old === "conflict" ? undefined : old));
  }, []);
  const confirm = useCallback(() => setAsk(true), []);
  const automatic = useCallback(() => setAsk(false), []);
  const dismiss = useCallback(
    (open: boolean) => {
      if (!open && !busy) close();
    },
    [busy, close],
  );
  const move = !!existing && !linked;
  const valid =
    variableName.safeParse(name).success &&
    note.length <= 500 &&
    (linked
      ? note !== description || ask !== askFirst
      : move
        ? vaultName.safeParse(field).success
        : reference.safeParse(field).success);
  const submit = useCallback(async () => {
    if (!valid || busy) return;
    wait(true);
    fail(undefined);
    try {
      const common = { target, name };
      const result = await change(
        linked
          ? { ...common, action: "edit", description: note, previous: askFirst, askFirst: ask }
          : !move
            ? { ...common, action: "link", reference: field, description: note }
            : revision
              ? { ...common, action: "move", revision, vault: field }
              : { ...common, action: "review", vault: field },
      );
      if (result.status === "review") {
        if (result.destination)
          setDestination(result.destination.name + " (" + result.destination.id + ")");
        review(result.revision ?? "");
        return;
      }
      if (result.status !== "saved") {
        fail(result.status);
        return;
      }
      for (const key of ["project-environment", "project-environment-catalogue"])
        void cache.invalidateQueries({ queryKey: [key, hostId] });
      toast.show(t("vaultSaved", { name }), { variant: "success" });
      close();
    } catch {
      fail(revision ? "uncertain" : "failed");
    } finally {
      wait(false);
    }
  }, [
    name,
    note,
    ask,
    askFirst,
    linked,
    move,
    field,
    target,
    revision,
    hostId,
    valid,
    busy,
    cache,
    change,
    t,
    toast,
    close,
  ]);
  const styles = useMemo(
    () => ({
      body: { gap: 12 },
      detail: { fontSize: 14, color: theme.colors.foregroundMuted },
      error: { fontSize: 14, color: theme.colors.statusDanger },
      actions: {
        gap: 8,
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        justifyContent: "flex-end" as const,
      },
    }),
    [theme],
  );
  return (
    <Modal open title={existing ? "1Password · " + name : t("vaultLink")} onOpenChange={dismiss}>
      <Modal.Content>
        <View style={styles.body}>
          <Text style={styles.detail}>
            {t(
              target.kind === "host"
                ? "hostDefaults"
                : target.kind === "project"
                  ? "projectDefaults"
                  : "workspaceVariables",
            )}
          </Text>
          {!existing && (
            <Field
              label={t("variableName")}
              value={name}
              onChangeText={rename}
              theme={theme}
              disabled={busy}
            />
          )}
          {!linked && !revision && (
            <Field
              label={t(move ? "vaultName" : "vaultReference")}
              value={field}
              onChangeText={setField}
              placeholder={move ? "Engineering" : "op://Engineering/Service/password"}
              theme={theme}
              disabled={busy}
            />
          )}
          {!move && (
            <Field
              label={t("description")}
              value={note}
              onChangeText={setNote}
              theme={theme}
              disabled={busy}
            />
          )}
          <Text style={styles.detail}>
            {linked
              ? t("vaultManaged")
              : revision
                ? t("vaultConfirm", { name, vault: destination })
                : move
                  ? t("vaultMoveHint")
                  : t("vaultHint")}
          </Text>
          {linked && !protectedValue && (
            <View style={styles.actions}>
              <ActionButton
                label={t("askHost")}
                theme={theme}
                variant={ask ? "primary" : "outline"}
                onPress={confirm}
                disabled={busy}
              />
              <ActionButton
                label={t("hostAutomatic")}
                theme={theme}
                variant={!ask ? "primary" : "outline"}
                onPress={automatic}
                disabled={busy}
              />
            </View>
          )}
          {linked && !protectedValue && !ask && (
            <Text style={styles.detail}>
              {t(target.kind === "workspace" ? "automaticLocal" : "automaticWarning")}
            </Text>
          )}
          {error && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t(`vault_${error}`)}
            </Text>
          )}
          <View style={styles.actions}>
            <ActionButton theme={theme} label={t("cancel")} onPress={close} disabled={busy} />
            <ActionButton
              label={t(
                busy
                  ? "saving"
                  : linked
                    ? "saveValue"
                    : revision
                      ? "vaultMove"
                      : move
                        ? "vaultReview"
                        : "vaultLink",
              )}
              theme={theme}
              variant="primary"
              disabled={!valid || busy || error === "uncertain" || error === "conflict"}
              onPress={submit}
            />
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
