import {
  BOARD_TRACKER_KIND,
  boardLabelsLeavingReview,
  boardLabelsToStore,
  MessageId,
  ProjectId,
  ThreadId,
  type IssueDetail,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BoardFlowReactor from "./BoardFlowReactor.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

const THREAD_ID = ThreadId.make("thread-1");
const WORKER_ID = ThreadId.make("worker-1");
const PROJECT_ID = ProjectId.make("project-1");
const MESSAGE_ID = MessageId.make("message-1");
const SCOPE = { projectId: PROJECT_ID, tracker: BOARD_TRACKER_KIND, host: "board", scope: "WEB" };

const linkTo = (key: string, tracker: string = BOARD_TRACKER_KIND): ThreadIssueLink =>
  ({ ...SCOPE, tracker, key, displayKey: key, title: key, url: `t3code://board/${key}` }) as never;

interface World {
  /** Board issues by key, and the column each stands in. */
  readonly states: Map<string, string>;
  links: ReadonlyArray<ThreadIssueLink>;
  message: string;
  pendingRequest: boolean;
  /** Labels and comments of every issue alike, oldest comment first. */
  labels: ReadonlyArray<string>;
  comments: Array<string>;
  /** The thread a completed run belongs to is this one's title. */
  title: string;
  launched: Array<{ title: string; text: string }>;
  sent: Array<{ threadId: string; text: string; fresh: boolean }>;
  /** The thread's linked pull requests, as the server reports them. */
  pullRequests: ReadonlyArray<object>;
  /** Which run the next run events belong to. */
  runId: string;
  activeThreads: ReadonlyArray<{
    id: string;
    title: string;
    settledAt?: string | null;
    settledOverride?: string | null;
  }>;
  interrupted: Array<string>;
  /** When the issue was last reopened, if it was. */
  reopenedAt: string | null;
  /** The threads linked to an issue, as the server lists them. */
  linkedThreads: ReadonlyArray<{ id: string; settled: boolean; archivedAt: string | null }>;
  /** Issues as the board reports them reaching Done. */
  finished: ReadonlyArray<{ scope: string; key: string; at: string }>;
  settled: Array<string>;
  /** Chats noted on issues' activity, as `KEY thread`. */
  chats: Array<string>;
  /** Runs after each settle, so a test can wait for the ones it expects. */
  afterSettle: Effect.Effect<void>;
}

const makeWorld = (states: Record<string, string>, linked: ReadonlyArray<string> = []): World => ({
  states: new Map(Object.entries(states)),
  links: linked.map((key) => linkTo(key)),
  message: "",
  pendingRequest: false,
  labels: [],
  comments: [],
  title: "WEB-1: the header",
  launched: [],
  sent: [],
  pullRequests: [],
  runId: "run-1",
  activeThreads: [],
  interrupted: [],
  reopenedAt: null,
  linkedThreads: [{ id: WORKER_ID, settled: false, archivedAt: null }],
  finished: [],
  settled: [],
  chats: [],
  afterSettle: Effect.void,
});

const threadOf = (world: World): OrchestrationV2AppThread =>
  ({
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: world.title,
    worktreePath: null,
    issues: world.links,
    pullRequests: world.pullRequests,
  }) as never;

const layerFor = (world: World) =>
  BoardFlowReactor.layer.pipe(
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty } as never),
    ),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: () => Effect.succeed(threadOf(world)),
        listActiveThreads: () => Effect.succeed(world.activeThreads as never),
        getThreadRecords: () =>
          Effect.succeed({
            messages: [{ text: world.message }],
            runtimeRequests: world.pendingRequest ? [{ status: "pending" }] : [],
          }),
      } as never),
    ),
    Layer.provide(
      Layer.mock(IssueService.IssueService)({
        detail: (input) =>
          Effect.succeed({
            title: "the header",
            displayKey: input.key,
            state: {
              name: world.states.get(input.key),
              category: ["Done", "Canceled"].includes(world.states.get(input.key) ?? "")
                ? "closed"
                : "open",
            },
            events:
              world.reopenedAt === null ? [] : [{ kind: "reopened", createdAt: world.reopenedAt }],
            labels: [],
            comments: world.comments.map((body, index) => ({
              body,
              createdAt: `2026-11-28T10:00:0${index}.000Z`,
            })),
          } as never as IssueDetail),
        comment: (input) => Effect.sync(() => void world.comments.push(input.body)),
        // As the board does: leaving review sheds the marks that belong to it.
        setState: (input) =>
          Effect.sync(() => {
            world.states.set(input.key, input.state);
            if (input.state !== "In Review") world.labels = boardLabelsLeavingReview(world.labels);
          }),
        update: (input) =>
          Effect.sync(() => {
            world.labels = boardLabelsToStore(world.labels, input.labels ?? []);
          }),
        projectScope: () => Effect.succeed(SCOPE),
        linkMetadata: (input) =>
          world.states.has(input.key)
            ? Effect.succeed({ url: "u", displayKey: input.key, title: input.key } as never)
            : Effect.fail({ _tag: "IssueNotFound" } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadIssueService.ThreadIssueService)({
        link: (input) =>
          Effect.sync(() => {
            world.links = [...world.links, linkTo(input.ref.key)];
            return { alreadyLinked: false };
          }),
        linkedThreads: () =>
          Effect.succeed({
            threads: world.linkedThreads.map((thread) => ({ ...thread, projectId: PROJECT_ID })),
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(IssueTrackerRegistry.IssueTrackerRegistry)({
        get: () =>
          ({
            kind: BOARD_TRACKER_KIND,
            scopeFor: () => Effect.succeed(null),
            storedLabels: () => Effect.succeed(world.labels),
            finished: Stream.fromIterable(world.finished),
            moved: Stream.empty,
            projectOf: () => Effect.succeed(null),
            recordChat: (input: { key: string; threadId: string }) =>
              Effect.sync(() => void world.chats.push(`${input.key} ${input.threadId}`)),
          }) as never,
      } as never),
    ),
    Layer.provide(
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) =>
          Effect.sync(() => {
            world.launched.push({ title: input.title, text: input.initialMessage?.text ?? "" });
            return {} as never;
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        settleThread: (input) =>
          Effect.sync(() => void world.settled.push(input.threadId)).pipe(
            Effect.andThen(Effect.suspend(() => world.afterSettle)),
            Effect.as({ sequence: 1 }),
          ),
        interruptThread: (input) =>
          Effect.sync(() => {
            world.interrupted.push(input.threadId);
            return { type: "no_active_run" } as const;
          }),
        sendToThread: (input) =>
          Effect.sync(() => {
            world.sent.push({
              threadId: input.threadId,
              text: input.text,
              fresh: input.freshContext === true,
            });
            return {} as never;
          }),
      }),
    ),
  );

const RUN_REQUESTED_AT = DateTime.makeUnsafe("2026-11-28T09:00:00.000Z");
let currentRunId = "run-1";
/** Later run events belong to a new run, as a second turn on the same thread does. */
const nextRun = (world: World) => () => {
  world.runId = `run-${Number(world.runId.slice(4)) + 1}`;
  currentRunId = world.runId;
};

const run = (type: "run.created" | "run.updated", status: string): OrchestrationV2DomainEvent =>
  ({
    type,
    threadId: THREAD_ID,
    payload: {
      id: currentRunId,
      ordinal: Number(currentRunId.slice(4)),
      status,
      userMessageId: MESSAGE_ID,
      requestedAt: RUN_REQUESTED_AT,
    },
  }) as never;

const threadEvent = (type: string, world: World, extra: object = {}): OrchestrationV2DomainEvent =>
  ({ type, threadId: THREAD_ID, payload: { ...threadOf(world), ...extra } }) as never;

type Step = OrchestrationV2DomainEvent | (() => void);

/** One reactor over the world: events it handles in order, and what happens in between. */
const play = (world: World, steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const reactor = yield* BoardFlowReactor.BoardFlowReactor;
    for (const step of steps) {
      if (typeof step === "function") step();
      else yield* reactor.handle(step);
    }
  }).pipe(Effect.provide(layerFor(world)));

describe("boardFlowTarget", () => {
  it("pulls an issue into progress from the columns around it", () => {
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("working", "Backlog"), "In Progress");
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("working", "Todo"), "In Progress");
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("working", "In Review"), "In Progress");
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("working", "Done"), null);
  });

  it("promotes only what the work put in progress", () => {
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("finished", "In Progress"), "In Review");
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("finished", "Todo"), null);
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("closed", "In Review"), "Done");
    assert.strictEqual(BoardFlowReactor.boardFlowTarget("closed", "Canceled"), null);
  });
});

describe("boardKeysIn", () => {
  it("finds the keys a message names, once each", () => {
    assert.deepStrictEqual(
      BoardFlowReactor.boardKeysIn("Work on WEB-12: fix it. See web-12 and API-3, not UTF-8x."),
      ["WEB-12", "API-3"],
    );
  });
});

describe("BoardFlowReactor", () => {
  it.effect("carries a card from the message that names it to review", () => {
    const world = makeWorld({ "WEB-1": "Todo", "WEB-2": "Todo" });
    world.message = "Work on WEB-1: the header. Unrelated: WEB-99, API-1.";
    return Effect.gen(function* () {
      yield* play(world, [run("run.created", "queued"), run("run.updated", "running")]);
      assert.deepStrictEqual(
        world.links.map((link) => link.key),
        ["WEB-1"],
      );
      assert.strictEqual(world.states.get("WEB-1"), "In Progress");
      assert.strictEqual(world.states.get("WEB-2"), "Todo");
    });
  });

  it.effect("leaves the card of an issue under independent review where it is", () => {
    const world = makeWorld({ "WEB-1": "In Review" });
    world.message = "Independent review of WEB-1: the header";
    return Effect.gen(function* () {
      yield* play(world, [run("run.created", "queued"), run("run.updated", "running")]);
      assert.deepStrictEqual(world.links, []);
      assert.strictEqual(world.states.get("WEB-1"), "In Review");
    });
  });

  it.effect("moves a finished run's card to review, and a new run's back", () => {
    const world = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    const review: Array<string | undefined> = [];
    return Effect.gen(function* () {
      yield* play(world, [
        run("run.updated", "running"),
        run("run.updated", "completed"),
        () => void review.push(world.states.get("WEB-1")),
        run("run.updated", "running"),
      ]);
      assert.deepStrictEqual(review, ["In Review"]);
      assert.strictEqual(world.states.get("WEB-1"), "In Progress");
    });
  });

  it.effect("leaves a card where somebody dragged it mid-run", () => {
    const world = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    return Effect.gen(function* () {
      yield* play(world, [
        run("run.updated", "running"),
        () => void world.states.set("WEB-1", "Backlog"),
        run("run.updated", "running"),
        run("run.updated", "completed"),
      ]);
      assert.strictEqual(world.states.get("WEB-1"), "Backlog");
    });
  });

  it.effect("keeps a card in progress while the agent waits on an answer or failed", () => {
    const asked = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    asked.pendingRequest = true;
    const failed = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    return Effect.gen(function* () {
      yield* play(asked, [run("run.updated", "running"), run("run.updated", "completed")]);
      assert.strictEqual(asked.states.get("WEB-1"), "In Progress");
      yield* play(failed, [run("run.updated", "running"), run("run.updated", "failed")]);
      assert.strictEqual(failed.states.get("WEB-1"), "In Progress");
    });
  });

  it.effect("moves a card linked while its thread is already working", () => {
    const world = makeWorld({ "WEB-1": "Todo" });
    const before: Array<string | undefined> = [];
    return Effect.gen(function* () {
      yield* play(world, [
        run("run.updated", "running"),
        () => {
          before.push(world.states.get("WEB-1"));
          world.links = [linkTo("WEB-1")];
        },
        threadEvent("thread.issue-synced", { ...world, links: [linkTo("WEB-1")] }),
      ]);
      assert.deepStrictEqual(before, ["Todo"]);
      assert.strictEqual(world.states.get("WEB-1"), "In Progress");
    });
  });

  it.effect(
    "closes a card when its pull request merges, and never because its thread settled",
    () => {
      const settled = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
      const merged = makeWorld({ "WEB-1": "In Progress" }, ["WEB-1"]);
      const open = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
      return Effect.gen(function* () {
        yield* play(settled, [threadEvent("thread.settled", settled)]);
        assert.strictEqual(settled.states.get("WEB-1"), "In Review");
        yield* play(merged, [
          threadEvent("thread.pull-request-synced", merged, {
            pullRequests: [{ snapshot: { state: "merged" } }],
          }),
        ]);
        assert.strictEqual(merged.states.get("WEB-1"), "Done");
        yield* play(open, [
          threadEvent("thread.pull-request-synced", open, {
            pullRequests: [{ snapshot: { state: "open" } }],
          }),
        ]);
        assert.strictEqual(open.states.get("WEB-1"), "In Review");
      });
    },
  );

  it.effect("leaves another tracker's issue alone", () => {
    const world = makeWorld({ "WEB-1": "Todo" });
    world.links = [linkTo("WEB-1", "github")];
    return Effect.gen(function* () {
      yield* play(world, [run("run.updated", "running")]);
      assert.strictEqual(world.states.get("WEB-1"), "Todo");
    });
  });

  const reviewOf = (world: World) => {
    world.title = "Review WEB-1: the header";
    world.message = "Independent review of WEB-1: the header\n\nYou are reviewing...";
    return [run("run.updated", "running"), run("run.updated", "completed")];
  };

  it.effect("reviews work its agent moved to review itself, once per round", () => {
    const moved = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
    moved.labels = ["autopilot:review"];
    const reviewed = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
    reviewed.labels = ["autopilot:review"];
    reviewed.comments = ["Verdict: approve"];
    return Effect.gen(function* () {
      // The agent moved the card itself mid-run, so the run ends with it already in review.
      yield* play(moved, [run("run.updated", "completed")]);
      assert.strictEqual(moved.launched.length, 1);
      yield* play(reviewed, [run("run.updated", "completed")]);
      assert.deepStrictEqual(reviewed.launched, []);
    });
  });

  it.effect("starts a reviewer when autopilot work reaches review, and only then", () => {
    const auto = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    auto.labels = ["autopilot:review"];
    const manual = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    return Effect.gen(function* () {
      yield* play(auto, [run("run.updated", "running"), run("run.updated", "completed")]);
      assert.strictEqual(auto.states.get("WEB-1"), "In Review");
      assert.deepStrictEqual(
        auto.launched.map((launch) => launch.title),
        ["Review WEB-1: the header"],
      );
      assert.isTrue(auto.launched[0]?.text.startsWith("Independent review of WEB-1"));
      yield* play(manual, [run("run.updated", "running"), run("run.updated", "completed")]);
      assert.deepStrictEqual(manual.launched, []);
    });
  });

  it.effect("sends reviewed work back to Todo, and on autopilot back to its agent", () => {
    const auto = makeWorld({ "WEB-1": "In Review" });
    auto.labels = ["autopilot:done"];
    auto.comments = ["Verdict: changes needed\n- blocker: a.ts:1"];
    const manual = makeWorld({ "WEB-1": "In Review" });
    manual.comments = ["Verdict: changes needed"];
    return Effect.gen(function* () {
      yield* play(auto, reviewOf(auto));
      assert.strictEqual(auto.states.get("WEB-1"), "Todo");
      assert.deepStrictEqual(
        auto.sent.map((sent) => sent.threadId),
        [WORKER_ID],
      );
      assert.include(auto.sent[0]?.text, "WEB-1");
      // A fix round starts a new session: the long conversation before it is most of its cost.
      assert.isTrue(auto.sent[0]?.fresh);
      assert.include(auto.sent[0]?.text, "Work notes:");
      yield* play(manual, reviewOf(manual));
      assert.strictEqual(manual.states.get("WEB-1"), "Todo");
      assert.deepStrictEqual(manual.sent, []);
    });
  });

  it.effect("ships passed work through its agent only when autopilot may", () => {
    const trusted = makeWorld({ "WEB-1": "In Review" });
    trusted.labels = ["autopilot:done"];
    trusted.comments = ["Verdict: changes needed", "Verdict: approve"];
    const gated = makeWorld({ "WEB-1": "In Review" });
    gated.labels = ["autopilot:review"];
    gated.comments = ["Verdict: approve"];
    return Effect.gen(function* () {
      yield* play(trusted, reviewOf(trusted));
      // The card waits in review until the agent has pushed or merged and moves it itself.
      assert.strictEqual(trusted.states.get("WEB-1"), "In Review");
      assert.deepStrictEqual(
        trusted.sent.map((sent) => sent.threadId),
        [WORKER_ID],
      );
      assert.include(trusted.sent[0]?.text, "Approved: ship WEB-1");
      yield* play(gated, reviewOf(gated));
      assert.strictEqual(gated.states.get("WEB-1"), "In Review");
      assert.deepStrictEqual(gated.sent, []);
      // It waits for a person, marked as passed; a new round of work clears the mark.
      assert.include(gated.labels, "review:passed");
      gated.links = [linkTo("WEB-1")];
      gated.title = "WEB-1: the header";
      yield* play(gated, [run("run.updated", "running")]);
      assert.strictEqual(gated.states.get("WEB-1"), "In Progress");
      assert.notInclude(gated.labels, "review:passed");
    });
  });

  it.effect(
    "stops after the last allowed round, leaves it in review for a person, and marks it",
    () => {
      const world = makeWorld({ "WEB-1": "In Review" });
      world.labels = ["autopilot:done"];
      world.comments = [
        "Verdict: changes needed",
        "Verdict: changes needed",
        "Verdict: changes needed",
      ];
      return Effect.gen(function* () {
        yield* play(world, reviewOf(world));
        assert.strictEqual(world.states.get("WEB-1"), "In Review");
        assert.deepStrictEqual(world.sent, []);
        assert.include(world.comments.at(-1), "Autopilot stopped");
        assert.include(world.labels, "review:stopped");
      });
    },
  );

  it.effect("leaves a card somebody moved during the review where it is", () => {
    const world = makeWorld({ "WEB-1": "Done" });
    world.labels = ["autopilot:review"];
    world.comments = ["Verdict: changes needed"];
    return Effect.gen(function* () {
      yield* play(world, reviewOf(world));
      assert.strictEqual(world.states.get("WEB-1"), "Done");
      assert.deepStrictEqual(world.sent, []);
    });
  });

  it.effect(
    "marks shipping that stopped short, with the agent's reason, and clears it once shipped",
    () => {
      const world = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
      world.labels = ["autopilot:review"];
      world.message = "Approved: ship WEB-1. It was reviewed and approved.";
      return Effect.gen(function* () {
        yield* play(world, [
          run("run.created", "queued"),
          run("run.updated", "running"),
          () => assert.include(world.labels, "ship:pending"),
          () => {
            world.message = "The merge is blocked: main has a conflict in src/app.ts.";
          },
          run("run.updated", "completed"),
        ]);
        assert.strictEqual(world.states.get("WEB-1"), "In Review");
        assert.deepStrictEqual(world.launched, []);
        assert.include(world.labels, "ship:blocked");
        assert.notInclude(world.labels, "ship:pending");
        assert.strictEqual(
          world.comments.at(-1),
          "Shipping stopped: The merge is blocked: main has a conflict in src/app.ts.",
        );

        world.message = "Approved: ship WEB-1. Shipping stopped last time.";
        yield* play(world, [
          nextRun(world),
          run("run.created", "queued"),
          run("run.updated", "running"),
          () => assert.include(world.labels, "ship:pending"),
          () => world.states.set("WEB-1", "Done"),
          run("run.updated", "completed"),
        ]);
        assert.strictEqual(world.comments.length, 1);
        assert.include(world.labels, "autopilot:review");
      });
    },
  );

  it.effect(
    "keeps shipping while its agent waits on checks, across a restart, until it merges",
    () => {
      const world = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
      world.labels = ["autopilot:review"];
      world.message = "Approved: ship WEB-1. It was reviewed and approved.";
      world.pullRequests = [{ watch: {}, snapshot: { state: "open" } }];
      return Effect.gen(function* () {
        yield* play(world, [
          run("run.created", "queued"),
          run("run.updated", "running"),
          () => {
            world.message =
              "PR #41 is waiting on CI. I'm watching it and will merge once it passes.";
          },
          run("run.updated", "completed"),
          // The same end reported again must not be taken for a new round of work.
          run("run.updated", "completed"),
        ]);
        assert.include(world.labels, "ship:pending");
        assert.deepStrictEqual(world.comments, []);
        assert.deepStrictEqual(world.launched, []);
        assert.strictEqual(world.states.get("WEB-1"), "In Review");

        // A new reactor, as after a restart: the checks pass and wake the agent, which merges.
        world.message = "Update on pull request #41: all checks passed.";
        yield* play(world, [
          nextRun(world),
          run("run.created", "queued"),
          run("run.updated", "running"),
          () => {
            world.pullRequests = [{ snapshot: { state: "merged" } }];
          },
          threadEvent("thread.pull-request-synced", world, {
            pullRequests: [{ snapshot: { state: "merged" } }],
          }),
          run("run.updated", "completed"),
        ]);
        assert.strictEqual(world.states.get("WEB-1"), "Done");
        assert.notInclude(world.labels, "ship:pending");
        assert.deepStrictEqual(world.launched, []);
        assert.deepStrictEqual(world.comments, []);
      });
    },
  );

  it.effect("stops the AI review of work a person approved while it ran", () => {
    const world = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
    world.message = "Approved: ship WEB-1. It was reviewed and approved.";
    world.activeThreads = [
      { id: "review-web-1", title: "Review WEB-1: the header" },
      { id: "review-web-10", title: "Review WEB-10: another" },
      { id: "worker", title: "WEB-1: the header" },
    ];
    return Effect.gen(function* () {
      yield* play(world, [run("run.created", "queued"), run("run.updated", "running")]);
      assert.deepStrictEqual(world.interrupted, ["review-web-1"]);
    });
  });

  it.effect("marks shipping only once the ship run starts, not while it waits in the queue", () => {
    const world = makeWorld({ "WEB-1": "In Review" }, ["WEB-1"]);
    world.message = "Approved: ship WEB-1. It was reviewed and approved.";
    return Effect.gen(function* () {
      yield* play(world, [run("run.created", "queued")]);
      assert.notInclude(world.labels, "ship:pending");
    });
  });

  it.effect("ignores a pull request that merged before the issue was reopened", () => {
    const merged = {
      pullRequests: [{ snapshot: { state: "merged", mergedAt: "2026-11-28T08:00:00.000Z" } }],
    };
    const fresh = makeWorld({ "WEB-1": "In Progress" }, ["WEB-1"]);
    const reopened = makeWorld({ "WEB-1": "In Progress" }, ["WEB-1"]);
    reopened.reopenedAt = "2026-11-28T09:00:00.000Z";
    return Effect.gen(function* () {
      yield* play(fresh, [threadEvent("thread.pull-request-synced", fresh, merged)]);
      assert.strictEqual(fresh.states.get("WEB-1"), "Done");
      yield* play(reopened, [threadEvent("thread.pull-request-synced", reopened, merged)]);
      assert.strictEqual(reopened.states.get("WEB-1"), "In Progress");
    });
  });

  it.effect(
    "links a thread to the issue its opening message names, and to nothing it mentions later",
    () => {
      const later = makeWorld({ "WEB-1": "Todo" });
      later.message = "WEB-1 needs a look";
      later.runId = "run-2";
      return Effect.gen(function* () {
        yield* play(later, [run("run.created", "queued")]);
        assert.deepStrictEqual(later.links, []);
      });
    },
  );

  it.effect("acts on a run's end once, however often it is reported", () => {
    const world = makeWorld({ "WEB-1": "In Progress" }, ["WEB-1"]);
    world.labels = ["autopilot:review"];
    return Effect.gen(function* () {
      yield* play(world, [
        run("run.updated", "completed"),
        run("run.updated", "completed"),
        run("run.updated", "completed"),
      ]);
      assert.strictEqual(world.states.get("WEB-1"), "In Review");
      assert.strictEqual(world.launched.length, 1);
    });
  });

  it.effect("leaves an approved card shipping when a stale review finishes", () => {
    const world = makeWorld({ "WEB-1": "In Review" });
    world.labels = ["autopilot:review", "ship:pending"];
    world.comments = ["Verdict: changes needed"];
    return Effect.gen(function* () {
      yield* play(world, reviewOf(world));
      assert.strictEqual(world.states.get("WEB-1"), "In Review");
      assert.include(world.labels, "ship:pending");
      assert.deepStrictEqual(world.sent, []);
    });
  });

  it.effect("settles every chat a done issue used, reviews included, once each", () => {
    const world = makeWorld({ "WEB-1": "Done" });
    world.linkedThreads = [
      { id: "worker", settled: false, archivedAt: null },
      { id: "second-worker", settled: false, archivedAt: null },
      { id: "already-settled", settled: true, archivedAt: null },
      { id: "archived", settled: false, archivedAt: "2026-11-28T08:00:00.000Z" },
    ];
    world.activeThreads = [
      { id: "review-web-1", title: "Review WEB-1: the header", settledAt: null },
      { id: "review-web-10", title: "Review WEB-10: another", settledAt: null },
      { id: "old-review", title: "Review WEB-1: the header", settledOverride: "settled" },
      { id: "worker", title: "WEB-1: the header", settledAt: null },
    ];
    world.finished = [{ scope: "WEB", key: "WEB-1", at: "2026-11-28T10:00:00.000Z" }];
    return Effect.gen(function* () {
      const settledAll = yield* Deferred.make<void>();
      world.afterSettle = Effect.suspend(() =>
        world.settled.length === 3 ? Deferred.succeed(settledAll, undefined) : Effect.void,
      ).pipe(Effect.asVoid);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* BoardFlowReactor.BoardFlowReactor).start();
          yield* Deferred.await(settledAll);
        }),
      ).pipe(Effect.provide(layerFor(world)));
      assert.deepStrictEqual(world.settled.toSorted(), ["review-web-1", "second-worker", "worker"]);
    });
  });

  it.effect("notes on an issue's activity each chat that works on or reviews it", () => {
    const worker = makeWorld({ "WEB-1": "Todo" }, ["WEB-1"]);
    const reviewer = makeWorld({ "WEB-1": "In Review" });
    reviewer.title = "Review WEB-1: the header";
    reviewer.message = "Independent review of WEB-1: the header";
    return Effect.gen(function* () {
      yield* play(worker, [threadEvent("thread.issue-synced", worker)]);
      assert.deepStrictEqual(worker.chats, ["WEB-1 thread-1"]);
      // A review's first run, whatever run the other tests left the counter on.
      const firstRun = run("run.created", "queued");
      const reviewStarted = {
        ...firstRun,
        payload: { ...firstRun.payload, ordinal: 1 },
      } as OrchestrationV2DomainEvent;
      yield* play(reviewer, [reviewStarted]);
      assert.deepStrictEqual(reviewer.chats, ["WEB-1 thread-1"]);
    });
  });
});
