# Paseo action inbox

**Needs you** keeps unanswered questions, approvals and permission requests in one queue across your connected hosts. The sidebar counts live requests, including those from subagents. Reading or opening a request leaves it in the queue until its owner clears it.

- **Needs you** shows the longest-waiting requests first. Use **Context** on desktop for recent messages, or open the agent for the full thread. A single question shows its choices on mobile. When the queue clears, **Worth a look** surfaces up to three live blockers, starting with unhealthy watches. Issues covered by a healthy watch stay in Blocked. Running agents and a review shortcut follow.
- **Blocked** lists failed runs, PR issues and unhealthy watches. **Watching** identifies issues already covered by automation.
- **Running** shows active workers grouped by project. Tap a worker to open the thread. Use **Queue → Projects** for idle projects, managers and the full worker list.
- **Review** lists finished work awaiting review.

On a pull request card, select a workspace name to open it on the listed host. If several workspaces match, each has its own link. Select the PR title to open GitHub.

Use **Queue** to switch to **Agents** or **Pull requests**. Host and project filters apply throughout. When a host disconnects, cached rows stay visible with their last refresh time. The counts exclude these read-only rows until a successful refresh.

### Catch up and triage

Open **Reports** on Needs you to see the latest outcome each agent reported in the last 24 hours and open its thread. This is a snapshot of the selected projects and hosts. A missing report says nothing about whether a deployment succeeded. Expand **Projects** to see workers grouped by workspace, parent and unambiguous PR matches on the same host and branch.

- **Blocked** surfaces overdue merge, deploy and usage-limit reports once the agent stops. The default deadline is 30 minutes after the report. **Check delivery** asks the owner for status. **Resume** asks it to check a possible usage limit and continue the authorized task. **Copy handoff** puts a note on your clipboard for you to share. No action runs automatically.
- With an updated PR Watcher, an unwatched ready PR with no GitHub updates for 30 minutes also appears for inspection. This is a hint, not evidence of a failed merge.
- Turn on **Triage** and use the arrows or focus the desktop **J / K** field to move down or up. When the focused row disappears, the next available row takes its place. **Tomorrow** snoozes until 8 a.m. local time. PRs can also wait for a change or for pending checks to settle. Conditions are evaluated on refresh and expire after seven days. Use **Snoozed** to bring a row back early. Snoozing is device-local and leaves the unresolved badge intact. Permission approvals remain visible.
- In **Review**, select finished agents and confirm **Archive**. Each agent is fetched again before archiving. Changed, busy or pending agents are skipped. Approvals are always individual.

### Reporting from an interactive agent

On hosts that load the plugin's agent tool, use `inbox_report` to ask one explicit question at a time. Supply two to five unique options. The optional recommendation is a zero-based index and never preselects an answer.

```json
{
  "operation": "ask",
  "decision": {
    "question": "Where should the team review the layout?",
    "options": ["Staging site", "Existing preview"],
    "recommended": 1,
    "unblocks": "Editorial sign-off"
  }
}
```

**Send choice** rechecks the question and sends the answer as a message to its owner. After receiving it, call `inbox_report` with `{"operation":"resolve","revision":"<returned UUID>"}`. An answer grants no native permissions. Keep secrets out of reports and choices.

For outcomes, send `{"operation":"progress","outcome":{"stage":"awaitingDeploy","detail":"Checkout merged, waiting for verification"}}`. Add an optional ISO timestamp with timezone as `outcome.dueAt`. Stages are `awaitingMerge`, `awaitingDeploy`, `limited`, `merged`, `deployed` and `resumed`. A new progress report replaces the previous one. Use `{"operation":"clear"}` to remove only the outcome.

### Optional Loop tasks

Open the settings dropdown on **Needs you** and select a Loop workspace. Eligible workspaces expose `pendingHumanActions.items` as a list of `[label, description, HTTPS source link]` tuples. Each distinct step opens its original source. Clearing the source entry removes the step on refresh. The selection is device-local and off by default. The plugin never turns a message or a stalled run into an approval.

## Install

Use Paseo **0.16.0-beta.1 or newer** on the app and daemon, with Node and npm on the daemon's command path. On the target host, turn on **Settings → Plugins → Enable plugins**.

To install the version shown below directly from this repository, run this on the daemon host:

```sh
paseo plugin install git:508-dev/paseo-plugins:plugins/action-inbox
```

To install the reviewed version from the Paseo registry, run:

```sh
paseo plugin install 508-dev/action-inbox
```

Open **Action Inbox** in the sidebar. The inbox can read all online hosts connected to the app from a single installation.

### Enable pull requests

For PR discovery and watches, install Action Inbox with the same installation ID and install PR Watcher on each host whose PRs you want to view. Install the GitHub CLI on that daemon machine and authenticate it with read access to the repositories you want to follow.

```sh
gh auth status
paseo plugin install git:508-dev/paseo-plugins:plugins/pr-watcher
```

Open **Action Inbox** and choose **Pull requests** in the view picker. Cross-host PRs require a client with the `callHostRpc` SDK capability. Earlier clients can show PRs from the plugin screen’s host and agent requests across all online hosts. [PR Watcher setup](../pr-watcher/README.md#setup)

## Screenshots

### Triage walkthrough

Synthetic examples rendered at desktop and phone widths with a simulated Paseo host.

| Interaction                     | Desktop                                                | Phone                                                  |
| ------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| Choose an answer before sending | [Decision](docs/screenshots/queue-brief-desktop.png)   | [Decision](docs/screenshots/queue-brief-compact.png)   |
| Inspect delayed work            | [Blocked](docs/screenshots/queue-delays-desktop.png)   | [Blocked](docs/screenshots/queue-delays-compact.png)   |
| Inspect related workers         | [Projects](docs/screenshots/queue-workers-desktop.png) | [Projects](docs/screenshots/queue-workers-compact.png) |
| Confirm selected agents         | [Archive](docs/screenshots/queue-archive-desktop.png)  | [Archive](docs/screenshots/queue-archive-compact.png)  |

### Needs you

Each request starts with the project badge and workspace name. The host, age and agent sit underneath. These synthetic examples show the same long question on desktop and mobile.

<img src="docs/screenshots/queue-identity-desktop.png" alt="Project badge and workspace above a long editorial question on desktop" width="850">

<img src="docs/screenshots/queue-identity-compact.png" alt="A wrapped workspace heading, complete question and two inline approvals" width="340">
<img src="docs/screenshots/queue-mobile.png" alt="A single question with choices and a native answer action" width="340">

### When the queue clears

<img src="docs/screenshots/queue-home.png" alt="Caught up with one paused watch and three active workers" width="850">

A plus sign marks a partial count. A dash means the total is unknown. If PR status fails on one host, use **Retry** to refresh it or **Details** for diagnostics. A PR lookup failure leaves the decision queue available.

### Project drill-down

<img src="docs/screenshots/queue-directory.png" alt="Running workers and their manager in an expanded project" width="850">

### Agents

Each row leads with the workspace name, with the agent name and latest progress below it. These desktop and compact previews use example data.

<img src="docs/screenshots/workspace-first-desktop.png" alt="Desktop Action Inbox showing workspace names, agent names, and short progress excerpts" width="850">

<img src="docs/screenshots/workspace-first-compact.png" alt="Compact Agents view with project, unread, failure and subagent controls" width="390">

### Pull requests

The desktop preview shows PRs from two hosts. The compact preview filters to the PR with failing checks.

<img src="docs/screenshots/pull-requests-desktop.png" alt="Desktop Pull requests view with a healthy PR and a PR with failing checks" width="850">

<img src="docs/screenshots/pull-requests-compact.png" alt="Compact Pull requests view filtered to the PR with failing checks" width="390">

## Behavior and limits

- The **Pull requests** view lists open GitHub PRs for active workspaces and existing watches on online hosts. Each host loads independently. Fix and watch requests go to the host on the PR row. Use **Load more workspaces** to continue scanning.
- **Fix this PR** sends immediately after a complete workspace scan when one eligible main agent is idle and PR Watcher supports live verification. Otherwise you choose the recipient. PR Watcher rechecks the branch and PR before a direct send. If delivery is uncertain, check the named agent first. While the inbox stays open, retry uses the same agent and message ID. A missing recipient disables retry. **Send again** opens the picker to confirm a repeat request. For a running agent, **Steer agent** sends the request during the current turn. Paseo may replace that turn if the provider cannot steer. Steering requires an updated PR Watcher on the host that owns the agent. **Watch PR** uses PR Watcher to follow later activity. It does not send a follow-up for issues already present when you start the watch.
- After five automatic follow-ups, PR Watcher keeps polling and resumes silently when the PR recovers. Open **Watch paused → Resume now** to allow five more follow-ups sooner. This control requires the updated PR Watcher on the host that owns the watch.
- Tap a row to open its agent tab on mobile or in a compact window. The envelope button changes read status.
- The sidebar and inbox share a refresh when an online host reports a new or resolved decision. A 20-second poll and manual Refresh action are also available. The plugin reads active, non-background agents from online hosts. Offline hosts are named in the screen; their last known state is not shown as current.
- The inbox reads up to 1,000 active agents per host. A host with more is marked as truncated.
- **Latest update** shows a short excerpt from the agent's latest turn when a recent assistant message is available. The inbox loads previews as you browse and uses the agent's existing timeline without making a model call.
- **Unread** is local to this device and plugin installation ID. New items start unread. Open an agent, mark an item read or unread, or mark the currently filtered items read together. Viewing the inbox alone does not mark items read. A revised permission or later completion becomes unread again. Read markers survive app reloads and retain the most recent 5,000 items; they contain identifiers and content fingerprints, not request bodies. They do not sync between devices.
- **Host and project filters** combine with the Unread filter. Projects with the same name on different hosts remain separate; each project option names its host. The sidebar count always covers all online hosts.
- **Show failures** is off by default and remembers your choice on this device. The switch counts unread failures for the selected host and project in either position. Hidden failures are excluded from the sidebar badge and **Mark all read**.
- **Show subagents** is off by default and remembers your choice on this device. The switch filters routine work in Agents, Blocked and Review. All pending subagent permissions still appear in Needs you and the sidebar count.
- A **question** shows the question text and a short preview of its choices. **Answer question** opens Paseo's native form for the full structured or freeform answer.
- A **tool approval** starts with a short summary. Review the diff or exact shell command and working directory directly on the card, then choose **Allow** or **Deny**. **Show raw request** opens the provider payload. Other request shapes show the full payload directly. Unread rows have an accent stripe, and a short confirmation identifies each successful response or read toggle. As before, direct provider actions appear only when the entire detail fits within 4,000 characters. The plugin rechecks the pending request and rejects changed payloads before sending a response. Long tool requests, plans, modes, and other permission kinds open in the native agent view for review.
- **Ready to review** means Paseo marked a finished agent as needing attention. It does not mean a pull request or CI check is ready to merge.
- Marking an item read does not clear workspace attention or answer a request. The plugin does not resume failed runs or queue actions for offline hosts. The sidebar count tracks unresolved human requests.

## Show failures screenshots

- [Desktop with failures hidden and two unread failures counted](docs/screenshots/failures-hidden.png)
- [Compact view with failures shown](docs/screenshots/failures-shown-compact.png)

## Read priorities from an integration

Call `actions.list.v1` on the installed `action-inbox` plugin through the
Paseo client on the host you want to read. Pass an optional exact `workspaceId`,
`limit` and `after` from the previous response's `nextCursor`. The feed uses
the inbox's decision and PR ranking, reports partial source scans, and
indicates when PR Watcher is unavailable or needs an update for scoped reads.
It uses live agent state and PR Watcher's read cache. Device read preferences
and AI briefing generation stay in the app. Suggested steps describe what to
inspect or decide using the owning agent or PR.

## Development

```sh
npm ci --include=dev --legacy-peer-deps --ignore-scripts
npm run typecheck
npm run lint
npm run format:check
npm run test
```

The lockfile pins development dependencies. The plugin has no daemon-side network service or background process.

### Priority briefing

**Needs you** can add short AI notes on foreground open or after switching hosts. Notes never change the waiting order, actions or counts. Loop entries and offline snapshots are excluded. Open **AI picks** or **Queue settings** to see the model used or the next eligible model. Checking the model does not generate a briefing. **What’s shared?** shows the destination and the host’s last recorded generation error. Turn off **Prioritize with AI on open** to stop automatic sharing for every host on this device. Earlier opt-outs carry forward. **Find priorities** still requests a single briefing. Background polling and sidebar badges never start generation.

With one host selected, its visible items go to that host for generation. With **All hosts**, up to twelve visible items from connected hosts go to the host shown in the screen header. That host sends workspace or repository names, titles and status categories to a model provider. Provider quota applies. Clients without remote RPC support cannot generate on a different host.

The host uses Paseo’s catalog and metadata-generation preferences to select an eligible model. The current tool-free runners use the host’s Claude CLI (with safe mode, an empty tool set and strict MCP configuration) or Pi CLI (with tools and extensions disabled). The CLI must support all isolation flags. Native Codex and other agent-only runners are skipped. Each generation tries one model. A failure leaves the plain inbox available without trying a second model. Model availability can change between preview and generation. Paseo does not tell the plugin which models are free on your account.

The host keeps the most recent generation failure in `$PASEO_HOME/plugins/action-inbox-last-failure.json` (default `~/.paseo/plugins/`). It contains only the UTC timestamp, model ID if known, and error category. The record is shared across that host’s clients and survives successful calls until replaced or deleted. Client connection failures may never reach the host. Distinct filters can generate concurrently, and matching results are reused for five minutes.

Open **Host status** to check which hosts are offline or need a client update for cross-host PRs. The details appear automatically when the list is empty or you select an affected host.
