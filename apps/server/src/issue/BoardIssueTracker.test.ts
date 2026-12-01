import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BoardIssueStore from "./BoardIssueStore.ts";
import * as BoardIssueTracker from "./BoardIssueTracker.ts";

const layer = BoardIssueStore.layerSql.pipe(
  Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const target = (scope: string, key: string) => ({ cwd: "/repo", host: "board", scope, key });

describe("BoardIssueTracker", () => {
  it.effect("mints one stable scope per project, apart from every other project's", () =>
    Effect.gen(function* () {
      const board = yield* BoardIssueTracker.make;
      const web = yield* board.scopeFor({ id: "project-1", title: "My Web App" });
      const clash = yield* board.scopeFor({ id: "project-2", title: "my-web-app" });
      const again = yield* board.scopeFor({ id: "project-1", title: "Renamed" });
      expect([web, clash, again]).toEqual(["MWA", "MWA2", "MWA"]);
      expect(BoardIssueStore.boardScopeCandidate("t3code")).toBe("T3CO");
      expect(BoardIssueStore.boardScopeCandidate("123")).toBe("PRJ");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("files, moves and filters issues through the neutral tracker port", () =>
    Effect.gen(function* () {
      const board = yield* BoardIssueTracker.make;
      const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
      const viewer = yield* board.getViewer({ cwd: "/repo", host: "board" });
      const created = yield* board.create!({
        cwd: "/repo",
        host: "board",
        scope,
        title: "  Fix login  ",
        body: "Steps",
        labels: ["bug", "priority:high"],
        assignees: [viewer],
      });
      yield* board.create!({
        cwd: "/repo",
        host: "board",
        scope,
        title: "Write docs",
        body: "",
        labels: [],
        assignees: [],
      });
      expect(created.key).toBe("WEB-1");

      yield* board.setState!({ ...target(scope, "WEB-1"), state: "in review" });
      yield* board.setState!({ ...target(scope, "1"), state: "Done" });
      yield* board.comment!({ ...target(scope, "WEB-1"), body: "Shipped" });
      yield* board.update!({ ...target(scope, "WEB-1"), title: "Fix sign-in", labels: ["bug"] });

      const detail = yield* board.getIssue(target(scope, "WEB-1"));
      expect(detail).toMatchObject({
        title: "Fix sign-in",
        state: { category: "closed", name: "Done", closeReason: "completed" },
        labels: [{ name: "bug" }],
        commentCount: 1,
        comments: [{ body: "Shipped" }],
        commentsCursor: null,
      });
      expect(detail.closedAt).not.toBeNull();
      expect(detail.events.map((event) => [event.kind, event.detail])).toEqual([
        ["state-changed", "In Review"],
        ["closed", "Done"],
        ["renamed", "Fix sign-in"],
        ["unlabeled", "priority:high"],
      ]);

      const list = (state: "open" | "closed" | "all", extra: object = {}) =>
        board
          .listIssues({
            cwd: "/repo",
            host: "board",
            scope,
            involvement: "all",
            state,
            limit: 1,
            sort: "created",
            ...extra,
          })
          .pipe(Effect.map((page) => [page.items.map((item) => item.key), page.nextCursor]));
      expect(yield* list("open")).toEqual([["WEB-2"], null]);
      expect(yield* list("closed")).toEqual([["WEB-1"], null]);
      expect(yield* list("all")).toEqual([["WEB-2"], "1"]);
      expect(yield* list("all", { cursor: "1" })).toEqual([["WEB-1"], null]);
      expect(yield* list("all", { query: "sign-in" })).toEqual([["WEB-1"], null]);
      expect(yield* list("all", { labels: ["bug"] })).toEqual([["WEB-1"], null]);
      expect(yield* list("all", { involvement: "assigned", viewer })).toEqual([["WEB-1"], null]);

      yield* board.setState!({ ...target(scope, "WEB-1"), state: "Todo" });
      expect((yield* board.getIssue(target(scope, "WEB-1"))).closedAt).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses what is not on the board", () =>
    Effect.gen(function* () {
      const board = yield* BoardIssueTracker.make;
      const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
      const missing = yield* Effect.flip(board.getIssue(target(scope, "WEB-9")));
      const foreign = yield* Effect.flip(board.getIssue(target(scope, "API-1")));
      const unbound = yield* Effect.flip(
        board.create!({
          cwd: "/repo",
          host: "board",
          scope: "NOPE",
          title: "Orphan",
          body: "",
          labels: [],
          assignees: [],
        }),
      );
      expect([missing.reason, foreign.reason, unbound.reason]).toEqual([
        "not-found",
        "not-found",
        "not-found",
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("sheds shipping and review marks once a card leaves review", () =>
    Effect.gen(function* () {
      const board = yield* BoardIssueTracker.make;
      const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
      yield* board.create!({
        cwd: "/repo",
        host: "board",
        scope,
        title: "Ship it",
        body: "",
        labels: ["bug", "autopilot:review", "ship:pending", "review:passed"],
        assignees: [],
      });
      const stored = () => board.storedLabels(target(scope, "WEB-1"));
      yield* board.setState!({ ...target(scope, "WEB-1"), state: "In Review" });
      expect(yield* stored()).toEqual(["bug", "autopilot:review", "ship:pending", "review:passed"]);
      yield* board.setState!({ ...target(scope, "WEB-1"), state: "Done" });
      expect(yield* stored()).toEqual(["bug", "autopilot:review"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never lists a review-only mark on a card that has left review", () =>
    Effect.gen(function* () {
      const store = yield* BoardIssueStore.BoardIssueStore;
      const board = yield* BoardIssueTracker.make;
      const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
      const number = yield* store.create({
        scope,
        title: "Merged before marks were shed",
        body: "",
        state: "Done",
        author: "max",
        labels: ["bug", "ship:blocked"],
        assignees: [],
        at: "2026-11-30T14:00:00.000Z",
      });
      expect(number._tag).toBe("Some");
      const page = yield* board.listIssues({
        cwd: "/repo",
        host: "board",
        scope,
        involvement: "all",
        state: "all",
        limit: 10,
        sort: "created",
      });
      expect(page.items[0]?.labels.map((label) => label.name)).toEqual(["bug"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "lists work autopilot gave up on as waiting for a person, however old the stand-down",
    () =>
      Effect.gen(function* () {
        const board = yield* BoardIssueTracker.make;
        const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
        yield* board.create!({
          cwd: "/repo",
          host: "board",
          scope,
          title: "Gateway",
          body: "",
          labels: ["autopilot:review"],
          assignees: [],
        });
        yield* board.setState!({ ...target(scope, "WEB-1"), state: "In Review" });
        yield* board.comment!({
          ...target(scope, "WEB-1"),
          body: "Autopilot stopped: 3 reviews asked for changes and the work has not passed.",
        });
        const labels = () =>
          board
            .listIssues({
              cwd: "/repo",
              host: "board",
              scope,
              involvement: "all",
              state: "all",
              limit: 10,
              sort: "created",
            })
            .pipe(Effect.map((page) => page.items[0]?.labels.map((label) => label.name)));
        expect(yield* labels()).toContain("review:stopped");
        yield* board.setState!({ ...target(scope, "WEB-1"), state: "Todo" });
        expect(yield* labels()).not.toContain("review:stopped");
      }).pipe(Effect.provide(layer)),
  );

  it.effect("tells the story of an issue in its activity, bookkeeping as readable steps", () =>
    Effect.gen(function* () {
      const board = yield* BoardIssueTracker.make;
      const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
      yield* board.create!({
        cwd: "/repo",
        host: "board",
        scope,
        title: "Fix login",
        body: "",
        labels: ["autopilot:done"],
        assignees: [],
      });
      const issue = target(scope, "WEB-1");
      yield* board.setState!({ ...issue, state: "In Review" });
      yield* board.update!({ ...issue, labels: ["review:passed"] });
      yield* board.update!({ ...issue, labels: ["ship:pending"] });
      yield* board.update!({ ...issue, labels: ["blocked-by:WEB-9"] });
      yield* board.recordChat({ scope, key: "WEB-1", threadId: "t-1", title: "WEB-1: Fix login" });
      yield* board.recordChat({ scope, key: "WEB-1", threadId: "t-1", title: "renamed" });
      yield* board.recordChat({ scope, key: "WEB-1", threadId: "t-2", title: "Review WEB-1: x" });

      const { events } = yield* board.getIssue(issue);
      expect(events.map((event) => [event.kind, event.detail])).toEqual([
        ["state-changed", "In Review"],
        ["state-changed", "AI review passed"],
        ["state-changed", "Shipping"],
        ["labeled", "Blocked by WEB-9"],
        ["referenced", "WEB-1: Fix login"],
        ["referenced", "Review WEB-1: x"],
      ]);
      expect(events.at(-1)?.actor?.login).toBe("agent");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps an issue's blockers through label edits until they are cleared", () =>
    Effect.gen(function* () {
      const board = yield* BoardIssueTracker.make;
      const scope = (yield* board.scopeFor({ id: "project-1", title: "Web" })) ?? "";
      yield* board.create!({
        cwd: "/repo",
        host: "board",
        scope,
        title: "Fix login",
        body: "",
        labels: ["blocked-by:WEB-2", "blocked-by:WEB-3"],
        assignees: [],
      });
      const issue = target(scope, "WEB-1");
      yield* board.update!({ ...issue, labels: ["bug"] });
      expect(yield* board.storedLabels(issue)).toEqual([
        "bug",
        "blocked-by:WEB-2",
        "blocked-by:WEB-3",
      ]);
      yield* board.update!({ ...issue, labels: ["bug", "blocked-by:off"] });
      expect(yield* board.storedLabels(issue)).toEqual(["bug"]);
    }).pipe(Effect.provide(layer)),
  );
});
