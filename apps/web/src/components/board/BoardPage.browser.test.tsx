import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  command: vi.fn(),
  refreshed: vi.fn(),
  search: {} as Record<string, unknown>,
}));

const issue = (number: number, stateName: string, title: string, labels: string[] = []) => ({
  projectId: "project-1",
  projectTitle: "Web",
  tracker: "board",
  host: "board",
  scope: "WEB",
  key: `WEB-${number}`,
  displayKey: `WEB-${number}`,
  title,
  url: `t3code://board/WEB/${number}`,
  author: { login: "max", name: null, avatarUrl: null },
  state: {
    category: stateName === "Done" ? "closed" : "open",
    name: stateName,
    ...(stateName === "Done" ? { closeReason: "completed" } : {}),
  },
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  closedAt: null,
  assignees: number === 2 ? [{ login: "max", name: null, avatarUrl: null }] : [],
  labels: labels.map((name) => ({ name, color: name === "bug" ? "e5484d" : null })),
  commentCount: number === 2 ? 3 : 0,
});

const answer = {
  viewers: {},
  trackers: [
    {
      tracker: "board",
      host: "board",
      projectCount: 1,
      capabilities: null,
      configured: true,
      detail: null,
    },
  ],
  entries: [
    issue(1, "Backlog", "Dark mode for the settings page"),
    issue(2, "Todo", "Login fails after the session expires", [
      "bug",
      "priority:urgent",
      "cycle:Sprint 4",
    ]),
    issue(3, "Todo", "Write the onboarding guide", ["priority:low", "blocked-by:WEB-4"]),
    issue(4, "In Progress", "Move billing to the new API", [
      "feature",
      "priority:high",
      "cycle:Sprint 4",
    ]),
    issue(5, "In Review", "Cache project list between visits", ["improvement"]),
    issue(6, "Done", "Fix flaky upload test", ["bug"]),
    issue(7, "In Review", "Ship the audit log", ["ship:blocked"]),
  ],
  errors: [],
  nextCursors: {},
  scopes: [{ projectId: "project-1", tracker: "board", host: "board", scope: "WEB" }],
};

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useSearch: (() => state.search) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [
      {
        environmentId: "env-1",
        label: "Local",
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
    ],
  })) as never,
  useIssuesSupported: () => true,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ environmentId: "env-1", id: "project-1", title: "Web" }]) as never,
  useThreadShells: (() => [
    {
      environmentId: "env-1",
      issues: [{ tracker: "board", host: "board", scope: "WEB", key: "WEB-4" }],
    },
    {
      environmentId: "env-1",
      id: "thread-7",
      runtimeMode: "full-access",
      interactionMode: "default",
      issues: [{ tracker: "board", host: "board", scope: "WEB", key: "WEB-7" }],
    },
  ]) as never,
}));
vi.mock(import("~/state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: (() => state.command) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.command) as never,
}));
vi.mock(import("~/state/issues"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    ...actual,
    issueEnvironment: {
      ...actual.issueEnvironment,
      setState: { ...actual.issueEnvironment.setState, permissionAtom: () => allowed },
    } as never,
    refreshIssueLists: state.refreshed,
    useIssueList: ((targets: ReadonlyArray<{ input: { state: string } }>) => ({
      answers:
        targets[0]?.input.state === "open"
          ? [
              [
                "env-1",
                { ...answer, entries: answer.entries.filter((e) => e.state.category === "open") },
              ],
            ]
          : [
              [
                "env-1",
                { ...answer, entries: answer.entries.filter((e) => e.state.category === "closed") },
              ],
            ],
      isPending: false,
      error: null,
      refresh: () => {},
      reload: () => {},
      retry: () => {},
    })) as never,
  };
});

import { BoardPage } from "./BoardPage";

describe("BoardPage", () => {
  it("files an issue into the column its add button belongs to", async () => {
    state.command.mockReset();
    state.command.mockResolvedValue({ _tag: "Success", value: { key: "WEB-7" } });
    await using screen = await render(<BoardPage />);
    await expect.element(screen.getByText("Login fails after the session expires")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "New issue in In Progress" }));
    await userEvent.type(page.getByLabelText("Title"), "Ship the board{Enter}");

    await vi.waitFor(() => expect(state.refreshed).toHaveBeenCalledWith("env-1"));
    expect(state.command.mock.calls.map(([call]) => call.input)).toEqual([
      {
        projectId: "project-1",
        tracker: "board",
        host: "board",
        scope: "WEB",
        title: "Ship the board",
        body: "",
        labels: [],
        assignees: [],
      },
      {
        projectId: "project-1",
        tracker: "board",
        host: "board",
        scope: "WEB",
        key: "WEB-7",
        state: "In Progress",
      },
    ]);
  });

  it("marks approved work whose shipping stopped, and sends it back to its agent to fix", async () => {
    state.command.mockReset();
    state.command.mockResolvedValue({ _tag: "Success", value: {} });
    await page.viewport(1440, 900);
    await using screen = await render(<BoardPage />);
    await expect.element(screen.getByText("Shipping stopped")).toBeVisible();
    await userEvent.click(screen.getByText("Ship the audit log"));
    await userEvent.click(page.getByRole("button", { name: "Fix and ship" }));
    await vi.waitFor(() => expect(state.command).toHaveBeenCalled());
    const sent = state.command.mock.calls.at(-1)?.[0];
    expect(sent.input.threadId).toBe("thread-7");
    expect(sent.input.message.text).toMatch(/^Approved: ship WEB-7\./);
    expect(sent.input.message.text).toContain("Shipping stopped last time");
  });

  it("shows what an issue waits on, and keeps it from an agent until that is done", async () => {
    state.command.mockReset();
    state.search = {};
    await page.viewport(1440, 900);
    await using screen = await render(<BoardPage />);
    await expect.element(screen.getByText("Blocked by WEB-4")).toBeVisible();
    await userEvent.click(screen.getByText("Write the onboarding guide"));
    await expect
      .element(page.getByText("Blocked by WEB-4. Hand it to an agent once those are done."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Hand to agent" })).toBeDisabled();
  });

  it("moves through cards and columns from the keyboard", async () => {
    state.command.mockReset();
    state.command.mockResolvedValue({ _tag: "Success", value: {} });
    state.navigate.mockReset();
    state.search = {};
    await using screen = await render(<BoardPage />);
    await expect.element(screen.getByText("Dark mode for the settings page")).toBeVisible();
    // The first card, then the next: WEB-2, which 3 moves to In Progress.
    await userEvent.keyboard("jj3");
    await vi.waitFor(() =>
      expect(state.command.mock.calls.map(([call]) => call.input)).toContainEqual(
        expect.objectContaining({ key: "WEB-2", state: "In Progress" }),
      ),
    );
    await userEvent.keyboard("v");
    expect(state.navigate).toHaveBeenLastCalledWith({
      search: expect.objectContaining({ boardView: "list" }),
    });
    await userEvent.keyboard("?");
    await expect.element(page.getByRole("dialog", { name: "Board shortcuts" })).toBeVisible();
  });

  it("lays the board out as rows, a section per column", async () => {
    state.search = { boardView: "list" };
    await using screen = await render(<BoardPage />);
    const todo = screen.getByRole("list", { name: "Todo issues" });
    await expect.element(todo.getByText("Write the onboarding guide")).toBeVisible();
    await expect.element(todo.getByText("Blocked by WEB-4")).toBeVisible();
    await expect
      .element(screen.getByRole("list", { name: "In Progress issues" }).getByText("WEB-4"))
      .toBeVisible();
    state.search = {};
  });
});
