import { expect, it, vi } from "vitest";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import contribute, { InboxItem } from "../index.client";

const fixture = vi.hoisted(() => ({ cards: [] as { key: string; kind: string }[], footer: true }));
vi.mock("./messages", () => ({ messages: { message: (id: string) => id } }));
vi.mock("./action-inbox-screen", () => ({ ActionInboxScreen: vi.fn() }));
vi.mock("./use-inbox", () => ({ useInbox: () => fixture }));
vi.mock("../shared/preferences", () => ({ inboxPreferences: {} }));
vi.mock("react-native", () => ({ Text: "Text" }));
vi.mock("@getpaseo/plugin/client", () => ({
  useTranslation: () => ({
    locale: "en",
    t: (id: string, args?: { count: number }) => (args ? args.count + " unread" : id),
  }),
  useSettings: () => ({
    status: "ready",
    values: { readTokens: {}, showFailures: false, showSubagents: false },
  }),
}));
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
])("registers once with method=%s and control=%s", (method, control) => {
  fixture.footer = control;
  const remove = vi.fn();
  const header = vi.fn(() => remove);
  const footer = vi.fn(() => remove);
  const cleanup = contribute({
    addScreen: vi.fn(),
    addCommandCenterItem: vi.fn(),
    addSidebarHeaderItem: header,
    addSidebarFooterIcon: method ? footer : undefined,
  } as unknown as PluginClientContext);
  expect(footer).toHaveBeenCalledTimes(method && control ? 1 : 0);
  expect(header).toHaveBeenCalledTimes(method && control ? 0 : 1);
  cleanup();
  expect(remove).toHaveBeenCalledOnce();
});

it("uses the filtered unread count, caps visible text and opens the existing screen", () => {
  const openScreen = vi.fn();
  const props = {
    openScreen,
    currentScreen: { screenId: "inbox" },
    theme: { colors: { accent: "blue" } },
  } as unknown as PluginSidebarItemProps;
  const render = () => InboxItem({ ...props, Footer: () => null }).props;
  fixture.cards = [{ key: "hidden", kind: "failed" }];
  expect(render().badge).toBeUndefined();
  fixture.cards.push(
    ...Array.from({ length: 101 }, (_, i) => ({ key: String(i), kind: "review" })),
  );
  const icon = render();
  expect(icon.badge).toEqual({ text: "99+", accessibilityLabel: "101 unread" });
  expect(icon.active).toBe(true);
  expect(InboxItem(props).props.trailing.props.children).toBe("99+");
  icon.onPress();
  expect(openScreen).toHaveBeenCalledWith({ screenId: "inbox" });
});
