/**
 * Moves a board issue as its linked threads work: in progress while an agent runs, in review once
 * it hands over, done when the thread settles or its pull request merges. Only board issues move.
 */
import {
  BOARD_REVIEW_MESSAGE_PREFIX,
  BOARD_TRACKER_KIND,
  type BoardStateName,
  type IssueRef,
  type MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ThreadId,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import { forkParked } from "../serverActivation.ts";
import * as IssueService from "./IssueService.ts";

/** What a linked thread just did, as far as a board cares. */
export type BoardFlowSignal = "working" | "finished" | "closed";

/**
 * Where a signal takes an issue from where it stands, or null to leave it. Work pulls an issue
 * forward from the columns before it and back from review; finishing only promotes an issue the
 * work put in progress, so a column somebody chose by hand in the meantime stays.
 */
export function boardFlowTarget(signal: BoardFlowSignal, current: string): BoardStateName | null {
  switch (signal) {
    case "working":
      return current === "Backlog" || current === "Todo" || current === "In Review"
        ? "In Progress"
        : null;
    case "finished":
      return current === "In Progress" ? "In Review" : null;
    case "closed":
      return current === "Done" || current === "Canceled" ? null : "Done";
  }
}

/** The board keys a message names, as `WEB-12`; the board itself decides whether one exists. */
export function boardKeysIn(text: string): ReadonlyArray<string> {
  return [...new Set(text.toUpperCase().match(/\b[A-Z][A-Z0-9]{0,7}-[1-9]\d{0,6}\b/g) ?? [])];
}

const MAX_LINKED_PER_MESSAGE = 5;

/** A run that will do no more work, however it ended. */
const isOver = (status: OrchestrationV2Run["status"]): boolean =>
  status === "completed" ||
  status === "interrupted" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "rolled_back";

export class BoardFlowReactor extends Context.Service<
  BoardFlowReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/issue/BoardFlowReactor") {}

const boardLinks = (thread: OrchestrationV2AppThread): ReadonlyArray<ThreadIssueLink> =>
  (thread.issues ?? []).filter((link) => link.tracker === BOARD_TRACKER_KIND);

const referenceOf = ({ projectId, tracker, host, scope, key }: ThreadIssueLink): IssueRef => ({
  projectId,
  tracker,
  host,
  scope,
  key,
});

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const issues = yield* IssueService.IssueService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;

  const advance = Effect.fn("BoardFlowReactor.advance")(function* (
    thread: OrchestrationV2AppThread,
    signal: BoardFlowSignal,
  ) {
    for (const link of boardLinks(thread)) {
      const reference = referenceOf(link);
      // The board is a local read; skipping the shared copy means a drag a moment ago counts.
      const detail = yield* issues.detail({ ...reference, refresh: true });
      const target = boardFlowTarget(signal, detail.state.name);
      if (target !== null) yield* issues.setState({ ...reference, state: target });
    }
  });

  /** Links the board issues the run's message names, in the thread's own project. */
  const linkNamed = Effect.fn("BoardFlowReactor.linkNamed")(function* (
    thread: OrchestrationV2AppThread,
    messageId: MessageId,
  ) {
    const { messages } = yield* projections.getThreadRecords(thread.id, ["messages"], {
      messageIds: [messageId],
    });
    const text = messages.map((message) => message.text).join("\n");
    if (text.startsWith(BOARD_REVIEW_MESSAGE_PREFIX)) return;
    const keys = boardKeysIn(text);
    if (keys.length === 0) return;
    const scope = yield* issues.projectScope(thread.projectId);
    if (scope.tracker !== BOARD_TRACKER_KIND) return;
    const own = keys
      .filter((key) => key.startsWith(`${scope.scope.toUpperCase()}-`))
      .slice(0, MAX_LINKED_PER_MESSAGE);
    for (const key of own) {
      const reference = { ...scope, key };
      // A key that names nothing is prose that happened to look like one.
      const found = yield* issues.linkMetadata(reference).pipe(Effect.option);
      if (found._tag === "None") continue;
      yield* threadIssues.link({
        threadId: thread.id,
        ref: reference,
        url: found.value.url,
        displayKey: found.value.displayKey,
        title: found.value.title,
        source: "agent",
      });
    }
  });

  // Threads whose run is under way. A run reports itself running many times over; only the first
  // moves anything, so a card somebody drags back mid-run stays where they put it.
  const working = new Set<ThreadId>();

  const handle: BoardFlowReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.created") {
        const thread = yield* projections.findThread(event.threadId);
        if (thread !== null) yield* linkNamed(thread, event.payload.userMessageId);
        return;
      }
      if (event.type === "run.updated") {
        const { status } = event.payload;
        if (status === "running") {
          if (working.has(event.threadId)) return;
          working.add(event.threadId);
          const thread = yield* projections.findThread(event.threadId);
          if (thread !== null) yield* advance(thread, "working");
          return;
        }
        if (!isOver(status)) return;
        working.delete(event.threadId);
        if (status !== "completed") return;
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null || boardLinks(thread).length === 0) return;
        // An agent that stopped to ask something has not handed its work over.
        const { runtimeRequests } = yield* projections.getThreadRecords(event.threadId, [
          "runtimeRequests",
        ]);
        if (runtimeRequests.some((request) => request.status === "pending")) return;
        return yield* advance(thread, "finished");
      }
      if (event.type === "thread.issue-synced") {
        // Linked mid-run, by the agent or by hand: the work is already under way.
        if (working.has(event.threadId)) yield* advance(event.payload, "working");
        return;
      }
      if (event.type === "thread.settled") {
        working.delete(event.threadId);
        return yield* advance(event.payload, "closed");
      }
      if (event.type === "thread.pull-request-synced") {
        const merged = (event.payload.pullRequests ?? []).some(
          (link) => link.snapshot?.state === "merged",
        );
        if (merged) yield* advance(event.payload, "closed");
      }
    },
    Effect.catchCause((cause) => Effect.logWarning("moving a board issue failed", { cause })),
  );

  const start: BoardFlowReactor["Service"]["start"] = Effect.fn("BoardFlowReactor.start")(
    function* () {
      // One thread's reactions run in order: a run's start must land before its finish.
      const reactions = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          event.type === "run.created" ||
          event.type === "run.updated" ||
          event.type === "thread.issue-synced" ||
          event.type === "thread.settled" ||
          event.type === "thread.pull-request-synced"
            ? reactions.run(event.threadId, handle(event))
            : Effect.void,
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("board flow event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return BoardFlowReactor.of({ start, handle });
});

export const layer = Layer.effect(BoardFlowReactor, make);

/** The reactor, running: what the server composes beside its other reactors. */
export const layerStarted = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* BoardFlowReactor).start();
  }),
).pipe(Layer.provide(layer));
