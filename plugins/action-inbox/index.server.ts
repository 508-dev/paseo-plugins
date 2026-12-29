import { report } from "./server/report";
import { describe, describeReads, queryRead } from "./server/reads";
import { createBriefingHandler, readBriefingStatus } from "./server/briefing";
import { generateBriefing, briefingStatus } from "./shared/briefing";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listPullRequests, pullRequestAction } from "./shared/pull-requests";
import { callPrWatcher } from "./server/pull-requests";
import { actionFeed } from "./shared/action-feed";
import { readActionFeed } from "./server/action-feed";

export default function contribute(server: PluginServerContext) {
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "interactive") return { ...request, tools: [...request.tools, report] };
  });
  server.handle(describeReads, describe);
  server.handle(queryRead, async ({ id, input }, context) => ({
    id,
    data: await readActionFeed(input, context),
  }));

  server.handle(actionFeed, readActionFeed);
  server.handle(briefingStatus, readBriefingStatus);
  server.handle(generateBriefing, createBriefingHandler());
  server.handle(listPullRequests, (input) =>
    callPrWatcher({ operation: "list", ...input }, listPullRequests.output),
  );
  server.handle(pullRequestAction, (input) => callPrWatcher(input, pullRequestAction.output));
  return () => {};
}
