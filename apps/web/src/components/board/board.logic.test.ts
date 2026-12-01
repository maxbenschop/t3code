import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import type { EnvironmentId, IssueListResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  boardCardId,
  boardColumnOf,
  boardColumns,
  boardCycles,
  boardEntries,
  boardActivitySignature,
  boardLinkedThreads,
  boardVisibleColumns,
  boardImportCandidates,
  boardLinkKey,
  boardMoveTarget,
  boardScopes,
  boardWithLabelColors,
  boardBlockerCandidates,
  boardKeyboardOrder,
  boardOpenBlockers,
  boardSearchFromUrl,
  boardStepFocus,
} from "./board.logic";
import { boardBlockersOf, boardPriorityOf, withBoardBlockers } from "@t3tools/contracts";

const ENVIRONMENT = "env-1" as EnvironmentId;

const issue = (
  number: number,
  state: string,
  labels: ReadonlyArray<string> = [],
  updatedAt = "2026-11-01T00:00:00.000Z",
) =>
  ({
    environmentId: ENVIRONMENT,
    projectId: "project-1",
    projectTitle: "Web",
    tracker: "board",
    host: "board",
    scope: "WEB",
    key: `WEB-${number}`,
    displayKey: `WEB-${number}`,
    title: `Issue ${number}`,
    url: `t3code://board/WEB/${number}`,
    author: null,
    state: { category: state === "Done" ? "closed" : "open", name: state },
    createdAt: updatedAt,
    updatedAt,
    closedAt: null,
    assignees: [],
    labels: labels.map((name) => ({ name, color: null })),
    commentCount: 0,
  }) as unknown as EnvironmentIssueEntry;

const cardKeys = (
  columns: ReturnType<typeof boardColumns>,
): Record<string, ReadonlyArray<string>> =>
  Object.fromEntries(
    columns
      .filter((column) => column.cards.length > 0)
      .map((column) => [column.state.name, column.cards.map((card) => card.key)]),
  );

describe("board", () => {
  const entries = [
    issue(1, "Todo", ["priority:low", "cycle:Sprint 10"]),
    issue(2, "Todo", ["priority:urgent", "cycle:Sprint 9"]),
    issue(3, "Todo", [], "2026-11-02T00:00:00.000Z"),
    issue(4, "Todo", []),
    issue(5, "Done", ["cycle:Sprint 9"]),
  ];

  it("orders a column by lowest number, by priority, or by what was touched last", () => {
    const order = (sort?: "number" | "priority" | "updated") =>
      cardKeys(boardColumns(entries, { query: "", cycle: null }, new Map(), sort)).Todo;
    expect(order()).toEqual(["WEB-1", "WEB-2", "WEB-3", "WEB-4"]);
    expect(order("priority")).toEqual(["WEB-2", "WEB-1", "WEB-3", "WEB-4"]);
    expect(order("updated")).toEqual(["WEB-3", "WEB-1", "WEB-2", "WEB-4"]);
  });

  it("shows a dropped card in its new column before the listing catches up", () => {
    const moves = new Map([[boardCardId(entries[3]!), "In Progress"]]);
    expect(cardKeys(boardColumns(entries, { query: "", cycle: null }, moves))).toEqual({
      Todo: ["WEB-1", "WEB-2", "WEB-3"],
      "In Progress": ["WEB-4"],
      Done: ["WEB-5"],
    });
  });

  it("narrows by cycle and by text, and lists cycles in numeric order", () => {
    expect(cardKeys(boardColumns(entries, { query: "", cycle: "Sprint 9" }, new Map()))).toEqual({
      Todo: ["WEB-2"],
      Done: ["WEB-5"],
    });
    expect(cardKeys(boardColumns(entries, { query: "web-3", cycle: null }, new Map()))).toEqual({
      Todo: ["WEB-3"],
    });
    expect(boardCycles(entries)).toEqual(["Sprint 9", "Sprint 10"]);
  });

  const outside = (number: number, state: object) =>
    ({
      ...issue(number, "open"),
      tracker: "github",
      host: "github.com",
      scope: "Acme/Web",
      key: String(number),
      displayKey: `#${number}`,
      state,
    }) as EnvironmentIssueEntry;
  const OPEN = { category: "open", name: "Open" } as const;
  const COMPLETED = { category: "closed", name: "Completed", closeReason: "completed" } as const;
  const NOT_PLANNED = {
    category: "closed",
    name: "Not planned",
    closeReason: "not-planned",
  } as const;
  const column = (name: string) => {
    const [found] = boardColumns([], { query: "", cycle: null }, new Map()).filter(
      (candidate) => candidate.state.name === name,
    );
    return found!.state;
  };

  it("lays another tracker's issues beside the board's, minus the ones already imported", () => {
    const answer = {
      entries: [
        issue(1, "Todo", ["imported:acme/web#7"]),
        outside(7, OPEN),
        outside(8, OPEN),
        outside(9, COMPLETED),
      ],
      scopes: [
        { projectId: "project-1", tracker: "board", scope: "WEB" },
        { projectId: "project-1", tracker: "github", scope: "Acme/Web" },
      ],
    } as unknown as IssueListResult;
    const all = boardEntries([[[ENVIRONMENT, answer]]], true);
    expect(all.map((entry) => entry.displayKey)).toEqual(["WEB-1", "#8", "#9"]);
    expect(boardImportCandidates(all).map((entry) => entry.displayKey)).toEqual(["#8"]);
    expect(boardEntries([[[ENVIRONMENT, answer]]], false).map((entry) => entry.key)).toEqual([
      "WEB-1",
    ]);
    expect(boardScopes([[ENVIRONMENT, answer]])).toEqual([
      { environmentId: ENVIRONMENT, projectId: "project-1", tracker: "board", scope: "WEB" },
    ]);
  });

  it("places another tracker's issue by its state name, else by how it stands", () => {
    expect(
      [
        OPEN,
        COMPLETED,
        NOT_PLANNED,
        { category: "open", name: "in review" },
        { category: "closed", name: "Closed" },
      ].map((state) => boardColumnOf(outside(1, state))),
    ).toEqual(["Todo", "Done", "Canceled", "In Review", "Done"]);
  });

  it("asks a tracker only for a state it has", () => {
    const github = [OPEN, COMPLETED, NOT_PLANNED];
    expect(boardMoveTarget(github, OPEN, column("Done"))).toBe("Completed");
    expect(boardMoveTarget(github, OPEN, column("Canceled"))).toBe("Not planned");
    expect(boardMoveTarget(github, COMPLETED, column("Backlog"))).toBe("Open");
    expect(boardMoveTarget(github, OPEN, column("In Progress"))).toBeNull();
    const workflow = [OPEN, { category: "open", name: "In Progress" } as const, COMPLETED];
    expect(boardMoveTarget(workflow, OPEN, column("In Progress"))).toBe("In Progress");
    expect(boardMoveTarget(workflow, OPEN, column("Canceled"))).toBeNull();
  });

  it("counts the threads linked to an issue and leads with the busiest", () => {
    const thread = (
      id: string,
      issues: ReadonlyArray<(typeof entries)[number]>,
      activity: "working" | "needs-input" | "idle",
      updatedAt = "2026-11-01T00:00:00.000Z",
      environmentId = ENVIRONMENT,
    ) => ({ id, environmentId, issues, activity, updatedAt });
    const linked = boardLinkedThreads(
      [
        thread("idle-old", [entries[0]!], "idle"),
        thread("working", [entries[0]!, entries[1]!], "working"),
        thread("elsewhere", [entries[0]!], "working", undefined, "env-2" as EnvironmentId),
        thread("asks", [entries[2]!], "needs-input"),
        thread("idle-new", [entries[2]!], "idle", "2026-11-02T00:00:00.000Z"),
        thread("idle-a", [entries[3]!], "idle"),
        thread("idle-b", [entries[3]!], "idle", "2026-11-03T00:00:00.000Z"),
      ],
      (candidate) => candidate.activity,
    );
    const of = (index: number) => linked.get(boardLinkKey(ENVIRONMENT, entries[index]!));
    expect(of(0)).toMatchObject({ count: 2, activity: "working", lead: { id: "working" } });
    expect(of(1)).toMatchObject({ count: 1, activity: "working" });
    expect(of(2)).toMatchObject({ count: 2, activity: "needs-input", lead: { id: "asks" } });
    expect(of(3)).toMatchObject({ count: 2, activity: "idle", lead: { id: "idle-b" } });
  });

  it("draws an empty Canceled column only while a card is being dragged", () => {
    const columns = boardColumns(entries, { query: "", cycle: null }, new Map());
    const names = (dragging: boolean) =>
      boardVisibleColumns(columns, dragging).map((column) => column.state.name);
    expect(names(true)).toContain("Canceled");
    expect(names(false)).not.toContain("Canceled");
    expect(names(false)).toContain("Backlog");
    const canceled = boardColumns(
      [...entries, issue(9, "Canceled")],
      { query: "", cycle: null },
      new Map(),
    );
    expect(boardVisibleColumns(canceled, false).map((column) => column.state.name)).toContain(
      "Canceled",
    );
  });

  it("changes its activity signature only when a thread starts or stops working", () => {
    const threads = [
      { id: "b", working: true },
      { id: "a", working: true },
      { id: "c", working: false },
    ];
    const signature = (list: typeof threads) =>
      boardActivitySignature(list, (thread) => thread.working);
    expect(signature(threads)).toBe("a b");
    expect(signature(threads.toReversed())).toBe("a b");
    expect(signature(threads.map((thread) => ({ ...thread, working: thread.id !== "b" })))).toBe(
      "a c",
    );
  });

  it("colours a board label like the same label on another tracker, else the same each time", () => {
    const copy = issue(1, "Todo", ["area: access", "ux-research"]);
    const original = {
      ...issue(9, "open"),
      tracker: "github",
      labels: [{ name: "Area: Access", color: "d4c5f9" }],
    } as unknown as EnvironmentIssueEntry;
    const listing = { entries: [original] } as unknown as IssueListResult;
    const [colored] = boardWithLabelColors([copy], [[[ENVIRONMENT, listing]]]);
    const [again] = boardWithLabelColors([copy], [[[ENVIRONMENT, listing]]]);
    expect(colored!.labels[0]!.color).toBe("d4c5f9");
    expect(colored!.labels[1]!.color).toMatch(/^[0-9a-f]{6}$/);
    expect(again!.labels[1]!.color).toBe(colored!.labels[1]!.color);
  });

  it("reads a tracker's own priority spelling", () => {
    const of = (name: string) => boardPriorityOf([{ name }]);
    expect([
      of("priority: p0"),
      of("priority: P1"),
      of("priority:p2"),
      of("priority: low"),
    ]).toEqual(["urgent", "high", "medium", "low"]);
    expect(of("priority: someday")).toBeNull();
  });
});

describe("blockers", () => {
  it("holds an issue up only while a blocker it can see is not done", () => {
    const blocked = issue(1, "Todo", ["blocked-by:web-2", "blocked-by:WEB-3", "blocked-by:WEB-9"]);
    const entries = [blocked, issue(2, "In Progress"), issue(3, "Done")];
    // WEB-9 is not on the board any more, so it holds nothing up.
    expect(boardOpenBlockers(blocked, entries)).toEqual(["WEB-2"]);
    expect(boardOpenBlockers(issue(4, "Todo"), entries)).toEqual([]);
  });

  it("offers the board's other open issues as blockers, lowest number first", () => {
    const entries = [issue(3, "Todo"), issue(1, "Todo"), issue(2, "Done"), issue(4, "Backlog")];
    expect(boardBlockerCandidates(issue(1, "Todo"), entries).map((e) => e.displayKey)).toEqual([
      "WEB-3",
      "WEB-4",
    ]);
  });

  it("replaces an issue's blockers, and clears them with none", () => {
    expect(withBoardBlockers(["bug", "blocked-by:WEB-1"], ["web-2", "WEB-3", "WEB-2"])).toEqual([
      "bug",
      "blocked-by:WEB-2",
      "blocked-by:WEB-3",
    ]);
    expect(withBoardBlockers(["bug", "blocked-by:WEB-1"], [])).toEqual(["bug", "blocked-by:off"]);
    expect(boardBlockersOf([{ name: "blocked-by:off" }, { name: "Blocked-By: web-5" }])).toEqual([
      "WEB-5",
    ]);
  });
});

describe("keyboard", () => {
  it("walks the cards column by column and stays at the ends", () => {
    const columns = boardColumns(
      [issue(2, "Todo"), issue(1, "Backlog"), issue(3, "Todo")],
      { query: "", cycle: null },
      new Map(),
    );
    const order = boardKeyboardOrder(columns);
    expect(order.map((id) => id.split("WEB-")[1])).toEqual(["1", "2", "3"]);
    expect(boardStepFocus(order, null, 1)).toBe(order[0]);
    expect(boardStepFocus(order, null, -1)).toBe(order[2]);
    expect(boardStepFocus(order, order[0]!, -1)).toBe(order[0]);
    expect(boardStepFocus(order, order[1]!, 1)).toBe(order[2]);
    expect(boardStepFocus([], null, 1)).toBeNull();
  });

  it("reads the list layout from the address, and the board as the default", () => {
    expect(boardSearchFromUrl({ boardView: "list" }).boardView).toBe("list");
    expect(boardSearchFromUrl({ boardView: "grid" }).boardView).toBeUndefined();
  });
});
