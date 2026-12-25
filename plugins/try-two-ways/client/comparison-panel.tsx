import {
  type PluginWorkspacePanelProps,
  usePaseo,
  useRpc,
  useTabState,
} from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { diff, comparisonResult, snapshot, type ComparisonResult } from "../shared/comparison";
import { launchComparison } from "./launch";
import { z } from "zod";

const tabSchema = z.object({ result: comparisonResult.optional() });
const activeLaunches = new Set<string>();
type Theme = PluginWorkspacePanelProps["theme"];
type Choice = { id: string; label: string };

export function ComparisonPanel({
  host,
  layout,
  navigation,
  tab,
  theme,
  workspaceId,
}: PluginWorkspacePanelProps) {
  const paseo = usePaseo();
  const readSnapshot = useRpc(snapshot);
  const [state, setState] = useTabState(tab, tabSchema, {});
  const [cwd, setCwd] = useState<string>();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [loading, setLoading] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [providers, setProviders] = useState<[string, string]>(["", ""]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const launching = useRef(false);
  const launchKey = `${host.id}/${workspaceId}`;

  useEffect(() => {
    let ignore = false;
    async function discover() {
      try {
        const workspace = await paseo.workspaces.ref(workspaceId).refresh();
        const directory = workspace?.workspaceDirectory;
        if (!directory) throw new Error("The workspace directory is unavailable.");
        const available = await paseo.providers.waitForReady({ cwd: directory, timeoutMs: 15_000 });
        if (ignore) return;
        setCwd(directory);
        setChoices(
          available.entries.flatMap((provider) =>
            provider.status === "ready"
              ? (provider.models ?? []).map((model) => ({
                  id: `${provider.provider}/${model.id}`,
                  label: `${model.label ?? model.id} · ${provider.provider}`,
                }))
              : [],
          ),
        );
      } catch (cause) {
        if (!ignore) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!ignore) setLoading(false);
      }
    }
    void discover();
    return () => {
      ignore = true;
    };
  }, [paseo, workspaceId]);

  const canLaunch = Boolean(cwd && prompt.trim() && providers.every(Boolean) && !busy);
  async function start() {
    if (!canLaunch || !cwd || launching.current) return;
    if (activeLaunches.has(launchKey)) {
      setError("A comparison is already starting in this workspace.");
      return;
    }
    launching.current = true;
    activeLaunches.add(launchKey);
    setBusy(true);
    setError("");
    try {
      const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await launchComparison(
        {
          snapshot: (id) => readSnapshot({ workspaceId: id }),
          createWorkspace: (label, base) =>
            paseo.workspaces.create({
              title: `Comparison ${label} · ${prompt.trim().slice(0, 48)}`,
              source: {
                kind: "worktree",
                cwd,
                action: "branch-off",
                refName: base,
                branchName: `compare-${key}-${label.toLowerCase()}`,
              },
            }),
          async createAgent(id, provider, task) {
            const agent = await paseo.workspaces
              .ref(id)
              .agents.create({ config: { provider }, prompt: task });
            return agent.id;
          },
        },
        workspaceId,
        providers,
        prompt.trim(),
        (result) => setState({ result }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      activeLaunches.delete(launchKey);
      launching.current = false;
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={{ padding: layout.compact ? 14 : 20, gap: 16 }}>
      <Text
        accessibilityRole="header"
        style={{ color: theme.colors.foreground, fontSize: 20, fontWeight: "600" }}
      >
        Try two ways
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted }}>
        Start two agents with the same task in separate worktrees from the current Git commit.
      </Text>
      <TextInput
        accessibilityLabel="Task"
        placeholder="Task for both agents"
        placeholderTextColor={theme.colors.foregroundMuted}
        multiline
        editable={!busy}
        maxLength={24000}
        value={prompt}
        onChangeText={setPrompt}
        style={{ ...field(theme), minHeight: 86, textAlignVertical: "top" }}
      />
      {loading ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>Finding available models…</Text>
      ) : choices.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          No provider models are ready on this host.
        </Text>
      ) : (
        <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 12 }}>
          {(["A", "B"] as const).map((label, index) => (
            <ModelChoice
              key={label}
              label={`Attempt ${label} model`}
              choices={choices}
              selected={providers[index] ?? ""}
              disabled={busy}
              theme={theme}
              onSelect={(provider) =>
                setProviders(([a, b]) => (index === 0 ? [provider, b] : [a, provider]))
              }
            />
          ))}
        </View>
      )}
      <Action
        title={busy ? "Starting comparison…" : "Start both agents"}
        theme={theme}
        disabled={!canLaunch}
        onPress={() => void start()}
      />
      {Boolean(error) && <Text style={{ color: theme.colors.statusDanger }}>{error}</Text>}
      {state.result && (
        <View style={{ gap: 12 }}>
          <Text style={{ color: theme.colors.foregroundMuted }} selectable>
            Base commit {state.result.base.slice(0, 12)}
          </Text>
          <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 12 }}>
            {state.result.attempts.map((attempt) => (
              <Attempt
                key={`${state.result?.base}/${attempt.label}/${attempt.workspaceId}`}
                attempt={attempt}
                base={state.result!.base}
                busy={busy}
                theme={theme}
                navigation={navigation}
              />
            ))}
          </View>
        </View>
      )}
    </ScrollView>
  );
}

function field(theme: Theme) {
  return {
    color: theme.colors.foreground,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 6,
    padding: 8,
  };
}

function Action({
  title,
  theme,
  disabled,
  onPress,
}: {
  title: string;
  theme: Theme;
  disabled?: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{ ...field(theme), opacity: disabled ? 0.55 : 1, alignSelf: "flex-start" }}
    >
      <Text style={{ color: theme.colors.accent }}>{title}</Text>
    </Pressable>
  );
}

function ModelChoice({
  label,
  choices,
  selected,
  theme,
  disabled,
  onSelect,
}: {
  label: string;
  choices: Choice[];
  selected: string;
  theme: Theme;
  disabled: boolean;
  onSelect(value: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = choices
    .filter(({ id, label: name }) => `${id} ${name}`.toLowerCase().includes(query.toLowerCase()))
    .slice(0, 8);
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <Text style={{ color: theme.colors.foreground }}>{label}</Text>
      <Action
        title={choices.find((choice) => choice.id === selected)?.label ?? "Choose model"}
        theme={theme}
        disabled={disabled}
        onPress={() => {
          setQuery("");
          setOpen(!open);
        }}
      />
      {open && !disabled && (
        <>
          <TextInput
            accessibilityLabel={`Filter ${label}`}
            placeholder="Filter models"
            placeholderTextColor={theme.colors.foregroundMuted}
            value={query}
            onChangeText={setQuery}
            style={field(theme)}
          />
          {matches.map((model) => (
            <Pressable
              accessibilityRole="button"
              key={model.id}
              style={{ padding: 6 }}
              onPress={() => {
                onSelect(model.id);
                setOpen(false);
              }}
            >
              <Text style={{ color: theme.colors.foreground }}>{model.label}</Text>
            </Pressable>
          ))}
          {matches.length === 0 && (
            <Text style={{ color: theme.colors.foregroundMuted }}>No matching models.</Text>
          )}
        </>
      )}
    </View>
  );
}

function Attempt({
  attempt,
  base,
  busy,
  theme,
  navigation,
}: {
  attempt: ComparisonResult["attempts"][number];
  base: string;
  busy: boolean;
  theme: Theme;
  navigation: PluginWorkspacePanelProps["navigation"];
}) {
  const read = useRpc(diff);
  const [details, setDetails] = useState<Awaited<ReturnType<typeof read>>>();
  const [failure, setFailure] = useState("");
  const [reading, setReading] = useState(false);
  const { workspaceId, agentId } = attempt;

  async function inspect() {
    if (!workspaceId || reading) return;
    setReading(true);
    setFailure("");
    try {
      setDetails(await read({ workspaceId, base }));
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setReading(false);
    }
  }

  return (
    <View style={{ ...field(theme), flex: 1, gap: 8 }}>
      <Text
        accessibilityRole="header"
        style={{ color: theme.colors.foreground, fontWeight: "600" }}
      >
        Attempt {attempt.label}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted }}>{attempt.provider}</Text>
      {attempt.error && <Text style={{ color: theme.colors.statusDanger }}>{attempt.error}</Text>}
      {!attempt.error && !attempt.agentId && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {busy ? "Preparing worktree…" : "Launch outcome unavailable"}
        </Text>
      )}
      {workspaceId && navigation && (
        <Action
          title={agentId ? "Open agent" : "Open worktree"}
          theme={theme}
          onPress={() => {
            if (agentId) navigation.openAgent({ agentId });
            else navigation.openWorkspace({ workspaceId });
          }}
        />
      )}
      {workspaceId && (
        <Action
          title={reading ? "Reading changes…" : "Inspect changes"}
          theme={theme}
          disabled={reading}
          onPress={() => void inspect()}
        />
      )}
      {Boolean(failure) && <Text style={{ color: theme.colors.statusDanger }}>{failure}</Text>}
      {details && (
        <Text selectable style={{ color: theme.colors.foreground }}>
          {details.tracked.trim() || "No tracked changes."}
          {details.untracked && `\n\nUntracked files\n${details.untracked.trimEnd()}`}
          {details.truncated && "\n\nMore changes are available in the worktree."}
        </Text>
      )}
    </View>
  );
}
