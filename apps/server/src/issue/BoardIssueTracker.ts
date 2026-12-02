/**
 * T3 Code's own tracker. Every project has a board with no account to connect: a scope is the
 * project's short key (`WEB`) and an issue's key is that and a number (`WEB-12`). Priority and
 * cycle are labels, so the neutral issue contract carries them unchanged.
 *
 * @module issue/BoardIssueTracker
 */
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";

import {
  BOARD_DEFAULT_STATE,
  BOARD_PRIORITIES,
  BOARD_PRIORITY_COLORS,
  BOARD_TRACKER_KIND,
  BOARD_WORKFLOW,
  BOARD_REVIEW_STATE,
  BOARD_REVIEW_STOPPED_LABEL,
  BOARD_STAND_DOWN_PREFIX,
  boardReviewState,
  boardBlockersOf,
  boardInternalLabelKind,
  boardShipState,
  boardLabelsLeavingReview,
  boardLabelsToStore,
  boardPriorityLabel,
  boardPriorityOf,
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
  type IssueActor,
  type IssueCapabilities,
  type IssueEvent,
  type IssueLabel,
  type IssueState,
  type IssueViewerPermissions,
} from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueTrackerApi,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as BoardIssueStore from "./BoardIssueStore.ts";

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: true,
  search: true,
};

const VIEWER_PERMISSIONS: IssueViewerPermissions = {
  setState: true,
  comment: true,
  edit: true,
  labels: true,
  assignees: true,
};

const COMMENTS_PAGE = 50;
const EVENT_KINDS: ReadonlyArray<IssueEvent["kind"]> = [
  "closed",
  "reopened",
  "labeled",
  "unlabeled",
  "assigned",
  "unassigned",
  "renamed",
  "state-changed",
];

/** Offered beside whatever labels a board already uses, so a new board has tags to pick. */
const STARTER_LABELS: ReadonlyArray<IssueLabel> = [
  { name: "bug", color: "e5484d" },
  { name: "feature", color: "3e63dd" },
  { name: "improvement", color: "30a46c" },
];

/** A board tracker also mints the scope a project's issues live in. */
export interface BoardIssueTrackerApi extends IssueTrackerApi {
  /** Every label an issue carries, the board's own bookkeeping included, which `getIssue` omits. */
  readonly storedLabels: (input: {
    readonly scope: string;
    readonly key: string;
  }) => Effect.Effect<ReadonlyArray<string>>;
  /**
   * Each issue as it reaches Done, however it got there: a drag, an agent, or the board's own
   * flow. `at` tells one finish from a later one after a reopen.
   */
  readonly finished: Stream.Stream<{
    readonly scope: string;
    readonly key: string;
    readonly at: string;
  }>;
  /** Each issue as it changes column, however it got there, with the column it reached. */
  readonly moved: Stream.Stream<{
    readonly scope: string;
    readonly key: string;
    readonly state: string;
  }>;
  /** The project whose board a scope is, or null when none is known. */
  readonly projectOf: (scope: string) => Effect.Effect<string | null>;
  /** Notes on the issue's activity that a chat worked on or reviewed it, once per chat. */
  readonly recordChat: (input: {
    readonly scope: string;
    readonly key: string;
    readonly threadId: string;
    readonly title: string;
  }) => Effect.Effect<void>;
  /** Null when the board database cannot be read, which leaves the project without a board. */
  readonly scopeFor: (project: {
    readonly id: string;
    readonly title: string;
  }) => Effect.Effect<string | null>;
}

export function isBoardIssueTracker(api: IssueTrackerApi | null): api is BoardIssueTrackerApi {
  return api !== null && api.kind === BOARD_TRACKER_KIND && "scopeFor" in api;
}

function stateNamed(name: string): IssueState | undefined {
  const wanted = name.trim().toLowerCase();
  return BOARD_WORKFLOW.find((state) => state.name.toLowerCase() === wanted);
}

function labelColor(name: string): string | null {
  const priority = boardPriorityOf([{ name }]);
  if (priority !== null) return BOARD_PRIORITY_COLORS[priority];
  return STARTER_LABELS.find((label) => label.name === name.toLowerCase())?.color ?? null;
}

function toActor(login: string): IssueActor {
  return { login: TrimmedNonEmptyString.make(login), name: null, avatarUrl: null };
}

const named = (values: ReadonlyArray<string>) =>
  [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))].map(
    (value) => TrimmedNonEmptyString.make(value),
  );

function displayKey(scope: string, number: number): string {
  return `${scope}-${number}`;
}

/** Not a page anyone can open: the app shows a board issue itself, and this only names it. */
function issueUrl(scope: string, number: number): string {
  return `t3code://board/${encodeURIComponent(scope)}/${number}`;
}

/**
 * Work in review whose last word is autopilot standing down waits for a person, however long
 * ago that was. Read from the issue itself, so it holds for a stand-down from before the mark.
 */
function withStandDown(row: BoardIssueStore.BoardIssueRow): BoardIssueStore.BoardIssueRow {
  if (row.lastComment === null || !row.lastComment.startsWith(BOARD_STAND_DOWN_PREFIX)) return row;
  if (boardReviewState(row.labels.map((name) => ({ name }))) !== null) return row;
  return { ...row, labels: [...row.labels, BOARD_REVIEW_STOPPED_LABEL] };
}

function toSummary(stored: BoardIssueStore.BoardIssueRow): TrackerIssueSummary {
  // Marks written before cards shed them on leaving review stay hidden once a card has left.
  const row =
    stored.state === BOARD_REVIEW_STATE
      ? withStandDown(stored)
      : { ...stored, labels: boardLabelsLeavingReview(stored.labels) };
  const key = displayKey(row.scope, row.number);
  return {
    key: TrimmedNonEmptyString.make(key),
    displayKey: TrimmedNonEmptyString.make(key),
    title: TrimmedNonEmptyString.make(row.title),
    url: TrimmedNonEmptyString.make(issueUrl(row.scope, row.number)),
    author: toActor(row.author),
    state: stateNamed(row.state) ?? {
      category: "open",
      name: TrimmedNonEmptyString.make(row.state),
    },
    createdAt: IsoDateTime.make(row.createdAt),
    updatedAt: IsoDateTime.make(row.updatedAt),
    closedAt: row.closedAt === null ? null : IsoDateTime.make(row.closedAt),
    assignees: row.assignees.map(toActor),
    labels: row.labels.map((name) => ({
      name: TrimmedNonEmptyString.make(name),
      color: labelColor(name),
    })),
    commentCount: NonNegativeInt.make(row.commentCount),
  };
}

/** How a chat that worked on an issue is kept among its events: the thread, then its title. */
const CHAT_EVENT = "chat";
/** Who a recorded chat is shown as having acted: an agent, not the person at the machine. */
const CHAT_ACTOR = "agent";

/**
 * An event as a reader should see it. The board's bookkeeping labels read as the step they mark
 * (shipping, a review's pass, a blocker), a chat as the thread it was, and the rest of the
 * bookkeeping is left out.
 */
function readableEvent(
  row: BoardIssueStore.BoardEventRow,
): { readonly kind: IssueEvent["kind"]; readonly detail: string | null } | null {
  if (row.kind === CHAT_EVENT) {
    const title = row.detail?.split("\n").slice(1).join(" ").trim();
    return title ? { kind: "referenced", detail: title } : null;
  }
  const kind = EVENT_KINDS.find((candidate) => candidate === row.kind);
  if (kind === undefined) return null;
  if ((kind !== "labeled" && kind !== "unlabeled") || row.detail === null) {
    return { kind, detail: row.detail };
  }
  const labels = [{ name: row.detail }];
  switch (boardInternalLabelKind(row.detail)) {
    case null:
      return { kind, detail: row.detail };
    case "blocked": {
      const blocker = boardBlockersOf(labels)[0];
      return blocker === undefined ? null : { kind, detail: `Blocked by ${blocker}` };
    }
    case "ship": {
      if (kind !== "labeled") return null;
      const ship = boardShipState(labels);
      return ship === null
        ? null
        : { kind: "state-changed", detail: ship === "pending" ? "Shipping" : "Shipping stopped" };
    }
    case "review": {
      if (kind !== "labeled") return null;
      const review = boardReviewState(labels);
      return review === null
        ? null
        : {
            kind: "state-changed",
            detail: review === "passed" ? "AI review passed" : "Autopilot stopped",
          };
    }
    default:
      return null;
  }
}

function toEvents(rows: ReadonlyArray<BoardIssueStore.BoardEventRow>): ReadonlyArray<IssueEvent> {
  return rows.flatMap((row) => {
    const readable = readableEvent(row);
    return readable === null
      ? []
      : [
          {
            id: TrimmedNonEmptyString.make(`event-${row.id}`),
            kind: readable.kind,
            actor: toActor(row.actor),
            createdAt: IsoDateTime.make(row.createdAt),
            detail: readable.detail === null ? null : TrimmedNonEmptyString.make(readable.detail),
          },
        ];
  });
}

/** What changed between two sets of names, as one event per name added or removed. */
function setEvents(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  added: IssueEvent["kind"],
  removed: IssueEvent["kind"],
): ReadonlyArray<BoardIssueStore.BoardIssueEvent> {
  return [
    ...after.filter((name) => !before.includes(name)).map((detail) => ({ kind: added, detail })),
    ...before.filter((name) => !after.includes(name)).map((detail) => ({ kind: removed, detail })),
  ];
}

const failure = (
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  cause?: unknown,
) => new IssueTrackerError({ tracker: BOARD_TRACKER_KIND, operation, reason, detail, cause });

const notFound = (operation: string) =>
  failure(operation, "not-found", "This board has no such issue.");

const storeFailed = (operation: string) => (cause: BoardIssueStore.BoardIssueStoreError) =>
  failure(operation, "failed", "The board database could not be read.", cause);

export const make = Effect.gen(function* () {
  const store = yield* BoardIssueStore.BoardIssueStore;
  // The person at this machine: a board has no accounts, so there is only ever one viewer.
  const viewer = yield* Effect.sync(() => NodeOS.userInfo().username.trim() || "me");

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  /** `WEB-12` within scope `WEB`; a bare `12` is taken as the scope's own. */
  const numberOf = (scope: string, key: string): number | null => {
    const match = /^(?:([A-Za-z][A-Za-z0-9]*)-|#)?([1-9]\d*)$/.exec(key.trim());
    if (match === null) return null;
    if (match[1] !== undefined && match[1].toUpperCase() !== scope.toUpperCase()) return null;
    return Number(match[2]);
  };

  const requireIssue = Effect.fn("BoardIssueTracker.requireIssue")(function* (
    operation: string,
    input: { readonly scope: string; readonly key: string },
  ) {
    const scope = input.scope.trim().toUpperCase();
    const number = numberOf(scope, input.key);
    if (number === null) return yield* notFound(operation);
    const row = yield* store.get({ scope, number }).pipe(Effect.mapError(storeFailed(operation)));
    if (Option.isNone(row)) return yield* notFound(operation);
    return row.value;
  });

  const finishes = yield* PubSub.unbounded<{ scope: string; key: string; at: string }>();
  const moves = yield* PubSub.unbounded<{ scope: string; key: string; state: string }>();

  const api: BoardIssueTrackerApi = {
    kind: BOARD_TRACKER_KIND,
    capabilities: CAPABILITIES,
    finished: Stream.fromPubSub(finishes),
    moved: Stream.fromPubSub(moves),
    projectOf: (scope) =>
      store.projectOf(scope).pipe(
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      ),

    recordChat: Effect.fn("BoardIssueTracker.recordChat")(
      function* (input) {
        const row = yield* requireIssue("recordChat", input);
        const events = yield* store
          .events({ scope: row.scope, number: row.number })
          .pipe(Effect.mapError(storeFailed("recordChat")));
        const mark = `${input.threadId}\n`;
        if (events.some((event) => event.kind === CHAT_EVENT && event.detail?.startsWith(mark))) {
          return;
        }
        const title = input.title.replace(/\s+/g, " ").trim() || input.threadId;
        yield* store
          .update({
            scope: row.scope,
            number: row.number,
            patch: {},
            events: [{ kind: CHAT_EVENT, detail: `${mark}${title}` }],
            actor: CHAT_ACTOR,
            at: yield* now,
          })
          .pipe(Effect.mapError(storeFailed("recordChat")));
      },
      Effect.catchCause((cause) => Effect.logWarning("recording a board chat failed", { cause })),
    ),

    storedLabels: (input) =>
      requireIssue("getIssue", input).pipe(
        Effect.map((row) => row.labels),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      ),
    scopeFor: (project) =>
      store.scopeFor(project).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("the board scope could not be read", { cause: error }),
        ),
        Effect.orElseSucceed(() => null),
      ),

    getViewer: () => Effect.succeed(viewer),

    listIssues: Effect.fn("BoardIssueTracker.listIssues")(function* (input) {
      const scope = input.scope.trim().toUpperCase();
      const rows = yield* store
        .list({ scope, sort: input.sort })
        .pipe(Effect.mapError(storeFailed("listIssues")));
      const query = input.query?.trim().toLowerCase();
      const queried = query === undefined ? null : numberOf(scope, query);
      const mention = `@${viewer.toLowerCase()}`;
      const matching = rows.filter((row) => {
        if (input.state !== "all" && (row.closedAt === null) !== (input.state === "open"))
          return false;
        if (input.involvement === "assigned" && !row.assignees.includes(input.viewer)) return false;
        if (input.involvement === "authored" && row.author !== input.viewer) return false;
        if (input.involvement === "mentioned" && !row.body.toLowerCase().includes(mention))
          return false;
        if (input.assignee !== undefined && !row.assignees.includes(input.assignee)) return false;
        if (input.labels?.some((label) => !row.labels.includes(label))) return false;
        return (
          query === undefined ||
          queried === row.number ||
          row.title.toLowerCase().includes(query) ||
          row.body.toLowerCase().includes(query)
        );
      });
      const start = input.cursor === undefined ? 0 : Number(input.cursor) || 0;
      const end = start + input.limit;
      return {
        items: matching.slice(start, end).map(toSummary),
        nextCursor: end < matching.length ? String(end) : null,
      };
    }),

    getIssue: Effect.fn("BoardIssueTracker.getIssue")(function* (input) {
      const row = yield* requireIssue("getIssue", input);
      const [comments, events] = yield* Effect.all(
        [
          store.comments({ scope: row.scope, number: row.number, after: 0, limit: COMMENTS_PAGE }),
          store.events({ scope: row.scope, number: row.number }),
        ],
        { concurrency: 2 },
      ).pipe(Effect.mapError(storeFailed("getIssue")));
      const last = comments.at(-1);
      const summary = toSummary(row);
      return {
        ...summary,
        // An issue's own view shows the tags somebody chose, not the board's bookkeeping.
        labels: summary.labels.filter((label) => boardInternalLabelKind(label.name) === null),
        body: row.body,
        viewer,
        viewerPermissions: VIEWER_PERMISSIONS,
        states: BOARD_WORKFLOW,
        comments: comments.map((comment) => ({
          id: TrimmedNonEmptyString.make(`comment-${comment.id}`),
          author: toActor(comment.author),
          body: comment.body,
          createdAt: IsoDateTime.make(comment.createdAt),
          url: null,
        })),
        commentsCursor:
          last !== undefined && comments.length < row.commentCount
            ? TrimmedNonEmptyString.make(String(last.id))
            : null,
        events: toEvents(events),
        linkedPullRequests: [],
      };
    }),

    getIssueLink: Effect.fn("BoardIssueTracker.getIssueLink")(function* (input) {
      const { title, url, displayKey } = toSummary(yield* requireIssue("getIssueLink", input));
      return { title, url, displayKey };
    }),

    getComments: Effect.fn("BoardIssueTracker.getComments")(function* (input) {
      const row = yield* requireIssue("getComments", input);
      const comments = yield* store
        .comments({
          scope: row.scope,
          number: row.number,
          after: Number(input.cursor) || 0,
          limit: COMMENTS_PAGE,
        })
        .pipe(Effect.mapError(storeFailed("getComments")));
      const last = comments.at(-1);
      return {
        comments: comments.map((comment) => ({
          id: TrimmedNonEmptyString.make(`comment-${comment.id}`),
          author: toActor(comment.author),
          body: comment.body,
          createdAt: IsoDateTime.make(comment.createdAt),
          url: null,
        })),
        nextCursor:
          last !== undefined && comments.length === COMMENTS_PAGE
            ? TrimmedNonEmptyString.make(String(last.id))
            : null,
      };
    }),

    create: Effect.fn("BoardIssueTracker.create")(function* (input) {
      const scope = input.scope.trim().toUpperCase();
      const number = yield* store
        .create({
          scope,
          title: input.title.trim(),
          body: input.body,
          state: BOARD_DEFAULT_STATE,
          author: viewer,
          labels: named(input.labels),
          assignees: named(input.assignees),
          at: yield* now,
        })
        .pipe(Effect.mapError(storeFailed("create")));
      if (Option.isNone(number)) {
        return yield* failure("create", "not-found", "No project has this board.");
      }
      const key = TrimmedNonEmptyString.make(displayKey(scope, number.value));
      return {
        key,
        displayKey: key,
        url: TrimmedNonEmptyString.make(issueUrl(scope, number.value)),
      };
    }),

    comment: Effect.fn("BoardIssueTracker.comment")(function* (input) {
      const row = yield* requireIssue("comment", input);
      yield* store
        .comment({
          scope: row.scope,
          number: row.number,
          author: viewer,
          body: input.body,
          at: yield* now,
        })
        .pipe(Effect.mapError(storeFailed("comment")));
    }),

    update: Effect.fn("BoardIssueTracker.update")(function* (input) {
      const row = yield* requireIssue("update", input);
      const title = input.title?.trim();
      const labels =
        input.labels === undefined
          ? undefined
          : named(boardLabelsToStore(row.labels, input.labels));
      const assignees = input.assignees === undefined ? undefined : named(input.assignees);
      yield* store
        .update({
          scope: row.scope,
          number: row.number,
          patch: { title, body: input.body, labels, assignees },
          events: [
            ...(title === undefined || title === row.title
              ? []
              : [{ kind: "renamed", detail: title }]),
            ...(labels === undefined ? [] : setEvents(row.labels, labels, "labeled", "unlabeled")),
            ...(assignees === undefined
              ? []
              : setEvents(row.assignees, assignees, "assigned", "unassigned")),
          ],
          actor: viewer,
          at: yield* now,
        })
        .pipe(Effect.mapError(storeFailed("update")));
    }),

    setState: Effect.fn("BoardIssueTracker.setState")(function* (input) {
      const row = yield* requireIssue("setState", input);
      const wanted = stateNamed(input.state);
      if (wanted === undefined) {
        return yield* failure("setState", "failed", "This board has no such state.");
      }
      if (wanted.name === row.state) return;
      const at = yield* now;
      const wasClosed = row.closedAt !== null;
      const isClosed = wanted.category === "closed";
      const labels =
        wanted.name === BOARD_REVIEW_STATE ? row.labels : boardLabelsLeavingReview(row.labels);
      yield* store
        .update({
          scope: row.scope,
          number: row.number,
          patch: {
            state: wanted.name,
            closedAt: isClosed ? (row.closedAt ?? at) : null,
            ...(labels.length === row.labels.length ? {} : { labels }),
          },
          events: [
            wasClosed === isClosed
              ? { kind: "state-changed", detail: wanted.name }
              : { kind: isClosed ? "closed" : "reopened", detail: wanted.name },
          ],
          actor: viewer,
          at,
        })
        .pipe(Effect.mapError(storeFailed("setState")));
      const key = displayKey(row.scope, row.number);
      yield* PubSub.publish(moves, { scope: row.scope, key, state: wanted.name });
      if (wanted.name === "Done") yield* PubSub.publish(finishes, { scope: row.scope, key, at });
    }),

    listCandidates: Effect.fn("BoardIssueTracker.listCandidates")(function* (input) {
      const rows = yield* store
        .list({ scope: input.scope.trim().toUpperCase(), sort: "updated" })
        .pipe(Effect.mapError(storeFailed("listCandidates")));
      const offered = [
        ...BOARD_PRIORITIES.map(boardPriorityLabel),
        ...STARTER_LABELS.map((label) => label.name),
        ...rows.flatMap((row) => row.labels),
      ].filter((label) => boardInternalLabelKind(label) === null);
      return {
        labels: named(offered).map((name) => ({
          name,
          color: labelColor(name),
          description: null,
        })),
        assignees: named([viewer, ...rows.flatMap((row) => row.assignees)]).map((login) => ({
          ...toActor(login),
          id: login,
        })),
        truncated: false,
      };
    }),
  };

  return api;
});
