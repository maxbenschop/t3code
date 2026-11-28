import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import type { EnvironmentId, IssueListResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  boardCardId,
  boardColumns,
  boardCycles,
  boardEntries,
  boardLinkedThreadCounts,
  boardLinkKey,
  boardScopes,
} from "./board.logic";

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

  it("orders a column by priority, then by what was touched last", () => {
    expect(cardKeys(boardColumns(entries, { query: "", cycle: null }, new Map()))).toEqual({
      Todo: ["WEB-2", "WEB-1", "WEB-3", "WEB-4"],
      Done: ["WEB-5"],
    });
  });

  it("shows a dropped card in its new column before the listing catches up", () => {
    const moves = new Map([[boardCardId(entries[3]!), "In Progress"]]);
    expect(cardKeys(boardColumns(entries, { query: "", cycle: null }, moves))).toEqual({
      Todo: ["WEB-2", "WEB-1", "WEB-3"],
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

  it("reads only the board's rows and scopes out of a mixed listing", () => {
    const answer = {
      entries: [entries[0], { ...entries[1], tracker: "github", host: "github.com" }],
      scopes: [
        { projectId: "project-1", tracker: "board", scope: "WEB" },
        { projectId: "project-1", tracker: "github", scope: "owner/repo" },
      ],
    } as unknown as IssueListResult;
    expect(boardEntries([[[ENVIRONMENT, answer]]]).map((entry) => entry.key)).toEqual(["WEB-1"]);
    expect(boardScopes([[ENVIRONMENT, answer]])).toEqual([
      { environmentId: ENVIRONMENT, projectId: "project-1", tracker: "board", scope: "WEB" },
    ]);
  });

  it("counts the threads linked to an issue in its own environment", () => {
    const counts = boardLinkedThreadCounts([
      { environmentId: ENVIRONMENT, issues: [entries[0]!] },
      { environmentId: ENVIRONMENT, issues: [entries[0]!, entries[1]!] },
      { environmentId: "env-2" as EnvironmentId, issues: [entries[0]!] },
      { environmentId: ENVIRONMENT },
    ]);
    expect(counts.get(boardLinkKey(ENVIRONMENT, entries[0]!))).toBe(2);
    expect(counts.get(boardLinkKey(ENVIRONMENT, entries[1]!))).toBe(1);
  });
});
