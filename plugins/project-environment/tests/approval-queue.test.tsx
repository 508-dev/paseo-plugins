import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  environmentManager,
} from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PluginTheme } from "@getpaseo/plugin";
import { useQueueWarning } from "../client/queue-read";
import { ApprovalQueue } from "../client/access";
import { ProposalQueue } from "../client/proposals";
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
  defineTranslations: () => ({}),
  useTranslation: () => ({ t: (key: string) => key }),
  useRpc: (rpc: unknown) => (rpc === read ? read : decide),
}));
vi.mock("../shared/vault", () => ({ vaultChange: decide }));
vi.mock("../shared/proposals", () => ({ pendingVariables: read }));
vi.mock("../shared/environment", () => ({ commandApprovals: read, decideApproval: decide }));
vi.mock("../client/action-button", () => ({ ActionButton: () => null }));

const theme = { colors: {} } as PluginTheme;
const warning = "Project Environment can’t check if anything needs your permission";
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
  expect(text()).toContain(request.command);
  expect(root?.root.findAllByType(ActionButton)).toHaveLength(0);
  expect(text()).not.toContain(warning);
  read.mockResolvedValue({ entries: [] });
  await advance(250);
  expect(text()).not.toContain(request.command);
  expect(decide).not.toHaveBeenCalled();
});

function proposals(hostId = "host", timeline = false, footer = !timeline) {
  return (
    <QueryClientProvider client={client}>
      <ProposalQueue
        theme={theme}
        hostId={hostId}
        workspaceId="workspace"
        proposalId={timeline ? request.id : undefined}
        footer={footer}
      />
    </QueryClientProvider>
  );
}
const proposalWarning = "Project Environment can’t show suggested changes to your settings";
test.each([true, false])(
  "a brief proposal failure recovers silently (timeline=%s)",
  async (timeline) => {
    read.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ entries: [] });
    await act(async () => {
      root = create(proposals("host", timeline));
    });
    await advance(249);
    expect(text()).not.toContain("closed or expired");
    await advance(1);
    expect(read).toHaveBeenCalledTimes(2);
    await advance(1000);
    expect(text()).not.toContain(proposalWarning);
    expect(decide).not.toHaveBeenCalled();
  },
);
test("proposal warnings reset on host switch, persist through polls and clear on success", async () => {
  await act(async () => {
    root = create(proposals("host", false, false));
  });
  await advance(800);
  await act(async () => root?.update(proposals("other", false, false)));
  await advance(999);
  expect(text()).not.toContain(proposalWarning);
  await advance(1);
  expect(text()).toContain(proposalWarning);
  await advance(3250);
  expect(text()).toContain(proposalWarning);
  read.mockResolvedValue({ entries: [] });
  await advance(250);
  expect(text()).not.toContain(proposalWarning);
});
test("late timeline shares the footer failure clock", async () => {
  await mount();
  await advance(1100);
  await act(async () =>
    root?.update(
      <>
        {ui()}
        {ui("host", "workspace", true)}
      </>,
    ),
  );
  expect(text().split(warning)).toHaveLength(2);
});
test("decision error survives a failed refresh and its retry", async () => {
  read.mockResolvedValueOnce({ entries: [request] });
  decide.mockRejectedValue(new Error("offline"));
  await mount();
  await act(async () =>
    root?.root
      .findAllByType(ActionButton)
      .find((b) => b.props.label === "Deny")
      ?.props.onPress(),
  );
  expect(text()).toContain("Could not confirm this decision");
  expect(root?.root.findAllByType(ActionButton)).toHaveLength(0);
  read.mockResolvedValue({ entries: [request] });
  await advance(250);
  expect(text()).toContain("Could not confirm this decision");
  expect(decide).toHaveBeenCalledTimes(1);
});

test("an unrelated cached proposal cannot hide the timeline warning", async () => {
  read.mockResolvedValueOnce({ entries: [{ id: "another" }] });
  await act(async () => {
    root = create(proposals("host", true));
  });
  expect(text()).toContain("closed or expired");
  await act(async () => {
    void client.refetchQueries();
  });
  await advance(1000);
  expect(text()).toContain(proposalWarning);
});

test("expired history stays visible alongside a sustained read warning", async () => {
  read.mockResolvedValueOnce({
    entries: [],
    expired: [{ id: request.id, names: ["EXAMPLE"], expiresAt: 1 }],
  });
  await act(async () => {
    root = create(proposals("host", false, false));
  });
  await advance(4000);
  expect(text()).not.toContain(proposalWarning);
  await advance(1000);
  expect(text()).toContain(proposalWarning);
  expect(text()).toContain("EXAMPLE");
});

function Indicator({ host = "host" }: { host?: string }) {
  return useQueueWarning(host, "workspace") ? "warning icon" : null;
}
test("both footer queues stay silent, share one delayed indicator and recover without extra reads", async () => {
  await act(async () => {
    root = create(
      <>
        {ui()}
        {proposals()}
        <QueryClientProvider client={client}>
          <Indicator />
          <Indicator host="other" />
        </QueryClientProvider>
      </>,
    );
  });
  expect(read).toHaveBeenCalledTimes(2);
  await advance(9999);
  expect(text()).toBe("null");
  await advance(1);
  expect(text()).toBe('"warning icon"');
  read.mockResolvedValue({ entries: [] });
  await advance(5000);
  expect(text()).toBe("null");
});
test("stale requests keep the command visible without allowing a decision", async () => {
  read.mockResolvedValueOnce({ entries: [request] });
  await mount();
  await advance(3100);
  expect(text()).toContain(request.command);
  expect(text()).toContain("Retrying automatically");
  expect(root?.root.findAllByType(ActionButton)).toHaveLength(0);
});
test("expired proposals stay out of the composer", async () => {
  read.mockResolvedValue({
    entries: [],
    expired: [{ id: request.id, names: ["EXAMPLE"], expiresAt: 1 }],
  });
  await act(async () => {
    root = create(proposals());
  });
  expect(text()).toBe("null");
});
