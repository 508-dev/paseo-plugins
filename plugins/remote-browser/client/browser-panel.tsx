import { messages } from "./messages";
import {
  useTranslation,
  useRpc,
  useSubscription,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  browserRpc,
  browserStream,
  browserAck,
  decodeFrame,
  DEVICES,
  type BrowserStreamEvent,
  type DevicePreset,
  type BrowserInput,
} from "../shared/browser";
import { bindBrowserSurface, frameSource } from "./web";

export function BrowserPanel({ workspaceId, theme, layout }: PluginWorkspacePanelProps) {
  const { t } = useTranslation(messages);
  const call = useRpc(browserRpc);
  const acknowledge = useRpc(browserAck);
  const [address, setAddress] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<
    { key: "lag" | "frameError" } | { key: "inputError" | "ackError"; detail: string } | null
  >(null);
  const [picture, setPicture] = useState<{
    uri: string;
    sequence: number;
    streamId: string;
    device: DevicePreset;
  } | null>(null);
  const [generation, retry] = useState(0);
  const [surface, setSurface] = useState<View | null>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const [device, setDevice] = useState<DevicePreset>("desktop");
  const deviceRef = useRef<DevicePreset>("desktop");
  const pictureDevice = picture?.device;
  const viewport = DEVICES[pictureDevice ?? device];
  const scale = Math.min(available.width / viewport.width, available.height / viewport.height);
  const touchInput = (pictureDevice ?? device) !== "desktop";
  const [drag, setDrag] = useState(false);
  const pointerDrag = touchInput || drag;
  const streamId = useRef("");
  const releasePicture = useRef<() => void>(() => {});
  const [keyboardText, setKeyboardText] = useState("");
  const editingAddress = useRef(false);
  const touch = useRef({ x: 0, y: 0, moved: false });
  const pending = useRef(0);
  const styles = useStyles(theme, layout.compact);
  const send = useCallback(
    (input: BrowserInput) => {
      const pointerInput = input.action === "pointer" || input.action === "click";
      if (pointerInput && (!pictureDevice || pictureDevice !== deviceRef.current)) return;
      if (
        pending.current >= 128 &&
        !((input.action === "key" || input.action === "pointer") && input.phase === "up")
      ) {
        setError({ key: "lag" });
        return;
      }
      pending.current++;
      void call({ ...input, ...(pointerInput && { device: pictureDevice }), workspaceId })
        .catch((cause: unknown) => setError({ key: "inputError", detail: String(cause) }))
        .finally(() => pending.current--);
    },
    [call, workspaceId, pictureDevice],
  );
  useEffect(() => bindBrowserSurface(surface, send, viewport), [surface, send, viewport]);
  useEffect(() => {
    setPicture(null);
    streamId.current = "";
    deviceRef.current = "desktop";
    setDevice("desktop");
    return () => releasePicture.current();
  }, [workspaceId, generation]);
  // A key remount on Retry creates a fresh subscription without periodic screenshot requests.
  return (
    <Stream
      key={`${workspaceId}:${generation}`}
      workspaceId={workspaceId}
      onEvent={(event) => {
        if (event instanceof Uint8Array) {
          const frame = decodeFrame(event);
          const source = frameSource(frame.jpeg);
          releasePicture.current();
          releasePicture.current = source.release;
          setPicture({
            uri: source.uri,
            sequence: frame.sequence,
            streamId: streamId.current,
            device: deviceRef.current,
          });
        } else {
          streamId.current = event.streamId;
          deviceRef.current = event.device ?? "desktop";
          setDevice(deviceRef.current);
          setTitle(event.title);
          if (!editingAddress.current) setAddress(event.url === "about:blank" ? "" : event.url);
        }
      }}
    >
      {(status) => (
        <View style={styles.screen}>
          <Text style={styles.title}>{title || t("browser")}</Text>
          <View style={styles.row}>
            <TextInput
              style={styles.address}
              value={address}
              onChangeText={setAddress}
              onFocus={() => {
                editingAddress.current = true;
              }}
              onBlur={() => {
                editingAddress.current = false;
              }}
              onSubmitEditing={() => send({ action: "navigate", url: address })}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t("url")}
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel={t("address")}
            />
            <Action
              label={t("go")}
              onPress={() => send({ action: "navigate", url: address })}
              styles={styles}
            />
            {(["back", "forward", "reload"] as const).map((action) => (
              <Action
                key={action}
                label={t(action)}
                onPress={() => send({ action })}
                styles={styles}
              />
            ))}
          </View>
          <View style={styles.row}>
            <Text style={styles.muted}>
              {error
                ? "detail" in error
                  ? t(error.key, { detail: error.detail })
                  : t(error.key)
                : status}
            </Text>
            <Action
              label={t("reconnect")}
              onPress={() => {
                setError(null);
                retry((value) => value + 1);
              }}
              styles={styles}
            />
          </View>
          <View style={styles.row} accessibilityLabel={t("devicePresets")}>
            {(Object.keys(DEVICES) as DevicePreset[]).map((preset) => (
              <Action
                key={preset}
                label={preset === "desktop" ? t("desktop") : DEVICES[preset].label}
                selected={preset === device}
                onPress={() => send({ action: "device", device: preset })}
                styles={styles}
              />
            ))}
          </View>
          <View
            style={styles.preview}
            onLayout={(event) => {
              const { width, height } = event.nativeEvent.layout;
              setAvailable({ width, height });
            }}
          >
            <View
              ref={setSurface}
              style={[
                styles.viewport,
                { width: viewport.width * scale, height: viewport.height * scale },
              ]}
              accessibilityLabel={t("viewport")}
              onStartShouldSetResponder={() => Platform.OS !== "web"}
              onResponderGrant={(event) => {
                const { locationX: x, locationY: y } = event.nativeEvent;
                touch.current = { x, y, moved: false };
                if (pointerDrag)
                  send({
                    action: "pointer",
                    phase: "down",
                    x: x / scale,
                    y: y / scale,
                    button: "left",
                  });
              }}
              onResponderMove={(event) => {
                const { locationX: x, locationY: y } = event.nativeEvent;
                const previous = touch.current;
                if (Math.abs(x - previous.x) + Math.abs(y - previous.y) > 3) previous.moved = true;
                if (pointerDrag)
                  send({
                    action: "pointer",
                    phase: "move",
                    x: x / scale,
                    y: y / scale,
                    button: "left",
                  });
                else if (previous.moved)
                  send({
                    action: "scroll",
                    x: (previous.x - x) / scale,
                    y: (previous.y - y) / scale,
                  });
                touch.current = { x, y, moved: previous.moved };
              }}
              onResponderRelease={(event) => {
                const { locationX: x, locationY: y } = event.nativeEvent;
                if (pointerDrag)
                  send({
                    action: "pointer",
                    phase: "up",
                    x: x / scale,
                    y: y / scale,
                    button: "left",
                  });
                else if (!touch.current.moved)
                  send({
                    action: "click",
                    x: x / scale,
                    y: y / scale,
                  });
              }}
              onResponderTerminate={() => {
                if (pointerDrag)
                  send({ action: "pointer", phase: "up", x: 0, y: 0, button: "left" });
              }}
            >
              {picture ? (
                <Image
                  source={{ uri: picture.uri }}
                  resizeMode="stretch"
                  style={styles.image}
                  onLoad={() => {
                    void acknowledge({
                      streamId: picture.streamId,
                      sequence: picture.sequence,
                    }).catch((cause: unknown) =>
                      setError({ key: "ackError", detail: String(cause) }),
                    );
                  }}
                  onError={() => setError({ key: "frameError" })}
                />
              ) : (
                <Text style={styles.muted}>{t("connectingChrome")}</Text>
              )}
            </View>
          </View>
          {Platform.OS !== "web" ? (
            <View style={styles.row}>
              <TextInput
                style={styles.address}
                value={keyboardText}
                placeholder={t("keyboardPlaceholder")}
                placeholderTextColor={theme.colors.foregroundMuted}
                accessibilityLabel={t("keyboard")}
                autoCorrect={false}
                autoCapitalize="none"
                onFocus={() => setKeyboardText("")}
                onChangeText={(text) => {
                  const previous = [...keyboardText];
                  const next = [...text];
                  let common = 0;
                  while (
                    common < previous.length &&
                    common < next.length &&
                    previous[common] === next[common]
                  )
                    common++;
                  for (let index = common; index < previous.length; index++)
                    send({ action: "key", key: "Backspace", phase: "press" });
                  const inserted = next.slice(common).join("");
                  if (inserted) send({ action: "type", text: inserted });
                  setKeyboardText(text);
                }}
                onSubmitEditing={() => send({ action: "key", key: "Enter", phase: "press" })}
              />
              <Action
                label={drag ? t("dragMode") : t("scrollMode")}
                onPress={() => setDrag((value) => !value)}
                styles={styles}
              />
              {(["Tab", "Escape"] as const).map((key) => (
                <Action
                  key={key}
                  label={key}
                  onPress={() => send({ action: "key", key, phase: "press" })}
                  styles={styles}
                />
              ))}
            </View>
          ) : (
            <Text style={styles.muted}>{t("webHint")}</Text>
          )}
        </View>
      )}
    </Stream>
  );
}

function Stream({
  workspaceId,
  onEvent,
  children,
}: {
  workspaceId: string;
  onEvent: (event: BrowserStreamEvent) => void;
  children: (status: string) => React.ReactNode;
}) {
  const { t } = useTranslation(messages);
  const subscription = useSubscription(browserStream, { workspaceId }, onEvent);
  return children(
    subscription.status === "error"
      ? t("streamError", { detail: subscription.error.message })
      : t(
          subscription.status === "live"
            ? "connected"
            : subscription.status === "closed"
              ? "disconnected"
              : "connecting",
        ),
  );
}
function Action({
  label,
  selected,
  onPress,
  styles,
}: {
  label: string;
  selected?: boolean;
  onPress(): void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={[styles.button, selected && styles.selected]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}
function useStyles(theme: PluginWorkspacePanelProps["theme"], compact: boolean) {
  return useMemo(
    () =>
      StyleSheet.create({
        screen: {
          flex: 1,
          padding: compact ? 10 : 18,
          gap: 10,
          backgroundColor: theme.colors.surface0,
        },
        title: { color: theme.colors.foreground, fontSize: 18, fontWeight: "600" },
        muted: { color: theme.colors.foregroundMuted },
        row: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
        address: {
          flex: 1,
          minWidth: 150,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          padding: 8,
          color: theme.colors.foreground,
        },
        button: {
          backgroundColor: theme.colors.surface2,
          padding: 8,
          borderWidth: 1,
          borderColor: "transparent",
          borderRadius: 6,
        },
        selected: { borderColor: theme.colors.foreground, borderWidth: 1 },
        buttonText: { color: theme.colors.foreground },
        preview: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center" },
        viewport: {
          backgroundColor: theme.colors.surface2,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        },
        image: { width: "100%", height: "100%" },
      }),
    [theme, compact],
  );
}
