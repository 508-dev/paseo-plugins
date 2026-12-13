import type { PaseoProviderSnapshotResult } from "@getpaseo/client";

type Entry = PaseoProviderSnapshotResult["entries"][number];
type Preference = { provider: string; model?: string; thinkingOptionId?: string };

// Model families, not release IDs. Match IDs and labels so models supplied by
// third-party Paseo providers are eligible too.
const economical =
  /(?:^|[^a-z])(terra|haiku|flash|mini|nano|small|lite|minimax|nemotron)(?:[^a-z]|$)/i;
export function briefingProviders(entries: Entry[], preferences: Preference[]) {
  const ready = entries.filter((e) => e.enabled && e.status === "ready");
  const choices: { provider: string; model: string; modeId?: string; thinkingOptionId?: string }[] =
    [];
  function add(entry: Entry, model: NonNullable<Entry["models"]>[number], thinking?: string) {
    if (choices.some((c) => c.provider === entry.provider && c.model === model.id)) return;
    const mode = ["plan", "read-only", "ask", "default", "auto"]
      .map((id) => entry.modes?.find((m) => m.id === id))
      .find(Boolean);
    if (!mode && entry.modes?.length) return;
    choices.push({
      provider: entry.provider,
      model: model.id,
      modeId: mode?.id,
      thinkingOptionId: thinking ?? model.thinkingOptions?.find((o) => o.id === "low")?.id,
    });
  }
  for (const pref of preferences) {
    const entry = ready.find((e) => e.provider === pref.provider);
    const models = entry?.models?.filter((m) => m.isSelectable !== false) ?? [];
    const requested = pref.model;
    const model = requested
      ? models.find((m) => m.id === requested || m.aliases?.includes(requested))
      : (models.find((m) => m.isDefault) ?? models[0]);
    if (entry && model) add(entry, model, pref.thinkingOptionId);
  }
  for (const entry of ready) {
    const models = (entry.models ?? []).filter(
      (m) =>
        m.isSelectable !== false &&
        (economical.test(m.id + " " + m.label) ||
          /low[- ]cost|cost[- ]efficient|economical|lightweight/i.test(m.description ?? "")) &&
        !/legacy|deprecated|retired/i.test(m.description ?? ""),
    );
    models.sort((a, b) => b.id.localeCompare(a.id, "en", { numeric: true }));
    if (models[0]) add(entry, models[0]);
  }
  return choices;
}
