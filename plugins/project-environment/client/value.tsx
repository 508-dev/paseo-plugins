import { VaultDialog } from "./vault";
import { HostAction } from "./host-defaults";
import { messages } from "./messages";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation, useRpc } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { VariableMenu, type VariableAction } from "./variable-menu";
import { ProtectControl } from "./protect-control";
import { readVariableValue, type AllowedRequest, type VariableTarget } from "../shared/environment";
import { ActionButton } from "./action-button";
import { CopyDestination } from "./copy-destination";
import { VariableValueController } from "./value-controller";

interface ValueControlsProps {
  target: VariableTarget;
  hostId: string;
  askFirst?: boolean;
  linked?: boolean;
  proxyUrl?: string;
  proxyMethod?: AllowedRequest["method"];
  requests?: AllowedRequest[];
  name: string;
  description: string;
  theme: PluginTheme;
  children?: ReactNode;
  compact?: boolean;
  onEdit?(): void;
  onDelete(): void;
}
export function ValueControls({
  target,
  hostId,
  askFirst,
  linked,
  proxyUrl,
  proxyMethod,
  requests,
  name,
  description,
  theme,
  children,
  compact = false,
  onEdit,
  onDelete,
}: ValueControlsProps) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const copyName = useCallback(async () => {
    try {
      await copyText(name);
    } catch {
      toast.show(t("nameCopyError"));
      return;
    }
    toast.show(t("nameCopied", { name }), { variant: "success" });
  }, [name, t, toast]);
  const [action, setAction] = useState<VariableAction | null>(null);
  const selectAction = useCallback(
    (selected: VariableAction) => (selected === "delete" ? onDelete() : setAction(selected)),
    [onDelete],
  );
  const migrate = useCallback(() => setAction("vault"), []);
  const promote = useCallback(() => setAction("host"), []);
  const closeAction = useCallback(() => setAction(null), []);
  const read = useRpc(readVariableValue);
  const [controller] = useState(
    () =>
      new VariableValueController({
        async read() {
          const result = await read({ target, name });
          return result.value;
        },
        copy: copyText,
      }),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") controller.hide();
    });
    return () => {
      subscription.remove();
      controller.hide();
    };
  }, [controller]);
  const reveal = useCallback(() => {
    if (state.revealed !== null) controller.hide();
    else void controller.reveal();
  }, [controller, state.revealed]);
  const copy = useCallback(() => {
    void controller.copy();
  }, [controller]);
  const styles = useMemo(
    () => ({
      value: {
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface0,
        padding: 10,
        borderRadius: 6,
        fontSize: 13,
      },
      detail: { color: theme.colors.foregroundMuted, fontSize: 12 },
      error: { color: theme.colors.statusDanger, fontSize: 12 },
      success: { color: theme.colors.statusSuccess, fontSize: 12 },
      title: {
        color: theme.colors.foreground,
        fontSize: 14,
        fontWeight: "600" as const,
        flexShrink: 1,
        minWidth: 0,
      },
      spacer: { flex: 1 },
      heading: {
        flexDirection: "row" as const,
        gap: 0,
        alignItems: "center" as const,
      },
    }),
    [theme],
  );
  const busy = state.pending !== null;
  let messageStyle = styles.detail;
  if (state.status === "error") messageStyle = styles.error;
  if (state.status === "success") messageStyle = styles.success;
  const revealed = state.revealed !== null;
  return (
    <>
      <View style={styles.heading}>
        <Text selectable style={styles.title}>
          {name}
        </Text>
        <ActionButton
          label={t("copyNameFor", { name })}
          icon="Copy"
          compact
          onPress={copyName}
          theme={theme}
        />
        <View style={styles.spacer} />
        {!linked && !proxyUrl && (
          <>
            <ActionButton
              label={t(revealed ? "hideValueFor" : "revealValueFor", { name })}
              icon={revealed ? "EyeOff" : "Eye"}
              compact
              disabled={busy}
              onPress={reveal}
              theme={theme}
            />
            <ActionButton
              label={t("copyValueFor", { name })}
              icon="Clipboard"
              compact
              disabled={busy}
              onPress={copy}
              theme={theme}
            />
          </>
        )}
        {compact && onEdit && (
          <ActionButton
            compact
            label={t("editValue")}
            icon="Pencil"
            onPress={onEdit}
            theme={theme}
          />
        )}
        {compact && (
          <VariableMenu
            linked={linked}
            hostDefault={target.kind === "host"}
            theme={theme}
            protectedCredential={Boolean(proxyUrl)}
            onSelect={selectAction}
          />
        )}
      </View>
      {linked && <Text style={styles.detail}>1Password</Text>}
      {action === "vault" && (
        <VaultDialog {...{ target, hostId, theme }} existing={name} close={closeAction} />
      )}
      {action === "host" && (
        <HostAction
          {...{ theme, hostId, target, name, askFirst }}
          protectedValue={!!proxyUrl}
          close={closeAction}
        />
      )}
      {action === "copy" && (
        <CopyDestination
          localOnly={!!proxyUrl || !!linked}
          name={name}
          source={target}
          hostId={hostId}
          theme={theme}
          compact
          onClose={closeAction}
        />
      )}
      {action === "protect" && (
        <ProtectControl
          {...{ name, target, hostId, theme, proxyUrl, proxyMethod, requests }}
          dialogOnly
          onClose={closeAction}
        />
      )}
      {proxyUrl && (
        <Text style={styles.detail}>
          Protected · {proxyMethod ?? "GET"} {proxyUrl}
        </Text>
      )}
      {!proxyUrl && !askFirst && target.kind === "host" ? (
        <Text style={styles.detail}>
          {t("hostAutomatic")}
          {description ? " · " + description : ""}
        </Text>
      ) : description ? (
        <Text style={styles.detail}>{description}</Text>
      ) : null}
      {!linked && !proxyUrl && state.revealed !== null ? (
        <Text selectable style={styles.value}>
          {state.revealed}
        </Text>
      ) : null}
      {state.message ? (
        <Text accessibilityRole="alert" style={messageStyle}>
          {t(state.message)}
        </Text>
      ) : null}
      {!compact && (
        <CopyDestination
          localOnly={!!proxyUrl || !!linked}
          name={name}
          source={target}
          hostId={hostId}
          theme={theme}
        >
          {target.kind !== "host" && (
            <ActionButton theme={theme} onPress={promote} label={t("promoteHost")} />
          )}
          {!linked && <ActionButton theme={theme} onPress={migrate} label={t("vaultMove")} />}
          {children}
        </CopyDestination>
      )}
    </>
  );
}
