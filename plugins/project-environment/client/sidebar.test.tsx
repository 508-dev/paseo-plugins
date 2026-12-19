import { expect, it, vi } from "vitest";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import contribute from "../index.client";

const fixture = vi.hoisted(() => ({ footer: true, removeShortcuts: vi.fn() }));
vi.mock("./messages", () => ({ messages: { message: (id: string) => id } }));
vi.mock("./catalogue", () => ({ VariableCatalogueScreen: vi.fn() }));
vi.mock("./environment", () => ({ EnvironmentPanel: vi.fn() }));
vi.mock("./workspace-shortcut", () => ({ addWorkspaceShortcuts: () => fixture.removeShortcuts }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  SidebarRow: "SidebarRow",
  get SidebarFooterIcon() {
    return fixture.footer ? "Footer" : undefined;
  },
}));

it.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false],
])("keeps one variables shortcut with method=%s and control=%s", (method, control) => {
  fixture.footer = control;
  fixture.removeShortcuts.mockClear();
  const remove = vi.fn();
  const header = vi.fn(() => remove);
  const footer = vi.fn(() => remove);
  const cleanup = contribute({
    addScreen: vi.fn(),
    addCommandCenterItem: vi.fn(),
    addWorkspacePanel: vi.fn(),
    addSidebarHeaderItem: header,
    addSidebarFooterIcon: method ? footer : undefined,
  } as unknown as PluginClientContext);
  expect(footer).toHaveBeenCalledTimes(method && control ? 1 : 0);
  expect(header).toHaveBeenCalledTimes(method && control ? 0 : 1);
  expect(method && control ? footer : header).toHaveBeenCalledWith(
    expect.objectContaining({ id: "variables" }),
  );
  cleanup();
  expect(remove).toHaveBeenCalledOnce();
  expect(fixture.removeShortcuts).toHaveBeenCalledOnce();
});
