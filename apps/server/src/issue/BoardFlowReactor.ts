/**
 * Moves a board issue as its linked threads work: in progress while an agent runs, in review once
 * it hands over, done when its pull request merges or its approved work ships. Only board issues
 * move.
 */
import {
  BOARD_AUTOPILOT_MAX_ROUNDS,
  BOARD_REVIEW_MESSAGE_PREFIX,
  BOARD_REVIEW_CLEAR_LABEL,
  BOARD_REVIEW_PASSED_LABEL,
  BOARD_SHIP_BLOCKED_LABEL,
  BOARD_SHIP_CLEAR_LABEL,
  BOARD_SHIP_MESSAGE_PREFIX,
  BOARD_SHIP_STOPPED_PREFIX,
  boardReviewPassed,
  boardShipBlocked,
  boardShipPrompt,
  BOARD_TRACKER_KIND,
  boardAutopilotOf,
  boardFixPrompt,
  boardReviewPrompt,
  boardReviewTitle,
  boardReviewVerdict,
  CommandId,
  isBoardReviewTitle,
  MessageId,
  type BoardStateName,
  type IssueDetail,
  type IssueRef,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ThreadId,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { isBoardIssueTracker } from "./BoardIssueTracker.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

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
/** Enough of an agent's account for a person to act on; the thread keeps the rest. */
const SHIP_REASON_LIMIT = 4_000;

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

  const boardTracker = (yield* IssueTrackerRegistry.IssueTrackerRegistry).get(BOARD_TRACKER_KIND);
  /** Read from the board itself: an issue's own view leaves its bookkeeping labels out. */
  const autopilotOf = (reference: IssueRef) =>
    isBoardIssueTracker(boardTracker)
      ? boardTracker
          .storedLabels(reference)
          .pipe(Effect.map((labels) => boardAutopilotOf(labels.map((name) => ({ name })))))
      : Effect.succeed(null);
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;

  /** Moves the thread's board issues, and answers with the ones it moved and where to. */
  const advance = Effect.fn("BoardFlowReactor.advance")(function* (
    thread: OrchestrationV2AppThread,
    signal: BoardFlowSignal,
  ) {
    const moved: Array<{ reference: IssueRef; detail: IssueDetail; to: BoardStateName }> = [];
    for (const link of boardLinks(thread)) {
      const reference = referenceOf(link);
      // The board is a local read; skipping the shared copy means a drag a moment ago counts.
      const detail = yield* issues.detail({ ...reference, refresh: true });
      const target = boardFlowTarget(signal, detail.state.name);
      if (target === null) continue;
      // A new round of work makes an earlier review's pass stale.
      if (target === "In Progress") yield* markReviewPassed(reference, detail, false);
      yield* issues.setState({ ...reference, state: target });
      moved.push({ reference, detail, to: target });
    }
    return moved;
  });

  /** Marks or clears an AI review's pass, writing only when that changes anything. */
  const markReviewPassed = Effect.fn("BoardFlowReactor.markReviewPassed")(function* (
    reference: IssueRef,
    detail: IssueDetail,
    passed: boolean,
  ) {
    if (!isBoardIssueTracker(boardTracker)) return;
    const stored = yield* boardTracker.storedLabels(reference);
    if (boardReviewPassed(stored.map((name) => ({ name }))) === passed) return;
    yield* issues.update({
      ...reference,
      labels: [
        ...detail.labels.map((label) => label.name),
        passed ? BOARD_REVIEW_PASSED_LABEL : BOARD_REVIEW_CLEAR_LABEL,
      ],
    });
  });

  const reviewsOf = (detail: IssueDetail) =>
    detail.comments.flatMap((comment) => {
      const verdict = boardReviewVerdict(comment.body);
      return verdict === null ? [] : [{ verdict, at: comment.createdAt }];
    });

  /** Says on the issue why the board stopped carrying it, for whoever picks it up. */
  const standDown = (reference: IssueRef) =>
    issues.comment({
      ...reference,
      body: `Autopilot stopped: ${BOARD_AUTOPILOT_MAX_ROUNDS} reviews asked for changes and the work has not passed. A person needs to look at this.`,
    });

  /**
   * Starts an independent reviewer on an autopilot issue that just reached review. It runs
   * where the work was done, on the worker's model, and has seen none of its conversation.
   */
  const reviewOnAutopilot = Effect.fn("BoardFlowReactor.reviewOnAutopilot")(function* (
    worker: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
    issue: { readonly reference: IssueRef; readonly detail: IssueDetail },
  ) {
    if ((yield* autopilotOf(issue.reference)) === null) return;
    const changes = reviewsOf(issue.detail).filter((review) => review.verdict === "changes");
    if (changes.length >= BOARD_AUTOPILOT_MAX_ROUNDS) return yield* standDown(issue.reference);
    yield* threadLaunch.launch({
      // Named after the run it reviews, so a replayed event starts no second reviewer.
      commandId: CommandId.make(`board-review:${run.id}:${issue.reference.key}`),
      projectId: worker.projectId,
      title: boardReviewTitle(issue.detail),
      titleRenamed: true,
      modelSelection: worker.modelSelection,
      runtimeMode: worker.runtimeMode,
      interactionMode: "default",
      workspaceStrategy:
        worker.worktreePath === null
          ? { type: "root" }
          : { type: "existing_worktree", worktreePath: worker.worktreePath },
      initialMessage: { text: boardReviewPrompt(issue.detail), attachments: [] },
      createdBy: "system",
      creationSource: "server",
    });
  });

  /**
   * Places an issue from its reviewer's verdict, so that does not rest on the reviewer
   * remembering to. Changes send it back to Todo, and on autopilot back to the agent that did
   * the work; a pass closes it when autopilot may, and otherwise waits for a person.
   */
  const afterReview = Effect.fn("BoardFlowReactor.afterReview")(function* (
    reviewer: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
  ) {
    const { messages } = yield* projections.getThreadRecords(reviewer.id, ["messages"], {
      messageIds: [run.userMessageId],
    });
    const text = messages.map((message) => message.text).join("\n");
    if (!text.startsWith(BOARD_REVIEW_MESSAGE_PREFIX)) return;
    const key = boardKeysIn(text.split("\n", 1)[0] ?? "")[0];
    if (key === undefined) return;
    const scope = yield* issues.projectScope(reviewer.projectId, { key });
    if (scope.tracker !== BOARD_TRACKER_KIND) return;
    const reference = { ...scope, key };
    const detail = yield* issues.detail({ ...reference, refresh: true });
    const reviews = reviewsOf(detail).toSorted((a, b) => a.at.localeCompare(b.at));
    const latest = reviews.at(-1);
    // Only a card still waiting on this review is placed: one a person moved meanwhile stays.
    if (latest === undefined || detail.state.name !== "In Review") return;
    const autopilot = yield* autopilotOf(reference);
    const { threads } = yield* threadIssues.linkedThreads(reference);
    const worker = threads.find((thread) => thread.id !== reviewer.id);
    yield* markReviewPassed(reference, detail, latest.verdict === "approve");
    if (latest.verdict === "approve") {
      if (autopilot !== "done") return;
      // Approval is not done until the work reaches the repository: the agent that did it ships
      // it and closes the issue. Only work no thread is known to have done is simply closed.
      if (worker === undefined) return yield* issues.setState({ ...reference, state: "Done" });
      return yield* threadManagement.sendToThread({
        projectId: reviewer.projectId,
        commandId: CommandId.make(`board-ship:${run.id}`),
        threadId: worker.id,
        messageId: MessageId.make(`board-ship:${run.id}`),
        text: boardShipPrompt(key),
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      });
    }
    yield* issues.setState({ ...reference, state: "Todo" });
    if (autopilot === null) return;
    if (
      reviews.filter((review) => review.verdict === "changes").length >= BOARD_AUTOPILOT_MAX_ROUNDS
    ) {
      return yield* standDown(reference);
    }
    if (worker === undefined) return;
    yield* threadManagement.sendToThread({
      projectId: reviewer.projectId,
      commandId: CommandId.make(`board-fix:${run.id}`),
      threadId: worker.id,
      messageId: MessageId.make(`board-fix:${run.id}`),
      text: boardFixPrompt(key),
      attachments: [],
      mode: "queue",
      createdBy: "system",
      creationSource: "server",
    });
  });

  /**
   * Checks that a ship run got its issue to Done. One that stopped short is marked, with the
   * agent's own account of why, so the board can show it and offer to try again.
   */
  const afterShip = Effect.fn("BoardFlowReactor.afterShip")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
    key: string,
  ) {
    const thread = yield* projections.findThread(threadId);
    if (thread === null) return;
    const scope = yield* issues.projectScope(thread.projectId, { key });
    if (scope.tracker !== BOARD_TRACKER_KIND) return;
    const reference = { ...scope, key };
    const detail = yield* issues.detail({ ...reference, refresh: true });
    const shipped = detail.state.name === "Done" || detail.state.name === "Canceled";
    const marked = isBoardIssueTracker(boardTracker)
      ? boardShipBlocked((yield* boardTracker.storedLabels(reference)).map((name) => ({ name })))
      : false;
    const labels = detail.labels.map((label) => label.name);
    if (shipped) {
      if (marked)
        yield* issues.update({ ...reference, labels: [...labels, BOARD_SHIP_CLEAR_LABEL] });
      return;
    }
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [run.id],
      messageRoles: ["assistant"],
    });
    const said = messages.at(-1)?.text.trim() ?? "";
    const why =
      run.status === "completed"
        ? said === ""
          ? "The agent finished without saying why."
          : said.slice(0, SHIP_REASON_LIMIT)
        : `The agent's run ended (${run.status}) before it finished.`;
    yield* issues.comment({ ...reference, body: `${BOARD_SHIP_STOPPED_PREFIX}${why}` });
    if (!marked)
      yield* issues.update({ ...reference, labels: [...labels, BOARD_SHIP_BLOCKED_LABEL] });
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
    if (text.startsWith(BOARD_REVIEW_MESSAGE_PREFIX)) return null;
    const keys = boardKeysIn(text);
    // A ship message names its issue first, in its opening line.
    const shipped = text.startsWith(BOARD_SHIP_MESSAGE_PREFIX)
      ? (boardKeysIn(text.split("\n", 1)[0] ?? "")[0] ?? null)
      : null;
    if (keys.length === 0) return shipped;
    const scope = yield* issues.projectScope(thread.projectId);
    if (scope.tracker !== BOARD_TRACKER_KIND) return shipped;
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
    return shipped;
  });

  // Threads whose run is under way. A run reports itself running many times over; only the first
  // moves anything, so a card somebody drags back mid-run stays where they put it.
  const working = new Set<ThreadId>();
  /** Threads whose run under way ships approved work, and the issue it ships. */
  const shipping = new Map<ThreadId, string>();

  const handle: BoardFlowReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.created") {
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null) return;
        const shipped = yield* linkNamed(thread, event.payload.userMessageId);
        if (shipped !== null) shipping.set(event.threadId, shipped);
        return;
      }
      if (event.type === "run.updated") {
        const { status } = event.payload;
        if (status === "running") {
          if (working.has(event.threadId)) return;
          working.add(event.threadId);
          if (shipping.has(event.threadId)) return;
          const thread = yield* projections.findThread(event.threadId);
          if (thread !== null) yield* advance(thread, "working");
          return;
        }
        if (!isOver(status)) return;
        working.delete(event.threadId);
        // Shipping approved work closes the issue itself; its run is not a round of work.
        const shipped = shipping.get(event.threadId);
        if (shipped !== undefined) {
          shipping.delete(event.threadId);
          return yield* afterShip(event.threadId, event.payload, shipped);
        }
        if (status !== "completed") return;
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null) return;
        if (isBoardReviewTitle(thread.title)) return yield* afterReview(thread, event.payload);
        if (boardLinks(thread).length === 0) return;
        // An agent that stopped to ask something has not handed its work over.
        const { runtimeRequests } = yield* projections.getThreadRecords(event.threadId, [
          "runtimeRequests",
        ]);
        if (runtimeRequests.some((request) => request.status === "pending")) return;
        const moved = yield* advance(thread, "finished");
        for (const issue of moved) {
          if (issue.to === "In Review") yield* reviewOnAutopilot(thread, event.payload, issue);
        }
        // An agent that moved its own card to review before its run ended still gets reviewed,
        // unless a review has already looked at this round of work.
        const since = DateTime.formatIso(event.payload.requestedAt);
        for (const link of boardLinks(thread)) {
          if (moved.some((issue) => issue.reference.key === link.key)) continue;
          const reference = referenceOf(link);
          const detail = yield* issues.detail({ ...reference, refresh: true });
          if (detail.state.name !== "In Review") continue;
          if (reviewsOf(detail).some((review) => review.at >= since)) continue;
          yield* reviewOnAutopilot(thread, event.payload, { reference, detail });
        }
        return;
      }
      if (event.type === "thread.issue-synced") {
        // Linked mid-run, by the agent or by hand: the work is already under way.
        if (working.has(event.threadId)) yield* advance(event.payload, "working");
        return;
      }
      // Settling only tidies the sidebar, and T3 Code settles idle threads by itself: it says
      // nothing about whether the work shipped, so it moves no card.
      if (event.type === "thread.settled") {
        working.delete(event.threadId);
        return;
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
