import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { messages } from "./messages";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
import { ProtectControl } from "./protect-control";
import { ActionButton } from "./action-button";

import { VaultDialog } from "./vault";
import { Field } from "./field";
import { SavedVariableEditor } from "./saved-variable-editor";
import { ValueControls } from "./value";
import {
  readVariableValue,
  type AllowedRequest,
  type variableInput,
  type EditAccess,
  type VariableTarget,
} from "../shared/environment";
import type { z } from "zod";

interface VariableCardProps {
  target: VariableTarget;
  hostId: string;
  compact?: boolean;
  askFirst?: boolean;
  linked?: boolean;

  requests?: AllowedRequest[];
  proxyUrl?: string;
  proxyMethod?: AllowedRequest["method"];
  name: string;
  description: string;
  theme: PluginTheme;
  save(variable: z.infer<typeof variableInput>, access?: EditAccess): Promise<void>;
  remove?(name: string): Promise<void>;
}
export function VariableCard({
  target,
  hostId,
  compact,
  askFirst,
  linked,
  requests,
  proxyUrl,
  proxyMethod,
  name,
  description,
  theme,
  save,
  remove,
}: VariableCardProps) {
  const { t } = useTranslation(messages);
  const [editor] = useState(() => new SavedVariableEditor(name, { save, remove }));
  const state = useSyncExternalStore(editor.subscribe, editor.getState);
  const pending = state.status === "pending";
  const read = useRpc(readVariableValue);
  const [vaultOpen, showVault] = useState(false);
  const closeVault = useCallback(() => showVault(false), []);
  const begin = useCallback(() => {
    if (linked) {
      showVault(true);
      return;
    }
    void editor.beginEdit(
      description,
      proxyUrl ? undefined : async () => (await read({ target, name })).value,
      proxyUrl ? undefined : !!askFirst,
    );
  }, [editor, description, proxyUrl, read, target, name, askFirst, linked]);
  const ask = useCallback(() => editor.setAccess(true), [editor]);
  const automatic = useCallback(() => editor.setAccess(false), [editor]);
  const dismiss = useCallback(
    (open: boolean) => {
      if (!open) editor.cancel();
    },
    [editor],
  );
  const unavailable = state.message === "revealError";
  const setDescription = useCallback((text: string) => editor.set("description", text), [editor]);
  const setValue = useCallback((text: string) => editor.set("value", text), [editor]);
  const submit = useCallback(() => {
    void editor.save();
  }, [editor]);
  const confirm = useCallback(() => {
    void editor.remove();
  }, [editor]);
  const styles = useMemo(
    () => ({
      card: {
        padding: 16,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        gap: 12,
      },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      description: { color: theme.colors.foregroundMuted, fontSize: 13 },
      actions: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: 8,
        alignItems: "center" as const,
      },
      confirmation: {
        padding: 12,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        gap: 10,
      },
      success: { color: theme.colors.statusSuccess, fontSize: 13 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme],
  );
  let messageStyle = styles.description;
  if (state.status === "error") messageStyle = styles.error;
  if (state.status === "success") messageStyle = styles.success;
  return (
    <View style={compact ? undefined : styles.card}>
      {state.mode !== "view" && state.mode !== "edit" ? (
        <Text selectable style={styles.title}>
          {name}
        </Text>
      ) : null}
      {state.mode === "view" || state.mode === "edit" ? (
        <ValueControls
          linked={linked}
          askFirst={askFirst}
          compact={compact}
          onEdit={begin}
          onDelete={editor.confirmRemove}
          requests={requests}
          proxyUrl={proxyUrl}
          proxyMethod={proxyMethod}
          target={target}
          hostId={hostId}
          name={name}
          description={description}
          theme={theme}
        >
          <ProtectControl {...{ name, proxyMethod, proxyUrl, requests, hostId, theme, target }} />
          <ActionButton label={t("editValue")} onPress={begin} theme={theme} />
          <ActionButton label={t("remove")} onPress={editor.confirmRemove} theme={theme} />
        </ValueControls>
      ) : null}
      {vaultOpen && (
        <VaultDialog
          {...{ theme, hostId, target, description, askFirst, linked }}
          existing={name}
          protectedValue={!!proxyUrl}
          close={closeVault}
        />
      )}
      {state.mode === "edit" && (
        <Modal
          open
          title={t(proxyUrl ? "replaceValueFor" : "editValueFor", { name })}
          onOpenChange={dismiss}
        >
          <Modal.Content>
            {proxyUrl ? (
              <Text style={styles.description}>{t("keepProtected")}</Text>
            ) : (
              <>
                <Text style={styles.description}>{t("hostAccess")}</Text>
                <View style={styles.actions}>
                  <ActionButton
                    label={t("askHost")}
                    selected={state.askFirst}
                    variant={state.askFirst ? "primary" : "outline"}
                    onPress={ask}
                    theme={theme}
                    disabled={pending || state.status === "loading" || unavailable}
                  />
                  <ActionButton
                    label={t("hostAutomatic")}
                    selected={!state.askFirst}
                    variant={!state.askFirst ? "primary" : "outline"}
                    onPress={automatic}
                    theme={theme}
                    disabled={pending || state.status === "loading" || unavailable}
                  />
                </View>
                {!state.askFirst && (
                  <Text style={styles.description}>
                    {t(target.kind === "workspace" ? "automaticLocal" : "automaticWarning")}
                  </Text>
                )}
              </>
            )}
            {state.status === "loading" ? (
              <Text style={styles.description}>{t("loading")}</Text>
            ) : unavailable ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {t("revealError")}
              </Text>
            ) : (
              <>
                <Field
                  label={t(proxyUrl ? "newValue" : "value")}
                  value={state.value}
                  onChangeText={setValue}
                  theme={theme}
                  secure
                  autoFocus
                  disabled={pending}
                />
                <Field
                  label={t("description")}
                  accessibilityLabel={t("descriptionFor", { name })}
                  value={state.description}
                  onChangeText={setDescription}
                  theme={theme}
                  disabled={pending}
                />
                {state.message === "updateError" && (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {t("updateError")}
                  </Text>
                )}
              </>
            )}
            <View style={styles.actions}>
              <ActionButton
                label={t("cancel")}
                onPress={editor.cancel}
                theme={theme}
                disabled={pending}
              />
              {unavailable ? (
                <ActionButton label={t("retry")} onPress={begin} theme={theme} />
              ) : (
                <ActionButton
                  label={t(pending ? "saving" : proxyUrl ? "replace" : "saveValue")}
                  onPress={submit}
                  theme={theme}
                  variant="primary"
                  disabled={pending || !state.canSave}
                />
              )}
            </View>
          </Modal.Content>
        </Modal>
      )}
      {state.mode === "confirm-remove" ? (
        <View style={styles.confirmation}>
          <Text style={styles.description}>
            {t(
              target.kind === "host"
                ? "hostDefaults"
                : target.kind === "project"
                  ? "projectDefaults"
                  : "workspaceVariables",
            )}{" "}
            · {t(target.kind === "host" ? "removeHostHint" : "confirmRemoveHint")}
          </Text>
          <View style={styles.actions}>
            <ActionButton
              label={t("cancel")}
              onPress={editor.cancel}
              theme={theme}
              disabled={pending}
            />
            <ActionButton
              label={pending ? t("removing") : t("confirmRemove")}
              onPress={confirm}
              theme={theme}
              variant="destructive"
              disabled={pending}
            />
          </View>
        </View>
      ) : null}
      {state.message && state.mode !== "edit" ? (
        <Text accessibilityRole="alert" style={messageStyle}>
          {state.message === "removed" ? t("removed", { name }) : t(state.message)}
        </Text>
      ) : null}
    </View>
  );
}
