import { useCallback, useState, useMemo, type ComponentType } from "react";
import { View, Text, Pressable } from "react-native";
import { useQuery } from "@tanstack/react-query";
import * as clientSDK from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { listVariables } from "../shared/environment";
import { secretChoices } from "./secret-choices";
import { useQueueWarning } from "./queue-read";
import { Field } from "./field";

// Both APIs postdate our minimum supported host. No fallback to the focused chat.
type Context = {
  theme: PluginTheme;
  workspaceId: string;
  agentId: string;
  host: { id: string; label: string };
};
type Popover = Context & { close(): void };
type PillProps = Context & { openPopover(content: ComponentType<Popover>): void };
type Composer = { insertText(text: string): void; focus(): Promise<void> };
const { useComposers } = clientSDK as unknown as {
  useComposers?: (selector: { agentId: string }) => readonly Composer[];
};
const { ComposerPill } = ui as unknown as {
  ComposerPill?: ComponentType<{ icon: string; label: string; title: string; onPress(): void }>;
};

export function registerSecrets(client: clientSDK.PluginClientContext) {
  const host = client as clientSDK.PluginClientContext & {
    addComposerPillItem?(o: {
      id: string;
      title: string;
      Component: ComponentType<PillProps>;
    }): void;
  };
  if (ComposerPill && useComposers)
    host.addComposerPillItem?.({
      id: "insert-secret",
      title: "Insert a secret reference",
      Component: SecretPill,
    });
}
const warningText =
  "Project Environment can’t check all permissions and suggested changes. It’ll retry automatically.";
export function SecretPill({ agentId, workspaceId, openPopover, host }: PillProps) {
  const warning = useQueueWarning(host.id, workspaceId);
  const open = useCallback(() => openPopover(SecretPicker), [openPopover]);
  if (!ComposerPill || !agentId || !workspaceId) return null;
  return (
    <ComposerPill
      icon={warning ? "TriangleAlert" : "KeyRound"}
      label="Secrets"
      title={warning ? warningText : "Insert a secret reference"}
      onPress={open}
    />
  );
}
export function SecretPicker({ theme, agentId, workspaceId, host, close }: Popover) {
  const warning = useQueueWarning(host.id, workspaceId);
  const [composer] = useComposers!({ agentId });
  const list = clientSDK.useRpc(listVariables);
  const [search, filter] = useState("");
  const [failed, setFailed] = useState(false);
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["project-environment", "insert", host.id, workspaceId],
    queryFn: () => list({ workspaceId }),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const retry = useCallback(() => void refetch(), [refetch]);
  const choices = useMemo(
    () =>
      data
        ? secretChoices(data, search).map((choice) => ({
            ...choice,
            insert: () => {
              if (!composer) return;
              try {
                composer.insertText(choice.text);
              } catch {
                setFailed(true);
                return;
              }
              close();
              void composer.focus().catch(() => {});
            },
          }))
        : [],
    [data, search, composer, close],
  );
  const style = useMemo(
    () => ({
      body: { padding: 14, gap: 10, width: 360, maxWidth: "100%" as const },
      scroll: { maxHeight: 310 },
      option: {
        paddingVertical: 10,
        gap: 4,
        borderBottomColor: theme.colors.border,
        borderBottomWidth: 1,
      },
      name: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      detail: { color: theme.colors.foregroundMuted, fontSize: 13 },
      link: { color: theme.colors.accent },
    }),
    [theme],
  );
  return (
    <View style={style.body}>
      {warning && <Text style={style.detail}>{warningText}</Text>}
      <Field
        label={"Secrets · " + host.label}
        placeholder="Search names or operations"
        value={search}
        onChangeText={filter}
        theme={theme}
      />
      <Text style={style.detail}>
        Insert a reference in this draft. Access rules stay the same.
      </Text>
      {isFetching ? (
        <Text style={style.detail}>Checking workspace…</Text>
      ) : isError ? (
        <Pressable accessibilityRole="button" onPress={retry}>
          <Text style={style.link}>Couldn’t load secrets. Retry</Text>
        </Pressable>
      ) : !composer || failed ? (
        <Text style={style.detail}>Reopen this chat to insert a reference.</Text>
      ) : !choices.length ? (
        <Text style={style.detail}>
          {search ? "No matches" : "No variables available in this workspace."}
        </Text>
      ) : (
        <ui.ScrollView style={style.scroll} keyboardShouldPersistTaps="handled">
          {choices.map((o) => (
            <Pressable
              key={o.text}
              accessibilityRole="button"
              style={style.option}
              onPress={o.insert}
            >
              <Text style={style.name}>{o.name}</Text>
              <Text style={style.detail}>
                {o.scope} · {o.policy}
              </Text>
              {o.destination && <Text style={style.detail}>{o.destination}</Text>}
            </Pressable>
          ))}
        </ui.ScrollView>
      )}
    </View>
  );
}
