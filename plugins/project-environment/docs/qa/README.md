# Variable management browser checks

## 1Password

Synthetic React Native Web fixtures with a simulated CLI response cover [linking an existing field](vault-link.png) and [confirming a new item](vault-move.png). The test checks that reviewing a move never creates an item. No real vault is involved.

The scope, search, and inline editing captures use synthetic variables on an isolated Paseo 0.15.3 daemon. The browser preview renders the plugin's React Native components through React Native Web and forwards requests to real plugin RPCs. Native iOS and Android rendering and the full desktop shell are outside this browser check.

## Project defaults and workspace overrides

Browser checks covered adding and revealing a workspace override, confirming that a sibling worktree still sees the project default, finding both entries by name, and removing the override while keeping the default. A search for the synthetic value returned no results. The compact light layout fit the viewport without horizontal overflow.

- [Project defaults, desktop dark](project-defaults-desktop.png)
- [Workspace override saved, compact light](workspace-override-compact.png)
- [Project and workspace results, desktop dark](scoped-search-desktop.png)

## Inline editing and search

Earlier browser checks covered replacing a value inside its card, saving and canceling deletion, revealing and copying the updated value, and filtering across projects.

- [Inline replacement, desktop dark](replacement-desktop.png)
- [Compact removal confirmation, desktop dark](remove-desktop.png)
- [Inline replacement, compact light](replacement-mobile.png)
- [Cross-project search, desktop dark](search-desktop.png)

## IronProxy protection

The [endpoint setup](ironproxy-protect.png) and [request review](ironproxy-requests.png) captures render the plugin’s protection components through React Native Web in an isolated browser preview. The preview supplies stand-ins for Paseo’s dialog and form primitives and uses synthetic request data.

## Connected hosts

The React Native Web preview uses synthetic data and mocked Paseo controls, navigation, clipboard and host APIs. It checks multi-field search, a single host indicator, copying ordinary and protected names without reading values, changing a copy destination without reading the value, and confirming a single clipboard handoff. It does not perform a remote write.

- [Current host search](host-search.png)
- [Compact name copy](host-compact.png)
- [Compact copy confirmation](host-copy.png)

## Security and review settings

The React Native Web fixture uses synthetic data with mocked host controls. Open [Settings](settings-entry.png) from the catalogue or Host defaults, [select 20 minutes](storage-settings.png), then [review encryption](storage-review.png). The fixture checks [recovery key copying](recovery-copy.png) with a mocked clipboard, including a denied write. The key is masked in the capture. It verifies recovery confirmation and the [encrypted state](storage-ready.png) without capturing recovery material. In [Edit](project-edit.png) change Agent access and save without modifying the value. The browser check compares the edit button position before and after opening the modal on all three scopes.

## Host defaults

The synthetic React Native Web preview exercises adding a host default, disabling inheritance, starting an override, and previewing and confirming a promotion. The preview uses mocked Paseo controls and RPCs. Server tests exercise the actual store and MCP broker.

- [Catalogue entry](host-catalogue.png)
- [Dedicated host view](host-defaults.png)
- [Host actions](host-menu.png)
- [Agent access in Edit](host-edit.png)
- [Overwrite preview](host-overwrite.png)
- [Inherited workspace controls](host-inherited.png)
- [Move preview with conflicting scopes](host-promotion.png)
