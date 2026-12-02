import { boardImportLabel, boardImportSource, type IssueDetail } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import type { BoardIssueTrackerApi } from "./BoardIssueTracker.ts";
import { boardMirrorPlan, mirrorMove } from "./BoardMirror.ts";

const OPEN = { category: "open", name: "Open" } as const;
const COMPLETED = { category: "closed", name: "Completed", closeReason: "completed" } as const;
const NOT_PLANNED = {
  category: "closed",
  name: "Not planned",
  closeReason: "not-planned",
} as const;
const PLAIN = [OPEN, COMPLETED, NOT_PLANNED];
const STATUSES = [
  { category: "open", name: "Todo" },
  { category: "open", name: "In progress" },
  { category: "closed", name: "Done", closeReason: "completed" },
] as const;

const original = (input: {
  state?: IssueDetail["state"];
  states?: ReadonlyArray<IssueDetail["state"]>;
  labels?: ReadonlyArray<string>;
  canLabel?: boolean;
}) =>
  ({
    state: input.state ?? OPEN,
    states: input.states ?? PLAIN,
    labels: (input.labels ?? []).map((name) => ({ name })),
    capabilities: { labels: input.canLabel ?? true },
  }) as never as IssueDetail;

describe("boardMirrorPlan", () => {
  it("labels a plain GitHub issue with the column, replacing the last one", () => {
    expect(boardMirrorPlan("In Progress", original({ labels: ["bug"] }))).toEqual({
      labels: ["bug", "in progress"],
    });
    expect(boardMirrorPlan("In Review", original({ labels: ["in progress", "bug"] }))).toEqual({
      labels: ["bug", "in review"],
    });
  });

  it("clears the label for a column with none, and changes nothing twice", () => {
    expect(boardMirrorPlan("Todo", original({ labels: ["in review"] }))).toEqual({ labels: [] });
    expect(boardMirrorPlan("Todo", original({}))).toEqual({});
    expect(boardMirrorPlan("In Review", original({ labels: ["in review"] }))).toEqual({});
  });

  it("closes the original as completed or not planned, and reopens it", () => {
    expect(boardMirrorPlan("Done", original({ labels: ["in review"] }))).toEqual({
      state: "Completed",
      labels: [],
    });
    expect(boardMirrorPlan("Canceled", original({}))).toEqual({ state: "Not planned" });
    expect(boardMirrorPlan("In Progress", original({ state: COMPLETED }))).toEqual({
      state: "Open",
      labels: ["in progress"],
    });
  });

  it("uses a status of the column's name instead of a label", () => {
    expect(
      boardMirrorPlan(
        "In Progress",
        original({ state: STATUSES[0], states: STATUSES, labels: ["in review"] }),
      ),
    ).toEqual({ state: "In progress", labels: [] });
    expect(boardMirrorPlan("Done", original({ state: STATUSES[1], states: STATUSES }))).toEqual({
      state: "Done",
    });
  });

  it("leaves labels alone where the tracker cannot set them", () => {
    expect(boardMirrorPlan("In Review", original({ canLabel: false }))).toEqual({});
  });
});

describe("boardImportSource", () => {
  it("reads back the issue an import label names", () => {
    const label = boardImportLabel({ scope: "Acme/Web", key: "12" });
    expect(boardImportSource(["bug", label])).toEqual({ scope: "acme/web", key: "12" });
    expect(boardImportSource(["imported:", "imported:acme/web#", "bug"])).toBeNull();
  });
});

describe("mirrorMove", () => {
  const run = (labels: ReadonlyArray<string>, state: string) => {
    const calls: Array<string> = [];
    const issues = {
      projectScope: (projectId: string, select: { scope: string }) =>
        Effect.succeed({ projectId, tracker: "github", host: "github.com", scope: select.scope }),
      detail: (input: { key: string }) =>
        Effect.sync(() => {
          calls.push(`detail ${input.key}`);
          return original({ labels: ["bug"] });
        }),
      update: (input: { labels: ReadonlyArray<string> }) =>
        Effect.sync(() => void calls.push(`labels ${input.labels.join(",")}`)),
      setState: (input: { state: string }) =>
        Effect.sync(() => void calls.push(`state ${input.state}`)),
    };
    const board = {
      storedLabels: () => Effect.succeed(labels),
      projectOf: () => Effect.succeed("project-1"),
    };
    return mirrorMove(issues as never, board as never as BoardIssueTrackerApi, {
      scope: "WEB",
      key: "WEB-1",
      state,
    }).pipe(Effect.as(calls));
  };

  it.effect("labels the issue a card was copied from", () =>
    Effect.gen(function* () {
      expect(yield* run(["imported:acme/web#12"], "In Progress")).toEqual([
        "detail 12",
        "labels bug,in progress",
      ]);
      expect(yield* run(["imported:acme/web#12"], "Done")).toEqual([
        "detail 12",
        "state Completed",
      ]);
    }),
  );

  it.effect("leaves a card the board made itself alone", () =>
    Effect.gen(function* () {
      expect(yield* run(["bug"], "In Progress")).toEqual([]);
    }),
  );
});
