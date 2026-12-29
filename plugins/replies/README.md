# Suggested replies for Paseo

A 508-dev prototype of suggested next replies. After an agent finishes, Replies offers up to three choices. Selecting one fills the empty composer and focuses it for editing. You send it when ready.

Requires **both the app and daemon on Paseo 0.16.0-beta.2 or later**. Apps with the [composer-section API](https://github.com/getpaseo/paseo/pull/9520) show **Suggested replies** above the input on desktop and mobile. Stock apps show a **Replies** pill that opens the picker. Each app chooses its layout independently.

```sh
paseo plugin install git:508-dev/paseo-plugins:plugins/replies
```

Plugins must already be enabled under Settings → Plugins. Plugins are trusted, unsandboxed code on the daemon host and in the app.

New installations use the runtime ID `smart-replies`. Existing installations use their original ID for updates and keep their saved settings. Each runtime ID has its own settings.

## Screenshots

These previews show the stock-app pill and popover in a browser fixture with sample replies and a simulated composer. See [QA](QA.md) for live browser coverage.

**Desktop, dark theme**

![Compact reply menu above the normal composer in a dark desktop browser fixture](assets/screenshots/replies-desktop-dark.png)

**Compact layout, light theme**

<img src="assets/screenshots/replies-compact-light.png" alt="Reply menu with touch targets above the normal composer in a light compact browser fixture" width="390" />

## Generation settings

Open this plugin's settings under Settings → Plugins:

- **Generate after each turn:** turn future generation on or off. Suggestions already displayed remain until the next turn or plugin reload.
- **Claude model:** defaults to `haiku`. Set a Claude CLI model alias or full model ID, independently of the conversation's provider and model.
- **Claude executable:** defaults to `claude`; alternatively set an executable name or absolute path on the daemon host. Log in to that CLI first. A wrapper must implement the Claude CLI arguments. Arbitrary provider APIs are not supported in this prototype.

Settings apply to future requests and are shared by clients of this host. Existing cached replies are keyed by model, executable, and input; duplicate in-flight requests are shared. At most four different requests run concurrently. Failures offer a retry action in both layouts.

The last assistant message (up to 4,000 characters) and preceding user message (up to 500 characters) go through the configured Claude CLI to its model provider. No tools, MCP servers, project settings, hooks, or saved sessions are enabled for that call. Opening the app does not generate replies for old turns. Claude has 25 seconds to generate replies so the plugin can report a timeout before Paseo’s 30-second RPC deadline.

## Prototype limits

Inline suggestions disappear when you type, even if the draft contains only whitespace. Clearing the draft does not bring those suggestions back. In the pill picker, choices stay visible and are disabled while you have a draft. Both layouts clear old choices when a new turn starts. Tab-to-accept and arrow-key selection in the message input require a host-owned suggestion API.

Generation follows agent status transitions observed by an open client. A disconnected client can miss a completed turn. Multiple clients share identical in-flight generation but do not share suggestion UI state. Disabling generation does not cancel a request already running.

## Development

```sh
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm test -- test/replies.test.ts test/insert-reply.test.ts test/suggestions.test.ts test/generation.test.ts
npm run format
paseo plugin reload smart-replies
```

Paseo supplies runtime dependencies; installing from Git requires no preparation commands.

Follow the [composer suggestions and Tab-to-accept proposal](https://github.com/getpaseo/paseo/discussions/9521) for keyboard support.

## Attribution

Derived from [cleiter/paseo-replies](https://github.com/cleiter/paseo-replies), commit `aab1c77`, under Apache-2.0. Original history and LICENSE are retained. 508-dev changed reply acceptance to editable drafts and added model configuration, visible errors, request deduplication, and regression tests. This fork is an independent prototype.
