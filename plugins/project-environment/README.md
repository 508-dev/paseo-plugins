# Project Environment & Secrets

Save environment variables in Paseo and let your agents use them in commands and API requests. Add an API key once, describe what it is for, and ask an agent to use it without editing `.env` files or pasting the key into chat.

The plugin adds a searchable **Environment variables** view, a **Project environment** workspace panel, and agent tools. Agents can discover the names and descriptions of available variables, then run commands with the variables they need. Each command reads the latest saved values, so you can change a key without reopening the agent.

On supported clients, open **Secrets** above an agent’s composer. Choose an environment variable or a named protected operation to insert a reference into the draft. Review the draft before sending. This doesn’t approve a command or put the value into chat.

## 1Password

Open **Settings → Connections → 1Password** on each host and select **Add connection**. On a Mac, enable **Settings → Developer → Integrate with 1Password SDKs** in 1Password. Choose **Desktop app** and enter the account name from the top of the 1Password sidebar, or use **Find accounts on this host** if the 1Password CLI is installed. If discovery finds one account, it’s selected automatically. Choose **Rename** to change the suggested label for this host. Select **Connect** to authorize access. Use the UUID if two accounts have the same name. **Test connection** lists accessible vaults. Disconnecting removes the saved token and leaves links unavailable until you reconnect.

- **Desktop app** uses the [1Password SDK](https://www.1password.dev/sdks). Approve access on the computer running Paseo. Authorization can expire.
- **Service account** requires encrypted Project Environment storage. Use a dedicated token scoped to the required vaults. The account ID is an owner-supplied label for this method. The token determines actual vault access.
- **CLI** uses [1Password CLI 2](https://www.1password.dev/cli/get-started) with an explicit account and no CLI cache. Install and authorize `op` in `/usr/bin` or `/usr/local/bin` on Linux, or `/opt/homebrew/bin` or `/usr/local/bin` on macOS.

Choose **Add variable → 1Password**. Search for a vault, item and field, or enter a literal reference under **Advanced**, such as `op://Engineering/Deployment/password`. Confirm the alias, scope and access policy. New links default to **Ask first**. The workspace panel lets you choose workspace, project when available, or host. Use **Copy** to share a link within one host. Configure other hosts separately. **Linked secrets → Check link** refreshes display names. Browsing fields and checking a link can retrieve an item on the server. Only metadata goes to the picker.

Rotations and renames keep existing grants when the IDs stay the same. Changing the alias leaves the vault item untouched. Use **Edit → Repair link** for a deleted or moved field, or to verify a legacy name-based reference. Review the replacement and confirm. A changed identity resets access to Ask first and invalidates old approvals. Broken links block inherited values of the same name. Deleting a link never deletes a vault item.

**Writes are disabled in this build** pending dedicated test-vault verification. The isolated write flow requires creation permission for migration and update permission for existing fields. Review the target and other consumers before confirming. An agent can propose a rotation with `project_environment_propose_variable`, `vaultUpdate: true` and one generated value. Only the owner can authorize a write. A timeout can leave a remote change in place. Check 1Password before attempting a new review. Old backups can still contain migrated values.

Listing environment variables and requesting approval do not read the vault. Authorized commands and approved IronProxy requests fetch the current field on each use. The plugin persists the link and access settings without the resolved value. Encryption protects local files. Processes running as the daemon user may still have independent access to 1Password.

## Approval notifications

On supported hosts, a new command approval or save proposal triggers a generic Paseo notification. A tap opens the Environment view when the workspace can be identified uniquely. Opening a notification never grants access. The message omits commands, variable names, values, descriptions and paths.

Open **Environment variables → Settings → Approval notifications** on the sending host. The last request result lasts until the plugin reloads. **Send test** checks the same notification channel without creating a request or changing the last result. Acceptance by Paseo does not confirm an OS banner. If no alert appears, check Paseo’s plugin notification preferences, OS notification permissions, Focus settings and other connected devices.

## Review agent proposals

> Generate a 32-byte session secret using randomBytes and propose saving it as SESSION_SECRET. Check the proposal status after I review it.

Review the card in the workspace **Environment** panel or at the bottom of an existing agent chat in the same workspace. Clients without chat footer support show direct proposals inline when the provider exposes the tool result. Select the variables to keep, choose **This workspace** or **Project defaults**, and choose **Ask first** or **Automatic** for each one. The defaults are this workspace and Ask first. **Edit** opens a masked value and editable description. **Save** discards unselected entries. Replacing a value or overriding a project default requires confirmation. Replacing a project default resets its workspace access exceptions. Protected credentials cannot be replaced through proposals.

The broker keeps pending values in memory until the request expires or the plugin reloads. After expiry the panel and supported chats show variable names, request ID and expiry time for up to 24 hours (latest 256 per host, cleared on reload). The old command and proposed values are discarded. Ask the agent for a fresh request to try again. Rejecting a proposal discards it. The agent can wait up to 20 seconds per status call with `waitSeconds` and check the result for ten minutes with the proposal ID. Saving never starts an agent turn.

For secrets, prefer `randomBytes` (16–128 bytes, generated inside the broker as base64url). Use `publicValue` only for non-sensitive settings. Tool arguments, descriptions and commands can appear in conversation history.

Ready values and broker-generated random secrets go straight to **Save environment variable**.

For an external generator, **Generate environment variable** shows the command first. Review it before choosing **Run command & preview**. This executes a shell command with host filesystem and network access and no saved variables injected. It can have side effects even if you reject the result. The broker captures stdout without returning it to the agent, discards stderr, and requires a separate save. A single value loses one trailing newline. For a batch, stdout must be a JSON object mapping exactly the requested names to strings. Failed or timed-out generators discard the proposal.

## Install

Requires Paseo 0.13.0 or later and a macOS or Linux daemon.

Enable plugins under **Settings → Plugins** on the host where your agents run, then install `508-dev/project-environment` from the Paseo registry.

```sh
paseo plugin install 508-dev/project-environment
```

You can also paste `508-dev/project-environment` into **Settings → Plugins → Plugin source** in Paseo. The plugin and its variables live on the selected host.

The registry currently pins a release from before IronProxy support. For a new installation with IronProxy, use the collection’s main branch.

```sh
paseo plugin install git:508-dev/paseo-plugins:plugins/project-environment --ref main
```

## Add your first variable

1. Open a workspace in Paseo.
2. On mobile, tap **⋯ → Environment variables** in the workspace header. On desktop, select the key icon in the workspace header, or open the Command Center with **⌘K** on macOS or **Ctrl+K** on Windows/Linux and choose **Project environment**.
3. Choose **Project defaults** to share the variable across the project's workspaces, or **Workspace variables** to keep it in the current workspace. Under **Add variable**, enter its name, description, and value. For example:
   - **Name:** `STRIPE_API_KEY`
   - **Description:** `Stripe test-mode key for reading customers`
   - **Value:** Paste your key into the value field. Choose **Show value** to check your input and **Hide value** to mask it again.
4. Select **Add variable**. The panel confirms the addition and lists the name and description. Use the eye or clipboard next to the name to reveal or copy the saved value.

Git worktrees of the same repository inherit the same project defaults. To override a default, add a variable with the same name under **Workspace variables**. A workspace can also define its own names. Removing a workspace override restores the project default on the next command. Existing saved variables are project defaults.

On hosts with [projectless plugin support](https://github.com/getpaseo/paseo/pull/14087), a **No project** workspace saves variables only for itself. If you [assign it to a project](https://github.com/michaelmwu/paseo/pull/148), its existing variables stay local and override matching defaults. Agents in that workspace can use the assigned project's defaults on their next tool call, subject to each variable's access settings. Review automatic access before assigning a workspace.

<img src="docs/qa/project-defaults-desktop.png" alt="Project defaults in the desktop Variables panel" width="850">

<img src="docs/qa/workspace-override-compact.png" alt="A saved workspace override in the compact Variables panel" width="390">

## Host defaults

Open **Environment variables → Host defaults → Add variable** to share a name across this host, including future and No project workspaces. Each host stores its own values. A workspace value takes priority over a project default, which takes priority over a host default.

New host defaults require approval. In a pending command, **Always allow…** remembers access only for this workspace. Rotation keeps that decision. Removing and recreating the host variable resets it. Use **Agent access → Restore Ask first** to revoke an exception. In **Workspace variables**, choose **Disable here** to hide an inherited host name from agents and clear its workspace exception. **Override** starts a local entry with an empty value. A local or project entry still works when inheritance is disabled.

In the catalogue, use **… → Delete variable** and confirm the scope to remove a host, project or workspace entry. Removing an override can expose an inherited value again. Use **… → Agent access** on a host variable to mark it non-sensitive. Automatic access applies to every inheriting workspace without approval, including after rotation. Use this only for public configuration. Protected host credentials allow their approved requests in every inheriting workspace. Disable inheritance in any workspace that should not use them.

Choose **Move to host defaults** on a project or workspace variable to preview known projects and overrides. The move removes the source, preserves the description and protected request policy, and resets ordinary access to Ask first. A project default may then take precedence in the original workspace. If the name exists, **Replace host default** replaces the host entry and its policy with the incoming one. Changes since preview require a new review. No values move automatically when updating the plugin.

## Agent access

Open **Edit → Agent access** on a saved variable to choose **Ask first** or **Automatic** and save. Protected credentials retain their route policy. In the workspace Environment panel, choose **Agent access** beside Saved variables to change one or several settings in the selected scope. Project defaults apply across worktrees. A workspace override has its own access setting. New names containing TOKEN, SECRET, PASSWORD, PRIVATE_KEY, API_KEY or DATABASE_URL start with **Ask first**, including new entries in a bulk paste. Existing entries retain their policy when edited. Previously saved ordinary variables remain automatic.

- **Automatic** lets commands receive the value immediately.
- **Ask first** pauses the original tool call. Review the directory, command, request ID and variable names in the workspace Environment panel or the chat footer (on supported clients). All interactive chats in that workspace can show the same request. **Allow once** and **Allow for 10 minutes** run the command immediately and return its result to the waiting agent. A timed result includes an approval ID for identical follow-up commands. Active grants collapse to a summary with the variable names and expiry time. Tap the summary to review the directory and command, or choose **Revoke** directly to stop future reuse. **Deny** and expiry return an error without running anything. If the provider times out or disconnects while waiting, the pending request is canceled. Start a new request to try again.
- **Protected** uses the IronProxy routes below. Commands cannot receive the value through the plugin.

Choose **Always allow…** on a pending command to select individual Ask first variables. Confirm with **Always allow selected**. The original command runs immediately with all requested variables. Future commands in this workspace can read the selected values without approval, including after rotation. Inherited values continue to follow the project. A workspace override takes precedence. Protected credentials are excluded.

In **Agent access**, choose **Restore Ask first** for an inherited exception, or check a local variable and save. Revoking a timed grant leaves persistent permissions unchanged. Persistent permissions survive plugin reloads.

Open **Environment variables → Settings → Request expiration → Time to review**. The same settings are available from **Host defaults → Settings** and from Project environment in plugin settings. The host saves your choice immediately. New command approvals and variable save requests expire after 1, 5, 10 (default), 15, 20, 30 or 60 minutes. Existing requests keep their original deadline. A disconnected agent or a provider timeout can cancel a command earlier.

On hosts with plugin notification support, new command approvals and save proposals send generic alerts. Enable notifications for the plugin in Paseo settings. Alerts omit names, values, commands and paths. Delivery depends on client preferences, focus and platform support. Review requests in Environment or the chat footer.

Temporary grants still expire ten minutes after approval. Reloading the plugin clears pending requests and temporary grants. Each grant covers the same workspace, directory, command text, timeout, ordered variable names and saved data. The ID is a bearer capability. Agents in a workspace share the broker endpoint. Approval does not authenticate a particular agent or freeze the contents of scripts. Approved commands can read and transmit values, and processes with filesystem access as the daemon account can read plugin storage. For sensitive operations, prefer a constrained protected route.

## Protect a credential with IronProxy

In the all-workspaces Variables catalogue, open the credential’s actions menu and choose **Protect**. The workspace Environment panel also offers **Protect**. Pick a preset or select an HTTP method and enter one exact public HTTPS endpoint. GET, POST, PUT, PATCH and DELETE are available for the first request. Agents must explicitly select the default operation by ID when it writes. The endpoint must accept an Authorization bearer token and must keep credentials out of its responses. Agent discovery includes the name, description, approved route and a hint to call `project_environment_request` with the name. Other requests and ordinary variables keep their existing behavior.

The GitHub preset lets an agent read the signed-in user with a single GET request. Select **Save endpoint** to apply it.

<img src="docs/qa/ironproxy-protect.png" width="700" alt="Protect GITHUB_TOKEN with the GitHub preset for GET https://api.github.com/user and save the endpoint">

In **Protected settings → Add custom request**, give an operation a name, choose GET, POST, PUT, PATCH or DELETE, and enter its exact HTTPS URL. Choose **Allow request** to save and activate the operation immediately. Agents can look up provider documentation and submit suggestions with `project_environment_propose_request`. Suggestions appear live in the credential’s workspace or project settings, including the all-workspaces catalogue. Review the method and exact URL, then choose **Allow**. You can close the popup after confirmation. Drafts expire on plugin restart. The request tool accepts the operation ID and an optional JSON body string for write methods. Approving a write grants repeated use with agent-chosen JSON bodies.

In this example, listing organizations is already allowed. Listing repositories is still a suggestion that needs approval.

<img src="docs/qa/ironproxy-requests.png" width="700" alt="Protected settings showing the pending list-repositories suggestion with an Allow button and the approved list-organizations request">

The plugin rejects raw reveal, clipboard reads and shell injection for a proxy credential. An owner can explicitly restore shell access in **Protected settings**. This controls plugin access. Values are still stored in owner-only files, and processes with unrestricted access to the host account can read them.

The host-wide Variables screen shows whether the IronProxy binary is verified. Download the archive for the Paseo daemon from the [IronProxy v0.61.0 release](https://github.com/paradigmxyz/iron-proxy/releases/tag/v0.61.0).

| Host                | Archive                                 | SHA-256                                                            |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| macOS Apple Silicon | `iron-proxy_0.61.0_darwin_arm64.tar.gz` | `ea31caae6200b2dd10aa496b095e6ffe9255ba461cc0663b1cb799c6c3bddcd5` |
| macOS Intel         | `iron-proxy_0.61.0_darwin_amd64.tar.gz` | `861d1b4a629ae40a8b83c82755cabb098867c2bde671f782598400e016f77f24` |
| Linux AMD64         | `iron-proxy_0.61.0_linux_amd64.tar.gz`  | `30820ba357b19a41ca6eda77caf7c7105cbd0444343d804711c57b8ae7a3c6a9` |

Verify the archive checksum (on macOS, run `shasum -a 256 <archive>`), extract `iron-proxy`, and install it executable at `~/.local/lib/paseo-project-environment/iron-proxy-v0.61.0` for the daemon account. The plugin checks the pinned binary digest before use, starts a temporary loopback proxy for each request and stops it afterward. It does not follow redirects or accept agent-specified hosts, headers or paths.

## Paste variables in bulk

Choose **Project defaults** or **Workspace variables**, then select **Paste variables** under **Add variable**. Paste one assignment per line. Review the new and existing names before saving.

```dotenv
ERPNEXT_API_SECRET=example
ERPNEXT_BASE_URL=https://example.com
```

Blank lines and lines beginning with `#` are skipped. Everything after the first `=` is saved literally, including quotes, spaces, and additional equals signs. Pasted text is visible in the editor. Matching names in the selected scope are overwritten and keep their descriptions. Check **Protect existing values** to block the batch until you remove any matching names from the paste. Invalid lines and duplicate names within the paste block the whole batch.

## Find variables across projects

Open **Environment variables** from the sidebar, or choose **Search environment variables** in the Command Center. Combine words from the current host label, project, workspace, variable name and description. For example, `508 staging token` finds token matches in a Staging workspace under a 508 project. Use Paseo’s host selector to switch catalogues. The host name above the search field identifies the source of the displayed variables. Values are excluded from the search response and are never used for matching.

Results show project defaults and variables saved in individual active workspaces. Choose **Open variables** beside a workspace to manage both scopes. Project defaults remain listed when there is no active workspace. Older entries whose project cannot be identified appear under **Unidentified project**. Use **Refresh** to reload the list after changes elsewhere.

![Search results showing a project default and a workspace override](docs/qa/scoped-search-desktop.png)

## Reveal or copy a value

Tap the overlapping rectangles beside a variable to copy its name, including for protected credentials. This never reads the value. Use the eye to reveal a value or the clipboard on the right to copy it. These actions fetch only the selected value when clicked. Values do not enter the searchable catalogue or query cache. Revealed values hide after 30 seconds, when the app becomes inactive, or when the view closes. Copy shows a confirmation after the clipboard write succeeds.

In a workspace’s Environment panel, the host name under the title opens **Other hosts** when other hosts are configured and navigation is available. It lists workspaces whose reported Git remote matches the current repository. Open a workspace to check its variables. Offline hosts and workspaces without Git remote information cannot provide matches.

To transfer ordinary variables, select the source scope and open **Other hosts**. Select names and choose **Copy selected as NAME=value**. This writes plaintext to the device clipboard, which may retain a history. Open the destination workspace, choose the scope, then use **Add variable → Paste variables** and review conflicts. Only single-line names and values transfer. Descriptions and IronProxy policies stay on the source host. Protected credentials cannot be exported.

In **Copy to…**, select another host to find a destination workspace. For workspace variables, matching Git repositories appear first. Review the destination before choosing **Copy NAME=value and open workspace**. This places one ordinary single-line assignment on the plaintext clipboard. It does not save anything remotely. In the destination's Project environment panel choose the scope and **Add variable → Paste variables**. Check for conflicts and review agent access before use. Descriptions and access settings are not included. Protected credentials stay on their host.

For a same-host copy, choose **Copy to…**, select **Projects** or **Workspaces**, and search for a destination on the same host. Select a destination and confirm **Copy variable**. Paseo copies the name, description, and value on the host. If the destination already has that name, choose **Overwrite variable** to replace its value and description.

## Ask an agent to use it

For the first try, create a new agent in that workspace after installing the plugin. New agents receive the tools and usage instructions automatically. Agents created before installation need one-time MCP configuration before they can discover these tools.

Try a check that does not make an API request:

> List the project environment variables. Use the environment command tool to check that STRIPE_API_KEY is set, without printing its value.

Then ask for an API operation:

> Use STRIPE_API_KEY from the project environment to fetch five Stripe customers. Run the request through the environment command tool, read the key from the environment, and show me the customer summaries. Do not print the key or write it into a file.

The agent submits code that references the variable by name, such as `os.environ["STRIPE_API_KEY"]` in Python or `$STRIPE_API_KEY` in a shell command. The plugin injects the actual value when that command runs. The API receives the credential; the agent receives the command's output with exact saved values redacted.

### Agent tools

| Tool                                   | What it does                                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `project_environment_list`             | Lists available variable names and descriptions without returning values.                       |
| `project_environment_run`              | Runs a shell command in the workspace with the requested variables injected.                    |
| `project_environment_request`          | Sends an approved IronProxy request.                                                            |
| `project_environment_propose_request`  | Suggests an IronProxy route for review.                                                         |
| `project_environment_propose_variable` | Proposes up to 16 generated values or public settings for review.                               |
| `project_environment_proposal_status`  | Checks a proposal ID for saved names and scope, rejection, or a pending or unavailable request. |

Use the environment command tool for commands that need saved variables. The agent's ordinary shell tool, existing terminals, and running development servers do not automatically receive them.

## Change or remove a variable

Open **Project environment**, find the saved variable, and choose **Replace**. The new-value and description fields open inside that variable's card. Choose **Show value** beside the new-value field to check what you typed. Choose **Save replacement** to apply the change or **Cancel** to discard it. A confirmation appears in the same card after saving. The separate **Add variable** form stays untouched.

To delete a variable, choose **Remove**, then **Confirm remove** in its card. **Cancel** keeps it. A confirmation remains above the saved-variable list after deletion.

The next environment command uses the updated set of variables. You do not need to reopen the agent or reconnect its tools. Commands already running keep the values they started with. Ask the agent to list variables again if you have added or removed names.

## Storage and access

Open **Environment variables → Settings → Storage & security** on each host. Existing installs keep owner-only plaintext storage until you choose **Enable encryption**. Check the selected key provider and scope count, then save the recovery key outside Paseo. Re-enter it within ten minutes and choose **Encrypt now**. Older copies, snapshots and clipboard history may still hold plaintext. See [key setup and recovery](docs/storage.md).

Save values through the panel. Encryption protects saved files, including broker bindings. A process running as the daemon account may be able to use the unlocked key or the broker. Commands run with that host user's filesystem and network access and can perform whatever API operations a key permits. Redaction reduces accidental disclosure but cannot prevent a command from writing or transmitting a credential.

See [OVERVIEW.md](OVERVIEW.md) for the storage path, execution limits, output handling, and access boundaries.

## Development

```sh
git clone https://github.com/508-dev/paseo-plugins.git
cd paseo-plugins/plugins/project-environment
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm test
paseo plugin install "$PWD"
```

The behavior tests include an API request with an injected key, replacing that key through the same MCP connection, and continuing to use the connection after a broker restart. Dependencies use a committed lockfile. The local npm configuration enables legacy peer resolution because npm 10 crashes when resolving the SDK's optional peer graph.

See [browser QA captures](docs/qa/README.md) for the scope, search, and inline editing checks.
