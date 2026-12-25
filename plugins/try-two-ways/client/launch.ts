import type { ComparisonResult } from "../shared/comparison";

interface LaunchDependencies {
  snapshot(workspaceId: string): Promise<{ head: string; clean: boolean }>;
  createWorkspace(
    label: "A" | "B",
    base: string,
  ): Promise<{ id: string; directory: string | null }>;
  createAgent(workspaceId: string, provider: string, prompt: string): Promise<string>;
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export async function launchComparison(
  deps: LaunchDependencies,
  workspaceId: string,
  providers: [string, string],
  prompt: string,
  save: (result: ComparisonResult) => void,
) {
  const initial = await deps.snapshot(workspaceId);
  if (!initial.clean) {
    throw new Error("Commit or stash the source workspace changes before starting a comparison.");
  }

  const result: ComparisonResult = {
    base: initial.head,
    attempts: [
      { label: "A", provider: providers[0] },
      { label: "B", provider: providers[1] },
    ],
  };
  const publish = () =>
    save({ ...result, attempts: [{ ...result.attempts[0] }, { ...result.attempts[1] }] });
  publish();

  const created = await Promise.all(
    result.attempts.map(async (attempt) => {
      try {
        const workspace = await deps.createWorkspace(attempt.label, result.base);
        attempt.workspaceId = workspace.id;
        publish();
        const checkout = await deps.snapshot(workspace.id);
        if (!checkout.clean || checkout.head !== result.base) {
          throw new Error("The worktree was changed during setup or is at the wrong commit.");
        }
        if (!workspace.directory) throw new Error("The worktree directory is unavailable.");
        return { id: workspace.id, directory: workspace.directory };
      } catch (error) {
        attempt.error = reason(error);
        publish();
        return null;
      }
    }),
  );

  const [first, second] = created;
  if (!first || !second || first.id === second.id || first.directory === second.directory) {
    for (const attempt of result.attempts) {
      attempt.error ??= "The two verified worktrees were not available. No agent started.";
    }
    publish();
    return;
  }

  await Promise.all(
    result.attempts.map(async (attempt, index) => {
      try {
        attempt.agentId = await deps.createAgent(created[index]!.id, attempt.provider, prompt);
      } catch (error) {
        attempt.error = reason(error);
      }
      publish();
    }),
  );
}
