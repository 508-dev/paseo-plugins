import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  environmentManager,
} from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { ApprovalQueue } from "../client/access";
import { ActionButton } from "../client/action-button";

const { read, decide } = vi.hoisted(() => ({ read: vi.fn(), decide: vi.fn() }));
vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  Platform: { OS: "web" },
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (rpc: unknown) => (rpc === read ? read : decide),
}));
vi.mock("../shared/environment", () => ({ commandApprovals: read, decideApproval: decide }));
vi.mock("../client/action-button", () => ({ ActionButton: () => null }));

const theme = { colors: {} } as PluginTheme;
const warning = "Could not check command approvals";
const request = {
  id: "abcd1234",
  command: "npm run build",
  cwd: "/work/demo",
  names: ["BUILD_TOKEN"],
  eligible: [],
  state: "pending",
  expiresAt: 1900000000000,
};
let client: QueryClient;
let root: ReactTestRenderer | undefined;
function ui(hostId = "host", workspaceId = "workspace", timeline = false) {
  return (
    <QueryClientProvider client={client}>
      <ApprovalQueue
        theme={theme}
        hostId={hostId}
        workspaceId={workspaceId}
        footer={!timeline}
        approvalId={timeline ? request.id : undefined}
      />
    </QueryClientProvider>
  );
}
async function mount(timeline = false) {
  await act(async () => {
    root = create(ui("host", "workspace", timeline));
  });
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const text = () => JSON.stringify(root?.toJSON());
beforeEach(() => {
  vi.useFakeTimers();
  environmentManager.setIsServer(() => false);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient();
  read.mockReset().mockRejectedValue(new Error("offline"));
  decide.mockReset();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  client.clear();
  notifyManager.setScheduler((cb) => setTimeout(cb, 0));
  environmentManager.setIsServer(() => true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each([true, false])(
  "one failed read recovers before the next poll (timeline=%s)",
  async (timeline) => {
    read.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ entries: [request] });
    await mount(timeline);
    expect(text()).not.toContain(warning);
    await advance(249);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(text()).toContain(request.command);
    await advance(1000);
    expect(text()).not.toContain(warning);
    expect(decide).not.toHaveBeenCalled();
  },
);

test("a sustained error remains visible across polls and clears on recovery", async () => {
  await mount(true);
  await advance(999);
  expect(text()).not.toContain(warning);
  expect(text()).not.toContain("No longer active");
  await advance(1);
  expect(text()).toContain(warning);
  await advance(1250);
  expect(read).toHaveBeenCalledTimes(3);
  expect(text()).toContain(warning);
  read.mockResolvedValue({ entries: [request] });
  await advance(250);
  expect(text()).toContain(request.command);
  expect(text()).not.toContain(warning);
});

test("changing host or workspace and unmounting cancel the old warning", async () => {
  await mount();
  await advance(800);
  await act(async () => root?.update(ui("other")));
  await advance(800);
  expect(text()).not.toContain(warning);
  await act(async () => root?.update(ui("other", "another")));
  await advance(999);
  expect(text()).not.toContain(warning);
  await act(async () => root?.unmount());
  root = undefined;
  await mount();
  await advance(1);
  expect(text()).not.toContain(warning);
});

test.each([
  ["Allow once", "once"],
  ["Deny", "deny"],
])(
  "shows requests and failed %s immediately without repeating the decision",
  async (label, decision) => {
    read.mockResolvedValue({ entries: [request] });
    decide.mockRejectedValue(new Error("denied"));
    await mount();
    expect(text()).toContain(request.command);
    await act(async () =>
      root?.root
        .findAllByType(ActionButton)
        .find((button) => button.props.label === label)
        ?.props.onPress(),
    );
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ decision, id: request.id }));
    expect(text()).toContain("Could not confirm this decision");
    await advance(3000);
    expect(decide).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ["Allow once", "once"],
  ["Deny", "deny"],
])("a successful %s refreshes the footer immediately", async (label, decision) => {
  read.mockResolvedValueOnce({ entries: [request] }).mockResolvedValue({ entries: [] });
  decide.mockResolvedValue({});
  await mount();
  await act(async () =>
    root?.root
      .findAllByType(ActionButton)
      .find((button) => button.props.label === label)
      ?.props.onPress(),
  );
  expect(decide).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ decision, id: request.id, workspaceId: "workspace" }),
  );
  expect(text()).not.toContain(request.command);
  expect(read).toHaveBeenCalledTimes(2);
});

test("a failed refresh cannot offer stale approval actions during grace", async () => {
  read.mockResolvedValueOnce({ entries: [request] });
  await mount();
  expect(text()).toContain(request.command);
  await advance(2000);
  expect(root?.root.findAllByType(ActionButton)).toHaveLength(0);
  expect(text()).not.toContain(warning);
  read.mockResolvedValue({ entries: [] });
  await advance(250);
  expect(text()).not.toContain(request.command);
  expect(decide).not.toHaveBeenCalled();
});
