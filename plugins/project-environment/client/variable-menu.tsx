import { useCallback, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { ActionButton } from "./action-button";
import { messages } from "./messages";

export type VariableAction = "vault" | "copy" | "protect" | "host" | "delete";
const edge = 8;
const spacing = 4;
const itemHeight = 44;

const backdrop = { position: "absolute", inset: 0 } as const;

export function VariableMenu({
  theme,
  protectedCredential,
  hostDefault,
  linked,
  onSelect,
}: {
  theme: PluginTheme;
  protectedCredential: boolean;
  hostDefault: boolean;
  linked?: boolean;
  onSelect(action: VariableAction): void;
}) {
  const { t } = useTranslation(messages);
  const anchor = useRef<View>(null);
  const pending = useRef<VariableAction | null>(null);
  const { width, height } = useWindowDimensions();
  const [position, setPosition] = useState<{ top: number; left: number; width: number } | null>(
    null,
  );
  const close = useCallback(() => setPosition(null), []);
  const showHostAction = !hostDefault || !protectedCredential;
  const menuHeight = itemHeight * ((showHostAction ? 4 : 3) + (linked ? 0 : 1)) + 2;
  const open = useCallback(() => {
    anchor.current?.measureInWindow((x, y, w, h) => {
      const menuWidth = Math.min(240, width - edge * 2);
      const left = Math.max(edge, Math.min(width - menuWidth - edge, x + w - menuWidth));
      const top =
        y + h + spacing + menuHeight <= height - edge
          ? y + h + spacing
          : Math.max(edge, y - menuHeight - spacing);
      setPosition({ top, left, width: menuWidth });
    });
  }, [height, width, menuHeight]);
  const afterDismiss = useCallback(() => {
    if (pending.current) {
      const action = pending.current;
      pending.current = null;
      onSelect(action);
    }
  }, [onSelect]);
  const select = useCallback(
    (action: VariableAction) => {
      // The desktop web modal retains its focus trap until onDismiss fires.
      if (Platform.OS === "web" || Platform.OS === "ios") {
        pending.current = action;
        close();
      } else {
        close();
        onSelect(action);
      }
    },
    [close, onSelect],
  );
  const remove = useCallback(() => select("delete"), [select]);
  const copy = useCallback(() => select("copy"), [select]);
  const host = useCallback(() => select("host"), [select]);
  const vault = useCallback(() => select("vault"), [select]);
  const protect = useCallback(() => select("protect"), [select]);
  const styles = useMemo(
    () => ({
      root: { flex: 1 },
      menu: {
        ...position,
        position: "absolute" as const,
        backgroundColor: theme.colors.surface2,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
      },
      item: { minHeight: itemHeight, justifyContent: "center" as const, paddingHorizontal: 12 },
      danger: { fontSize: 13, color: theme.colors.statusDanger },
      label: { fontSize: 13, color: theme.colors.foreground },
    }),
    [position, theme],
  );
  return (
    <>
      <View ref={anchor} collapsable={false}>
        <ActionButton
          icon="Ellipsis"
          compact
          label={t("variableActions")}
          expanded={Boolean(position)}
          onPress={open}
          theme={theme}
        />
      </View>
      <Modal
        visible={Boolean(position)}
        transparent
        animationType="none"
        onRequestClose={close}
        onDismiss={afterDismiss}
        statusBarTranslucent
        navigationBarTranslucent
      >
        {position && (
          <View style={styles.root}>
            <Pressable style={backdrop} onPress={close} accessible={false} />
            <View
              style={styles.menu}
              accessibilityRole="menu"
              accessibilityLabel={t("variableActions")}
            >
              <Pressable style={styles.item} onPress={copy} accessibilityRole="menuitem">
                <Text style={styles.label}>{t("copyTo")}</Text>
              </Pressable>
              {showHostAction && (
                <Pressable style={styles.item} onPress={host} accessibilityRole="menuitem">
                  <Text style={styles.label}>{t(hostDefault ? "hostAccess" : "promoteHost")}</Text>
                </Pressable>
              )}
              <Pressable style={styles.item} onPress={protect} accessibilityRole="menuitem">
                <Text style={styles.label}>
                  {protectedCredential ? "Protected settings" : "Protect"}
                </Text>
              </Pressable>
              {!linked && (
                <Pressable style={styles.item} onPress={vault} accessibilityRole="menuitem">
                  <Text style={styles.label}>{t("vaultMove")}</Text>
                </Pressable>
              )}
              <Pressable style={styles.item} onPress={remove} accessibilityRole="menuitem">
                <Text style={styles.danger}>{t("deleteVariable")}</Text>
              </Pressable>
            </View>
          </View>
        )}
      </Modal>
    </>
  );
}
