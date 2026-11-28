import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  BOARD_TRACKER_KIND,
  IssueTrackerKind,
  SourceControlProviderKind,
  type OrchestrationProjectShell,
  type ProjectId,
} from "@t3tools/contracts";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";

import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as BoardIssueStore from "./BoardIssueStore.ts";
import * as BoardIssueTracker from "./BoardIssueTracker.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

const PROJECT = "project-1" as ProjectId;

const project: OrchestrationProjectShell = {
  id: PROJECT,
  title: "Web",
  workspaceRoot: "/w/web",
  repositoryIdentity: {
    canonicalKey: "github.com/acme/web",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/web.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "acme/web",
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
};

const github = {
  kind: IssueTrackerKind.make("github"),
  capabilities: {
    create: true,
    edit: true,
    comment: true,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: true,
    events: true,
    search: true,
  },
  getViewer: () => Effect.succeed("julius"),
  listIssues: () => Effect.succeed({ items: [], nextCursor: null }),
} as unknown as IssueTrackerApi;

const layer = IssueService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(IssueTrackerBindings.IssueTrackerBindingsRepository)({
        list: () => Effect.succeed(new Map()),
      }),
      Layer.effect(
        IssueTrackerRegistry.IssueTrackerRegistry,
        Effect.map(BoardIssueTracker.make, (board) =>
          IssueTrackerRegistry.fromTrackers([github, board]),
        ),
      ).pipe(
        Layer.provide(BoardIssueStore.layerSql),
        Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
      ),
      Layer.mock(ProjectService.ProjectService)({
        listShells: () => Effect.succeed([project]),
        getShell: (projectId) =>
          Effect.succeed(projectId === PROJECT ? Option.some(project) : Option.none()),
      }),
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: () => Effect.succeed(null),
      }),
    ),
  ),
);

describe("IssueService with a board", () => {
  it.effect("gives a git-host project a board that leads, beside the host's own issues", () =>
    Effect.gen(function* () {
      const service = yield* IssueService.IssueService;
      const scope = yield* service.projectScope(PROJECT);
      expect(scope).toMatchObject({ tracker: BOARD_TRACKER_KIND, host: "board", scope: "WEB" });
      // A bare number is the git host's way of naming an issue, never the board's.
      expect(yield* service.projectScope(PROJECT, { key: "#4" })).toMatchObject({
        tracker: "github",
      });

      const created = yield* service.create({
        ...scope,
        title: "Ship the board",
        body: "",
        labels: ["priority:high"],
        assignees: [],
      });
      const reference = { ...scope, key: created.key };
      yield* service.setState({ ...reference, state: "In Progress" });

      const listing = yield* service.list({ state: "open" });
      expect(listing.trackers.map((tracker) => tracker.tracker)).toEqual([
        BOARD_TRACKER_KIND,
        "github",
      ]);
      expect(listing.entries).toMatchObject([
        {
          tracker: BOARD_TRACKER_KIND,
          displayKey: "WEB-1",
          projectId: PROJECT,
          state: { name: "In Progress" },
          labels: [{ name: "priority:high" }],
        },
      ]);
      expect(yield* service.list({ state: "open", host: "github.com" })).toMatchObject({
        entries: [],
      });
      expect(yield* service.detail(reference)).toMatchObject({
        writable: true,
        states: [
          { name: "Backlog" },
          { name: "Todo" },
          { name: "In Progress" },
          { name: "In Review" },
          { name: "Done" },
          { name: "Canceled" },
        ],
      });
      // An agent names a board issue by its key alone; the prefix places it.
      expect(yield* service.projectScope(PROJECT, { key: "WEB-1" })).toMatchObject({
        tracker: BOARD_TRACKER_KIND,
      });
    }).pipe(Effect.provide(layer)),
  );
});
