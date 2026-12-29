# 508-dev Paseo plugins

Paseo plugins maintained by [508.dev](https://508.dev). Install each plugin separately on the Paseo host where you want to use it.

| Plugin                                             | What it does                                                      | Paseo registry tag            |
| -------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------- |
| [Project environment](plugins/project-environment) | Search project variables and use current values in agent commands | `508-dev/project-environment` |
| [Agent context](plugins/agent-context)             | Attach a bounded snapshot of another agent's conversation         | `508-dev/agent-context`       |
| [PR watcher](plugins/pr-watcher)                   | Follow GitHub checks/reviews and wake the associated agent        | Unlisted                      |
| [GitHub issue workflow](plugins/issue-workflow)    | Start workspaces from GitHub issues                               | `508-dev/issue-workflow`      |
| [Action inbox](plugins/action-inbox)               | Find agent requests and review-ready work across hosts            | `508-dev/action-inbox`        |
| [Remote browser](plugins/remote-browser)           | Control a host browser or forward a local dev site                | Unlisted                      |
| [Suggested replies](plugins/replies)               | Suggest replies you can edit before sending                       | Unlisted                      |
| [Worktree include](plugins/worktreeinclude)        | Copy or symlink gitignored files into new worktrees               | Unlisted                      |

[Latest turn changes](plugins/latest-turn-changes) is an installable preview for Paseo 0.17.0-beta.1 and later.

[Office preview](plugins/document-preview) is an installable preview for DOCX, XLSX, and PPTX files in Paseo 0.20.2 and later.

## Install

Enable plugins in Paseo Settings on the target host. Use the command for the plugin you want from the Paseo registry.

```sh
paseo plugin install 508-dev/project-environment
paseo plugin install 508-dev/agent-context
paseo plugin install 508-dev/issue-workflow
paseo plugin install 508-dev/action-inbox
```

For the other plugins in this collection, install the 508-dev version directly from Git.

```sh
paseo plugin install git:508-dev/paseo-plugins:plugins/pr-watcher
paseo plugin install git:508-dev/paseo-plugins:plugins/remote-browser
paseo plugin install git:508-dev/paseo-plugins:plugins/replies
paseo plugin install git:508-dev/paseo-plugins:plugins/worktreeinclude
paseo plugin install git:508-dev/paseo-plugins:plugins/latest-turn-changes
paseo plugin install git:508-dev/paseo-plugins:plugins/document-preview
```

See the selected plugin’s README for setup, platform support, and data access. Minimum Paseo versions are listed in [plugins.json](plugins.json). Some require beta SDK features on both the host and app. A collection checkout does not install every plugin.

## External clients

Use [plugin reads](docs/plugin-reads.md) to discover and query typed, read-only views from a script, dashboard or assistant.

## Development

Each plugin retains its own package.json, committed lockfile, SDK version, and checks. Install its dependencies independently:

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm ci --prefix plugins/project-environment --ignore-scripts --legacy-peer-deps
paseo-resources job -- npm run typecheck -- project-environment
paseo-resources job -- npm run lint -- project-environment
npm run validate
npm run format
```

On this shared Linux host, also wrap dependency installs and targeted tests in `paseo-resources job --`. Elsewhere, run the same npm commands directly. Collection CI checks plugins independently with at most two plugin jobs in parallel. SDK versions are not hoisted or upgraded together by this migration.

[plugins.json](plugins.json) records each imported source commit, package name, runtime ID, and compatibility range. The original repositories retain earlier Git history. Per-plugin license files and attribution remain in their directories; this collection introduces no umbrella license. `paseohub` and `paseo-agent-orchestration` remain separate projects.
