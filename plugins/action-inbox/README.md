# Paseo action inbox

The inbox opens on **Needs attention**, with questions and approvals first, followed by blocked pull requests and finished work. Use the view picker to focus on **Agents** for project and unread filters, or **Pull requests** to browse healthy and blocked PRs together. The host filter applies across views.

The sidebar shows the unread count across online hosts. Reading an item keeps it in the inbox until its underlying request or attention state is resolved.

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

### Approval read receipt

After marking a pending approval as read, the inbox shows a receipt with its workspace and request. This isolated fixture uses a synthetic request and omits PR Watcher.

<img src="docs/screenshots/approval-read-receipt.png" alt="Action Inbox approval marked read with a workspace receipt" width="850">

### Needs attention

These browser fixtures show a question from Review host and a failing PR from Build host. The finished agent’s update appears alongside its PR when the host, workspace, and branch match uniquely.

<img src="docs/screenshots/next-actions-desktop.png" alt="Needs attention on desktop showing a decision and a failing PR from different hosts" width="850">

<img src="docs/screenshots/next-actions-compact.png" alt="Needs attention on mobile with the owning host and a Fix this PR action" width="390">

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
- After five automatic follow-ups, PR Watcher keeps polling and resumes silently when the PR recovers. Recovery requires a clean, non-draft PR without requested changes and with passing, skipped or neutral checks. An hour after the fifth send, a new conflict, a failure in a different check, or a new request for changes can also restart a non-draft watch. The first message covers only those new issues. Commits, reruns of the same failing check, comments and approvals alone leave it paused. Tap **Resume now** on the PR card to allow five more follow-ups. For multiple watches, open the watch list and choose the agent. Resuming preserves delivery history and does not resend previously handled events. This control requires the updated PR Watcher on the host that owns the watch.
- Tap a row to open its agent tab on mobile or in a compact window. The envelope button changes read status.
- The sidebar and inbox share a refresh when an online host reports a new or resolved decision. A 20-second poll and manual Refresh action are also available. The plugin reads active, non-background agents from online hosts. Offline hosts are named in the screen; their last known state is not shown as current.
- The inbox reads up to 1,000 active agents per host. A host with more is marked as truncated.
- **Latest update** shows a short excerpt from the agent's latest turn when a recent assistant message is available. The inbox loads previews as you browse and uses the agent's existing timeline without making a model call.
- **Unread** is local to this device and plugin installation ID. New items start unread. Open an agent, mark an item read or unread, or mark the currently filtered items read together. Viewing the inbox alone does not mark items read. A revised permission or later completion becomes unread again. Read markers survive app reloads and retain the most recent 5,000 items; they contain identifiers and content fingerprints, not request bodies. They do not sync between devices.
- **Host and project filters** combine with the Unread filter. Projects with the same name on different hosts remain separate; each project option names its host. The sidebar count always covers all online hosts.
- **Show failures** is off by default and remembers your choice on this device. The switch counts unread failures for the selected host and project in either position. Hidden failures are excluded from the sidebar badge and **Mark all read**.
- **Show subagents** is off by default and remembers your choice on this device. Subagents hidden by the switch stay unread and are excluded from the sidebar badge and **Mark all read**.
- A **question** shows the question text and a short preview of its choices. **Answer question** opens Paseo's native form for the full structured or freeform answer.
- A **tool approval** starts with a short summary. Review the diff or exact shell command and working directory directly on the card, then choose **Allow** or **Deny**. **Show raw request** opens the provider payload. Other request shapes show the full payload directly. Unread rows have an accent stripe, and a short confirmation identifies each successful response or read toggle. As before, direct provider actions appear only when the entire detail fits within 4,000 characters. The plugin rechecks the pending request and rejects changed payloads before sending a response. Long tool requests, plans, modes, and other permission kinds open in the native agent view for review.
- **Ready to review** means Paseo marked a finished agent as needing attention. It does not mean a pull request or CI check is ready to merge.
- Marking an item read does not clear workspace attention or answer a request. The plugin does not resume failed runs or queue actions for offline hosts. Its unread count is an inbox indicator, not an OS push notification badge.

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

**Needs attention** generates one AI briefing by default when the foreground view loads or you change the host filter. Pending decisions come first, followed by paused, uncertain or errored watches. PR issues with a healthy watch come last. Tap a priority to open its agent or PR directly. Eligible approvals show the request and response buttons inline. PRs offer the same fix and watch controls as the list. Open **AI picks** or **AI settings** to see the model used or the next eligible model. Checking the model does not generate a briefing. **What’s shared?** shows the destination and the host’s last recorded generation error. Turn off **Prioritize with AI on open** to stop automatic sharing for every host on this device. Earlier opt-outs carry forward. **Find priorities** still requests a single briefing. Background polling and sidebar badges never start generation.

With one host selected, its visible items go to that host for generation. With **All hosts**, up to twelve visible items from connected hosts go to the host shown in the screen header. That host sends workspace or repository names, titles and status categories to a model provider. Provider quota applies. Clients without remote RPC support cannot generate on a different host.

The host uses Paseo’s catalog and metadata-generation preferences to select an eligible model. The current tool-free runners use the host’s Claude CLI (with safe mode, an empty tool set and strict MCP configuration) or Pi CLI (with tools and extensions disabled). The CLI must support all isolation flags. Native Codex and other agent-only runners are skipped. Each generation tries one model. A failure leaves the plain inbox available without trying a second model. Model availability can change between preview and generation. Paseo does not tell the plugin which models are free on your account.

The host keeps the most recent generation failure in `$PASEO_HOME/plugins/action-inbox-last-failure.json` (default `~/.paseo/plugins/`). It contains only the UTC timestamp, model ID if known, and error category. The record is shared across that host’s clients and survives successful calls until replaced or deleted. Client connection failures may never reach the host. Distinct filters can generate concurrently, and matching results are reused for five minutes.

Open **Host status** to check which hosts are offline or need a client update for cross-host PRs. The details appear automatically when the list is empty or you select an affected host.

<img src="docs/screenshots/priority-briefing.png" alt="Three priorities with direct Review work links" width="880">

<img src="docs/screenshots/priority-actions.png" alt="Mobile priorities with approval, PR, and review actions" width="390">
