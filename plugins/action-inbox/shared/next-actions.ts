import type { InboxCard } from "./inbox-model";
import type { InboxPullRequest } from "./pull-requests";

export function watchNeedsAttention(watch: InboxPullRequest["watches"][number]) {
  return watch.status === "paused" || watch.status === "uncertain" || Boolean(watch.lastError);
}

export function inlineResumeWatch(pr: InboxPullRequest) {
  const [watch] = pr.watches;
  return pr.status !== "closed" &&
    pr.watches.length === 1 &&
    watch.status === "paused" &&
    watch.canResume
    ? watch
    : undefined;
}

export function needsAttention(pr: InboxPullRequest) {
  return (
    pr.issues.length > 0 || pr.status === "unavailable" || pr.watches.some(watchNeedsAttention)
  );
}

export type HostedPr = InboxPullRequest & { hostId: string; hostLabel: string };
export type ActionRow =
  | { key: string; agent: InboxCard }
  | { key: string; pr: HostedPr; completion?: InboxCard };

export function prKey(pr: HostedPr) {
  return JSON.stringify([pr.hostId, pr.url.toLowerCase()]);
}

export function actionRows(cards: InboxCard[], prs: HostedPr[], allPrs = prs): ActionRow[] {
  const agent = (card: InboxCard) => ({ key: card.key, agent: card });
  // Index every discovered PR, including healthy PRs hidden from Next actions.
  const branches = new Map<string, HostedPr | null>();
  for (const pr of allPrs) {
    for (const target of pr.targets) {
      const key = JSON.stringify([pr.hostId, target.workspaceId, target.expectedBranch]);
      branches.set(key, branches.has(key) ? null : pr);
    }
  }
  const candidates = new Map<string, InboxCard | null>();
  for (const card of cards) {
    if (card.kind !== "review" || !card.workspaceId || !card.branch) continue;
    const match = branches.get(JSON.stringify([card.hostId, card.workspaceId, card.branch]));
    if (!match) continue;
    const key = prKey(match);
    candidates.set(key, candidates.has(key) ? null : card);
  }
  const paired = new Set<string>();
  const pulls = prs.map((pr) => {
    const completion = candidates.get(prKey(pr)) ?? undefined;
    if (completion) paired.add(completion.key);
    return { key: prKey(pr), pr, completion };
  });
  return [
    ...cards.filter((card) => card.kind !== "review" && card.kind !== "failed").map(agent),
    ...pulls,
    ...cards
      .filter((card) => card.kind === "failed" || (card.kind === "review" && !paired.has(card.key)))
      .map(agent),
  ];
}
