/**
 * The board tracker's rows, in a database file of their own beside the server's. Kept out of the
 * server's schema on purpose: its numbered migrations belong to upstream releases, and a table
 * added there would collide with the next one.
 *
 * @module issue/BoardIssueStore
 */
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as ServerConfig from "../config.ts";

const DATABASE_FILE = "board.sqlite";
const SCOPE_LENGTH = 4;
const FALLBACK_SCOPE = "PRJ";

export class BoardIssueStoreError extends Schema.TaggedError<BoardIssueStoreError>()(
  "BoardIssueStoreError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `The board database failed in ${this.operation}.`;
  }
}

const Names = Schema.fromJsonString(Schema.Array(Schema.String));

const IssueRow = Schema.Struct({
  scope: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  body: Schema.String,
  state: Schema.String,
  author: Schema.String,
  labels: Names,
  assignees: Names,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
  commentCount: Schema.Int,
  /** The start of the newest comment, enough to tell what the board last said on the issue. */
  lastComment: Schema.NullOr(Schema.String),
});
export type BoardIssueRow = typeof IssueRow.Type;

const CommentRow = Schema.Struct({
  id: Schema.Int,
  author: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});
export type BoardCommentRow = typeof CommentRow.Type;

const EventRow = Schema.Struct({
  id: Schema.Int,
  kind: Schema.String,
  actor: Schema.String,
  detail: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type BoardEventRow = typeof EventRow.Type;

const IssueKey = Schema.Struct({ scope: Schema.String, number: Schema.Int });

export interface BoardIssueEvent {
  readonly kind: string;
  readonly detail: string | null;
}

export interface BoardIssuePatch {
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly state?: string | undefined;
  /** Written with `state`: when the issue reached a closed state, or null once it is open. */
  readonly closedAt?: string | null | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly assignees?: ReadonlyArray<string> | undefined;
}

export class BoardIssueStore extends Context.Service<
  BoardIssueStore,
  {
    /** The project's scope, minted from its title the first time it is asked for. */
    readonly scopeFor: (project: {
      readonly id: string;
      readonly title: string;
    }) => Effect.Effect<string, BoardIssueStoreError>;
    /** The project a scope belongs to, or none for a scope no project minted. */
    readonly projectOf: (
      scope: string,
    ) => Effect.Effect<Option.Option<string>, BoardIssueStoreError>;
    /** Every issue of a scope, newest first by the named date. */
    readonly list: (input: {
      readonly scope: string;
      readonly sort: "updated" | "created";
    }) => Effect.Effect<ReadonlyArray<BoardIssueRow>, BoardIssueStoreError>;
    readonly get: (input: {
      readonly scope: string;
      readonly number: number;
    }) => Effect.Effect<Option.Option<BoardIssueRow>, BoardIssueStoreError>;
    /** Oldest first, past `after` when one is named. */
    readonly comments: (input: {
      readonly scope: string;
      readonly number: number;
      readonly after: number;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<BoardCommentRow>, BoardIssueStoreError>;
    readonly events: (input: {
      readonly scope: string;
      readonly number: number;
    }) => Effect.Effect<ReadonlyArray<BoardEventRow>, BoardIssueStoreError>;
    /** The new issue's number, or none for a scope no project was given. */
    readonly create: (input: {
      readonly scope: string;
      readonly title: string;
      readonly body: string;
      readonly state: string;
      readonly author: string;
      readonly labels: ReadonlyArray<string>;
      readonly assignees: ReadonlyArray<string>;
      readonly at: string;
    }) => Effect.Effect<Option.Option<number>, BoardIssueStoreError>;
    /** Writes the present fields and records what changed, as one step. */
    readonly update: (input: {
      readonly scope: string;
      readonly number: number;
      readonly patch: BoardIssuePatch;
      readonly events: ReadonlyArray<BoardIssueEvent>;
      readonly actor: string;
      readonly at: string;
    }) => Effect.Effect<void, BoardIssueStoreError>;
    readonly comment: (input: {
      readonly scope: string;
      readonly number: number;
      readonly author: string;
      readonly body: string;
      readonly at: string;
    }) => Effect.Effect<void, BoardIssueStoreError>;
  }
>()("t3/issue/BoardIssueStore") {}

/** `My Web App` reads as `MWA`, `t3code` as `T3CO`; a title with no letter gets a stand-in. */
export function boardScopeCandidate(title: string): string {
  const words = title
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((word) => word.length > 0);
  const joined = words.length > 1 ? words.map((word) => word.charAt(0)).join("") : (words[0] ?? "");
  const lettersFirst = joined.replace(/^[0-9]+/, "");
  return lettersFirst.slice(0, SCOPE_LENGTH) || FALLBACK_SCOPE;
}

const failed = (operation: string) => (cause: unknown) =>
  new BoardIssueStoreError({ operation, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* Effect.all(
    [
      sql`PRAGMA busy_timeout = 5000`,
      sql`PRAGMA journal_mode = WAL`,
      sql`
        CREATE TABLE IF NOT EXISTS board_scopes (
          project_id TEXT PRIMARY KEY,
          scope TEXT NOT NULL UNIQUE,
          next_number INTEGER NOT NULL DEFAULT 1
        )
      `,
      sql`
        CREATE TABLE IF NOT EXISTS board_issues (
          scope TEXT NOT NULL,
          number INTEGER NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          state TEXT NOT NULL,
          author TEXT NOT NULL,
          labels TEXT NOT NULL,
          assignees TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          closed_at TEXT,
          PRIMARY KEY (scope, number)
        )
      `,
      sql`
        CREATE TABLE IF NOT EXISTS board_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          scope TEXT NOT NULL,
          number INTEGER NOT NULL,
          author TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `,
      sql`
        CREATE INDEX IF NOT EXISTS board_comments_issue ON board_comments (scope, number, id)
      `,
      sql`
        CREATE TABLE IF NOT EXISTS board_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          scope TEXT NOT NULL,
          number INTEGER NOT NULL,
          kind TEXT NOT NULL,
          actor TEXT NOT NULL,
          detail TEXT,
          created_at TEXT NOT NULL
        )
      `,
      sql`
        CREATE INDEX IF NOT EXISTS board_events_issue ON board_events (scope, number, id)
      `,
    ],
    { discard: true },
  ).pipe(Effect.mapError(failed("open")));

  const encodeNames = Schema.encodeEffect(Names);

  const issueColumns = sql`
    SELECT scope AS "scope", number AS "number", title AS "title", body AS "body",
      state AS "state", author AS "author", labels AS "labels", assignees AS "assignees",
      created_at AS "createdAt", updated_at AS "updatedAt", closed_at AS "closedAt",
      (
        SELECT COUNT(*) FROM board_comments
        WHERE board_comments.scope = board_issues.scope
          AND board_comments.number = board_issues.number
      ) AS "commentCount",
      (
        SELECT substr(body, 1, 80) FROM board_comments
        WHERE board_comments.scope = board_issues.scope
          AND board_comments.number = board_issues.number
        ORDER BY id DESC
        LIMIT 1
      ) AS "lastComment"
    FROM board_issues
  `;

  const listRows = SqlSchema.findAll({
    Request: Schema.Struct({ scope: Schema.String, sort: Schema.Literals(["updated", "created"]) }),
    Result: IssueRow,
    execute: ({ scope, sort }) =>
      sort === "created"
        ? sql`${issueColumns} WHERE scope = ${scope} ORDER BY created_at DESC, number DESC`
        : sql`${issueColumns} WHERE scope = ${scope} ORDER BY updated_at DESC, number DESC`,
  });

  const getRow = SqlSchema.findOneOption({
    Request: IssueKey,
    Result: IssueRow,
    execute: ({ scope, number }) =>
      sql`${issueColumns} WHERE scope = ${scope} AND number = ${number}`,
  });

  const commentRows = SqlSchema.findAll({
    Request: Schema.Struct({ ...IssueKey.fields, after: Schema.Int, limit: Schema.Int }),
    Result: CommentRow,
    execute: ({ scope, number, after, limit }) =>
      sql`
        SELECT id AS "id", author AS "author", body AS "body", created_at AS "createdAt"
        FROM board_comments
        WHERE scope = ${scope} AND number = ${number} AND id > ${after}
        ORDER BY id
        LIMIT ${limit}
      `,
  });

  const eventRows = SqlSchema.findAll({
    Request: IssueKey,
    Result: EventRow,
    execute: ({ scope, number }) =>
      sql`
        SELECT id AS "id", kind AS "kind", actor AS "actor", detail AS "detail",
          created_at AS "createdAt"
        FROM board_events
        WHERE scope = ${scope} AND number = ${number}
        ORDER BY id
      `,
  });

  const scopeOfProject = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ scope: Schema.String }),
    execute: (projectId) =>
      sql`SELECT scope AS "scope" FROM board_scopes WHERE project_id = ${projectId}`,
  });

  const projectOfScope = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ projectId: Schema.String }),
    execute: (scope) =>
      sql`SELECT project_id AS "projectId" FROM board_scopes WHERE scope = ${scope}`,
  });

  const takenScopes = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ scope: Schema.String }),
    execute: () => sql`SELECT scope AS "scope" FROM board_scopes`,
  });

  const takeNumber = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ number: Schema.Int }),
    execute: (scope) =>
      sql`
        UPDATE board_scopes SET next_number = next_number + 1
        WHERE scope = ${scope}
        RETURNING next_number - 1 AS "number"
      `,
  });

  const scopeFor: BoardIssueStore["Service"]["scopeFor"] = Effect.fn("BoardIssueStore.scopeFor")(
    function* (project) {
      const existing = yield* scopeOfProject(project.id);
      if (Option.isSome(existing)) return existing.value.scope;
      const taken = new Set((yield* takenScopes()).map((row) => row.scope));
      const base = boardScopeCandidate(project.title);
      let scope = base;
      for (let suffix = 2; taken.has(scope); suffix += 1) scope = `${base}${suffix}`;
      yield* sql`
        INSERT INTO board_scopes (project_id, scope) VALUES (${project.id}, ${scope})
      `;
      return scope;
    },
    sql.withTransaction,
    Effect.mapError(failed("scopeFor")),
  );

  const create: BoardIssueStore["Service"]["create"] = Effect.fn("BoardIssueStore.create")(
    function* (input) {
      const taken = yield* takeNumber(input.scope);
      if (Option.isNone(taken)) return Option.none();
      const { number } = taken.value;
      const labels = yield* encodeNames(input.labels);
      const assignees = yield* encodeNames(input.assignees);
      yield* sql`
        INSERT INTO board_issues (
          scope, number, title, body, state, author, labels, assignees, created_at, updated_at
        )
        VALUES (
          ${input.scope}, ${number}, ${input.title}, ${input.body}, ${input.state},
          ${input.author}, ${labels}, ${assignees}, ${input.at}, ${input.at}
        )
      `;
      return Option.some(number);
    },
    sql.withTransaction,
    Effect.mapError(failed("create")),
  );

  const update: BoardIssueStore["Service"]["update"] = Effect.fn("BoardIssueStore.update")(
    function* ({ scope, number, patch, events, actor, at }) {
      const labels = patch.labels === undefined ? undefined : yield* encodeNames(patch.labels);
      const assignees =
        patch.assignees === undefined ? undefined : yield* encodeNames(patch.assignees);
      yield* sql`
        UPDATE board_issues SET
          title = COALESCE(${patch.title ?? null}, title),
          body = COALESCE(${patch.body ?? null}, body),
          labels = COALESCE(${labels ?? null}, labels),
          assignees = COALESCE(${assignees ?? null}, assignees),
          state = COALESCE(${patch.state ?? null}, state),
          closed_at = CASE WHEN ${patch.state ?? null} IS NULL
            THEN closed_at ELSE ${patch.closedAt ?? null} END,
          updated_at = ${at}
        WHERE scope = ${scope} AND number = ${number}
      `;
      yield* Effect.forEach(
        events,
        (event) =>
          sql`
            INSERT INTO board_events (scope, number, kind, actor, detail, created_at)
            VALUES (${scope}, ${number}, ${event.kind}, ${actor}, ${event.detail}, ${at})
          `,
        { discard: true },
      );
    },
    sql.withTransaction,
    Effect.mapError(failed("update")),
  );

  const comment: BoardIssueStore["Service"]["comment"] = Effect.fn("BoardIssueStore.comment")(
    function* ({ scope, number, author, body, at }) {
      yield* sql`
        INSERT INTO board_comments (scope, number, author, body, created_at)
        VALUES (${scope}, ${number}, ${author}, ${body}, ${at})
      `;
      yield* sql`
        UPDATE board_issues SET updated_at = ${at} WHERE scope = ${scope} AND number = ${number}
      `;
    },
    sql.withTransaction,
    Effect.mapError(failed("comment")),
  );

  return BoardIssueStore.of({
    scopeFor,
    projectOf: Effect.fn("BoardIssueStore.projectOf")((scope) =>
      projectOfScope(scope.trim().toUpperCase()).pipe(
        Effect.map(Option.map((row) => row.projectId)),
        Effect.mapError(failed("projectOf")),
      ),
    ),
    list: Effect.fn("BoardIssueStore.list")((input) =>
      listRows(input).pipe(Effect.mapError(failed("list"))),
    ),
    get: Effect.fn("BoardIssueStore.get")((input) =>
      getRow(input).pipe(Effect.mapError(failed("get"))),
    ),
    comments: Effect.fn("BoardIssueStore.comments")((input) =>
      commentRows(input).pipe(Effect.mapError(failed("comments"))),
    ),
    events: Effect.fn("BoardIssueStore.events")((input) =>
      eventRows(input).pipe(Effect.mapError(failed("events"))),
    ),
    create,
    update,
    comment,
  });
});

/** The store over any SQLite client, for tests that keep theirs in memory. */
export const layerSql = Layer.effect(BoardIssueStore, make);

export const layer = layerSql.pipe(
  Layer.provide(
    Layer.unwrap(
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        return NodeSqliteClient.layer({ filename: path.join(stateDir, DATABASE_FILE) });
      }),
    ),
  ),
);
