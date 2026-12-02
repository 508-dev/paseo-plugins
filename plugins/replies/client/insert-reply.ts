import type { PluginComposer } from "@getpaseo/plugin/client";

export class ReplyInsertError extends Error {
  constructor(
    readonly key: "noComposer" | "clearDraft" | "newTurn" | "staleSuggestion",
    message: string,
  ) {
    super(message);
  }
}

export function writeReply(
  composer: Pick<PluginComposer, "prompt" | "setPrompt" | "focus"> | undefined,
  text: string,
) {
  if (!composer) throw new ReplyInsertError("noComposer", "This agent's composer is unavailable.");
  if (composer.prompt.length > 0)
    throw new ReplyInsertError(
      "clearDraft",
      "Clear your draft before inserting a suggested reply.",
    );
  composer.setPrompt(text);
  return () => composer.focus({ selection: { start: text.length, end: text.length } });
}
