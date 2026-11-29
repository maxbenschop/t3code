import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { useRightPanelStore } from "~/rightPanelStore";

import { act, render } from "../../../test/render";
import { BOARD_PANEL_ROW_CLASS, BoardIssuePanel, openBoardIssue } from "./BoardIssuePanel";

const WIDTH_KEY = "t3code:board-panel-width";

const entry = {
  environmentId: "env-1",
  projectId: "project-1",
  projectTitle: "Web",
  tracker: "board",
  host: "board",
  scope: "WEB",
  key: "WEB-1",
  displayKey: "WEB-1",
  title: "Dark mode for the settings page",
  url: "t3code://board/WEB/1",
  author: null,
  state: { category: "open", name: "Todo" },
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
} as unknown as EnvironmentIssueEntry;

describe("BoardIssuePanel", () => {
  it("widens past its minimum when its edge is dragged", async () => {
    // The panel also caps itself at a share of the window, which a phone-sized one would hit.
    await page.viewport(1600, 900);
    localStorage.setItem(WIDTH_KEY, "400");
    useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
    openBoardIssue(entry);
    await using screen = await render(
      <div className={BOARD_PANEL_ROW_CLASS} style={{ display: "flex", width: 1600, height: 700 }}>
        <div style={{ flex: 1, minWidth: 0 }} />
        <BoardIssuePanel entries={[entry]} renderActions={() => null} />
      </div>,
    );
    const handle = screen.container.querySelector<HTMLElement>('[role="separator"]');
    expect(handle).not.toBeNull();
    // Synthetic drag events have no active browser pointer to capture.
    using _capture = vi.spyOn(handle!, "setPointerCapture").mockImplementation(() => {});
    const pointer = { bubbles: true, pointerId: 1, button: 0 };
    await act(() => {
      handle!.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: 1200 }));
      handle!.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: 900 }));
      handle!.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: 900 }));
    });
    expect(localStorage.getItem(WIDTH_KEY)).toBe("700");
    localStorage.removeItem(WIDTH_KEY);
  });
});
