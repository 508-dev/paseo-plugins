import { createBriefingHandler } from "./server/briefing";
import { generateBriefing } from "./shared/briefing";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listPullRequests, pullRequestAction } from "./shared/pull-requests";
import { callPrWatcher } from "./server/pull-requests";
import { actionFeed } from "./shared/action-feed";
import { readActionFeed } from "./server/action-feed";

export default function contribute(server: PluginServerContext) {
  server.handle(actionFeed, readActionFeed);
  server.handle(generateBriefing, createBriefingHandler());
  server.handle(listPullRequests, (input) =>
    callPrWatcher({ operation: "list", ...input }, listPullRequests.output),
  );
  server.handle(pullRequestAction, (input) => callPrWatcher(input, pullRequestAction.output));
  return () => {};
}
