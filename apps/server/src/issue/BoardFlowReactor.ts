/**
 * Moves a board issue as its linked threads work: in progress while an agent runs, in review once
 * it hands over, done when its pull request merges or its approved work ships. Only board issues
 * move. Once an issue is done, the chats that worked on and reviewed it are settled.
 */
import {
  BOARD_AUTOPILOT_MAX_ROUNDS,
  BOARD_REVIEW_MESSAGE_PREFIX,
  BOARD_REVIEW_CLEAR_LABEL,
  BOARD_REVIEW_PASSED_LABEL,
  BOARD_REVIEW_STOPPED_LABEL,
  BOARD_REVIEW_STATE,
  BOARD_SHIP_BLOCKED_LABEL,
  BOARD_SHIP_PENDING_LABEL,
  BOARD_SHIP_MESSAGE_PREFIX,
  BOARD_SHIP_STOPPED_PREFIX,
  BOARD_STAND_DOWN_PREFIX,
  boardReviewState,
  boardShipState,
  boardShipPrompt,
  BOARD_TRACKER_HOST,
  BOARD_TRACKER_KIND,
  boardAutopilotOf,
  boardFixPrompt,
  boardReviewPrompt,
  boardReviewTitle,
  boardReviewVerdict,
  CommandId,
  isBoardReviewTitle,
  MessageId,
  TrimmedNonEmptyString,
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
import { mirrorMove } from "./BoardMirror.ts";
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
const ENDED_RUNS_KEPT = 2_000;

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

  const messageText = (threadId: ThreadId, messageId: MessageId) =>
    projections
      .getThreadRecords(threadId, ["messages"], { messageIds: [messageId] })
      .pipe(Effect.map(({ messages }) => messages.map((message) => message.text).join("\n")));

  /**
   * Whether the thread has a pull request merged for this round of the issue: one merged after
   * the issue was last reopened. A pull request that merged before a reopen shipped older work.
   */
  const mergedThisRound = (thread: OrchestrationV2AppThread, detail: IssueDetail): boolean => {
    const reopened = detail.events
      .filter((issueEvent) => issueEvent.kind === "reopened")
      .map((issueEvent) => issueEvent.createdAt)
      .toSorted()
      .at(-1);
    return (thread.pullRequests ?? []).some(
      (link) =>
        link.snapshot?.state === "merged" &&
        (reopened === undefined ||
          (link.snapshot.mergedAt != null && link.snapshot.mergedAt > reopened)),
    );
  };

  /** Closes the thread's board issues whose work merged this round. */
  const closeMerged = Effect.fn("BoardFlowReactor.closeMerged")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    for (const link of boardLinks(thread)) {
      const reference = referenceOf(link);
      const detail = yield* issues.detail({ ...reference, refresh: true });
      if (detail.state.category === "closed" || !mergedThisRound(thread, detail)) continue;
      yield* issues.setState({ ...reference, state: "Done" });
    }
  });

  /** Where shipping an issue's approved work stands, read from the board's own labels. */
  const shipStateOf = (reference: IssueRef) =>
    isBoardIssueTracker(boardTracker)
      ? boardTracker
          .storedLabels(reference)
          .pipe(Effect.map((labels) => boardShipState(labels.map((name) => ({ name })))))
      : Effect.succeed(null);

  /** Records where shipping stands, writing only when that changes anything. */
  const markShip = Effect.fn("BoardFlowReactor.markShip")(function* (
    reference: IssueRef,
    detail: IssueDetail,
    to: "pending" | "blocked",
  ) {
    // Only a card in review is shipping; one moved on sheds the mark and must not regain it.
    if (detail.state.name !== BOARD_REVIEW_STATE) return;
    if ((yield* shipStateOf(reference)) === to) return;
    yield* issues.update({
      ...reference,
      labels: [
        ...detail.labels.map((label) => label.name),
        to === "pending" ? BOARD_SHIP_PENDING_LABEL : BOARD_SHIP_BLOCKED_LABEL,
      ],
    });
  });

  /**
   * A person approved the work while an AI review of it still ran. That review no longer
   * decides anything, and it would read the repository while the agent rebases and merges in it.
   */
  const stopReviewers = Effect.fn("BoardFlowReactor.stopReviewers")(function* (
    worker: OrchestrationV2AppThread,
    key: string,
    shipRunId: string,
  ) {
    const threads = yield* projections.listActiveThreads(worker.projectId);
    for (const reviewer of threads) {
      if (!isBoardReviewTitle(reviewer.title)) continue;
      if (boardKeysIn(reviewer.title.split(":", 1)[0] ?? "")[0] !== key) continue;
      yield* threadManagement
        .interruptThread({
          projectId: worker.projectId,
          commandId: CommandId.make(`board-stop-review:${shipRunId}:${reviewer.id}`),
          threadId: reviewer.id,
          reason: "The work was approved and is shipping.",
        })
        .pipe(Effect.ignore);
    }
  });

  /** Moves the thread's board issues, and answers with the ones it moved and where to. */
  const advance = Effect.fn("BoardFlowReactor.advance")(function* (
    thread: OrchestrationV2AppThread,
    signal: BoardFlowSignal,
  ) {
    const moved: Array<{ reference: IssueRef; detail: IssueDetail; to: BoardStateName }> = [];
    for (const link of boardLinks(thread)) {
      const reference = referenceOf(link);
      // The board is a local read; skipping the shared copy means a drag a moment ago counts.
      // Shipping approved work is not a round of work: its card waits in review until it ships.
      if (signal !== "closed" && (yield* shipStateOf(reference)) !== null) continue;
      const detail = yield* issues.detail({ ...reference, refresh: true });
      const target = boardFlowTarget(signal, detail.state.name);
      if (target === null) continue;
      // A new round of work makes an earlier review's pass stale.
      if (target === "In Progress") yield* markReview(reference, detail, null);
      yield* issues.setState({ ...reference, state: target });
      moved.push({ reference, detail, to: target });
    }
    return moved;
  });

  /** Marks or clears an AI review's pass, writing only when that changes anything. */
  /** Records where AI review stands (passed, given up on, or neither), writing only on change. */
  const markReview = Effect.fn("BoardFlowReactor.markReview")(function* (
    reference: IssueRef,
    detail: IssueDetail,
    to: "passed" | "stopped" | null,
  ) {
    if (!isBoardIssueTracker(boardTracker)) return;
    const stored = yield* boardTracker.storedLabels(reference);
    if (boardReviewState(stored.map((name) => ({ name }))) === to) return;
    yield* issues.update({
      ...reference,
      labels: [
        ...detail.labels.map((label) => label.name),
        to === "passed"
          ? BOARD_REVIEW_PASSED_LABEL
          : to === "stopped"
            ? BOARD_REVIEW_STOPPED_LABEL
            : BOARD_REVIEW_CLEAR_LABEL,
      ],
    });
  });

  const reviewsOf = (detail: IssueDetail) =>
    detail.comments.flatMap((comment) => {
      const verdict = boardReviewVerdict(comment.body);
      return verdict === null ? [] : [{ verdict, at: comment.createdAt }];
    });

  /** Says on the issue why the board stopped carrying it, for whoever picks it up. */
  const standDown = Effect.fn("BoardFlowReactor.standDown")(function* (
    reference: IssueRef,
    detail: IssueDetail,
  ) {
    yield* issues.comment({
      ...reference,
      body: `${BOARD_STAND_DOWN_PREFIX}${BOARD_AUTOPILOT_MAX_ROUNDS} reviews asked for changes and the work has not passed. A person needs to look at this.`,
    });
    yield* markReview(reference, detail, "stopped");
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
    if (changes.length >= BOARD_AUTOPILOT_MAX_ROUNDS) {
      return yield* standDown(issue.reference, issue.detail);
    }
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
    // Only this review's verdict counts: a reviewer that posted none leaves the card as it is.
    const since = DateTime.formatIso(run.requestedAt);
    const reviews = reviewsOf(detail)
      .filter((review) => review.at >= since)
      .toSorted((a, b) => a.at.localeCompare(b.at));
    const latest = reviews.at(-1);
    // Only a card still waiting on this review is placed: one a person moved meanwhile stays,
    // and so does one a person approved while the review ran, which is shipping now.
    if (latest === undefined || detail.state.name !== BOARD_REVIEW_STATE) return;
    if ((yield* shipStateOf(reference)) !== null) return;
    const autopilot = yield* autopilotOf(reference);
    const { threads } = yield* threadIssues.linkedThreads(reference);
    const worker = threads.find(
      (thread) => thread.id !== reviewer.id && !isBoardReviewTitle(thread.title),
    );
    yield* markReview(reference, detail, latest.verdict === "approve" ? "passed" : null);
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
        // Shipping needs the checkout, not the conversation that filled it.
        freshContext: true,
        createdBy: "system",
        creationSource: "server",
      });
    }
    // A person may have approved it while this review ran: shipping wins over the review.
    if ((yield* shipStateOf(reference)) !== null) return;
    // Every round counts toward the limit, not only this review's. Out of rounds, the card stays
    // in review for a person, marked so the board shows it is waiting on them.
    const rounds = reviewsOf(detail).filter((review) => review.verdict === "changes").length;
    if (autopilot !== null && rounds >= BOARD_AUTOPILOT_MAX_ROUNDS) {
      return yield* standDown(reference, detail);
    }
    yield* issues.setState({ ...reference, state: "Todo" });
    if (autopilot === null) return;
    if (worker === undefined) return;
    yield* threadManagement.sendToThread({
      projectId: reviewer.projectId,
      commandId: CommandId.make(`board-fix:${run.id}`),
      threadId: worker.id,
      messageId: MessageId.make(`board-fix:${run.id}`),
      text: boardFixPrompt(key),
      attachments: [],
      mode: "queue",
      // Each call re-reads the whole conversation, and a long one is most of what a round
      // costs. The findings and the work notes on the issue say what this round needs.
      freshContext: true,
      createdBy: "system",
      creationSource: "server",
    });
  });

  /**
   * After a run on a thread that is shipping approved work: done is done, an agent watching its
   * pull request for checks is still shipping, and anything else stopped short. A stop is marked
   * with the agent's own account of why, so the board can show it and offer to try again.
   */
  const afterShip = Effect.fn("BoardFlowReactor.afterShip")(function* (
    thread: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
    reference: IssueRef,
  ) {
    const detail = yield* issues.detail({ ...reference, refresh: true });
    if (detail.state.category === "closed") return;
    // Merged but not marked done, by an agent that forgot to or before the sync caught up.
    if (mergedThisRound(thread, detail)) {
      return yield* issues.setState({ ...reference, state: "Done" });
    }
    const waiting = (thread.pullRequests ?? []).some(
      (link) => link.watch !== undefined && link.snapshot?.state === "open",
    );
    if (waiting && run.status === "completed") return;
    if ((yield* shipStateOf(reference)) === "blocked") return;
    const { messages } = yield* projections.getThreadRecords(thread.id, ["messages"], {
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
    yield* markShip(reference, detail, "blocked");
  });

  /** Links the board issues the run's message names, in the thread's own project. */
  const linkNamed = Effect.fn("BoardFlowReactor.linkNamed")(function* (
    thread: OrchestrationV2AppThread,
    messageId: MessageId,
  ) {
    const text = yield* messageText(thread.id, messageId);
    if (text.startsWith(BOARD_REVIEW_MESSAGE_PREFIX)) return;
    // Only what a thread opens with makes it the issue's: a key mentioned in passing does not.
    const keys = boardKeysIn(text.split("\n", 1)[0] ?? "");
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

  /** The issue a run ships, when the message that started it is a ship message. */
  const shippedBy = Effect.fn("BoardFlowReactor.shippedBy")(function* (
    thread: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
  ) {
    const text = yield* messageText(thread.id, run.userMessageId);
    if (!text.startsWith(BOARD_SHIP_MESSAGE_PREFIX)) return null;
    const key = boardKeysIn(text.split("\n", 1)[0] ?? "")[0];
    if (key === undefined) return null;
    const scope = yield* issues.projectScope(thread.projectId, { key });
    return scope.tracker === BOARD_TRACKER_KIND ? { ...scope, key } : null;
  });

  /** Notes on each board issue the thread is linked to that the thread worked on it. */
  const recordChats = Effect.fn("BoardFlowReactor.recordChats")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    if (!isBoardIssueTracker(boardTracker)) return;
    for (const link of boardLinks(thread)) {
      yield* boardTracker.recordChat({
        scope: link.scope,
        key: link.key,
        threadId: thread.id,
        title: thread.title,
      });
    }
  });

  /** A review is linked to nothing; its title names the issue whose activity it belongs on. */
  const recordReview = Effect.fn("BoardFlowReactor.recordReview")(function* (
    reviewer: OrchestrationV2AppThread,
  ) {
    if (!isBoardIssueTracker(boardTracker)) return;
    const key = boardKeysIn(reviewer.title.split(":", 1)[0] ?? "")[0];
    if (key === undefined) return;
    const scope = yield* issues.projectScope(reviewer.projectId, { key });
    if (scope.tracker !== BOARD_TRACKER_KIND) return;
    yield* boardTracker.recordChat({
      scope: scope.scope,
      key,
      threadId: reviewer.id,
      title: reviewer.title,
    });
  });

  /**
   * Settles the chats an issue used once it is done: every thread linked to it and every review
   * of it. An agent still running, such as the one that just shipped it, settles when its turn ends.
   */
  const settleFinished = Effect.fn("BoardFlowReactor.settleFinished")(function* (finished: {
    readonly scope: string;
    readonly key: string;
    readonly at: string;
  }) {
    const { threads } = yield* threadIssues.linkedThreads({
      tracker: BOARD_TRACKER_KIND,
      host: TrimmedNonEmptyString.make(BOARD_TRACKER_HOST),
      scope: TrimmedNonEmptyString.make(finished.scope),
      key: TrimmedNonEmptyString.make(finished.key),
    });
    const open = new Set(
      threads
        .filter((thread) => !thread.settled && thread.archivedAt === null)
        .map((thread) => thread.id),
    );
    // Reviews are not linked to the issue they review; their title names it.
    for (const projectId of new Set(threads.map((thread) => thread.projectId))) {
      for (const thread of yield* projections.listActiveThreads(projectId)) {
        if (!isBoardReviewTitle(thread.title)) continue;
        if (boardKeysIn(thread.title.split(":", 1)[0] ?? "")[0] !== finished.key) continue;
        if (thread.settledAt !== null || thread.settledOverride === "settled") continue;
        open.add(thread.id);
      }
    }
    for (const threadId of open) {
      yield* threadManagement
        .settleThread({
          threadId,
          commandId: CommandId.make(`board-settle:${finished.key}:${finished.at}:${threadId}`),
          byOwnAgent: true,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("settling a done issue's chat failed", { cause }),
          ),
        );
    }
  });

  // Threads whose run is under way. A run reports itself running many times over; only the first
  // moves anything, so a card somebody drags back mid-run stays where they put it.
  const working = new Set<ThreadId>();
  // A run can report its end more than once; each end is acted on once.
  const ended = new Set<string>();
  const firstEnd = (runId: string) => {
    if (ended.has(runId)) return false;
    ended.add(runId);
    if (ended.size > ENDED_RUNS_KEPT) ended.delete(ended.values().next().value!);
    return true;
  };

  const handle: BoardFlowReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.created") {
        if (event.payload.ordinal !== 1) return;
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null) return;
        if (isBoardReviewTitle(thread.title)) return yield* recordReview(thread);
        yield* linkNamed(thread, event.payload.userMessageId);
        return;
      }
      if (event.type === "run.updated") {
        const { status } = event.payload;
        if (status === "running") {
          if (working.has(event.threadId)) return;
          working.add(event.threadId);
          const thread = yield* projections.findThread(event.threadId);
          if (thread === null) return;
          // Marked when the ship run starts, not when it is queued behind other work, and on
          // the issue rather than in memory, so a restart mid-ship still knows.
          const shipping = yield* shippedBy(thread, event.payload);
          if (shipping !== null) {
            const detail = yield* issues.detail({ ...shipping, refresh: true });
            yield* markShip(shipping, detail, "pending");
            yield* stopReviewers(thread, shipping.key, event.payload.id);
          }
          yield* advance(thread, "working");
          return;
        }
        if (!isOver(status)) return;
        working.delete(event.threadId);
        if (!firstEnd(event.payload.id)) return;
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null) return;
        if (isBoardReviewTitle(thread.title)) {
          if (status === "completed") yield* afterReview(thread, event.payload);
          return;
        }
        const links = boardLinks(thread);
        if (links.length === 0) return;
        const work: Array<ThreadIssueLink> = [];
        for (const link of links) {
          if ((yield* shipStateOf(referenceOf(link))) === "pending") {
            yield* afterShip(thread, event.payload, referenceOf(link));
          } else work.push(link);
        }
        if (status !== "completed" || work.length === 0) return;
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
        for (const link of work) {
          if (moved.some((issue) => issue.reference.key === link.key)) continue;
          const reference = referenceOf(link);
          if ((yield* shipStateOf(reference)) !== null) continue;
          const detail = yield* issues.detail({ ...reference, refresh: true });
          if (detail.state.name !== BOARD_REVIEW_STATE) continue;
          if (reviewsOf(detail).some((review) => review.at >= since)) continue;
          yield* reviewOnAutopilot(thread, event.payload, { reference, detail });
        }
        return;
      }
      if (event.type === "thread.issue-synced") {
        yield* recordChats(event.payload);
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
        yield* closeMerged(event.payload);
      }
    },
    Effect.catchCause((cause) => Effect.logWarning("moving a board issue failed", { cause })),
  );

  const start: BoardFlowReactor["Service"]["start"] = Effect.fn("BoardFlowReactor.start")(
    function* () {
      // One thread's reactions run in order: a run's start must land before its finish.
      const reactions = yield* KeyedLock.makeRunner<ThreadId>();
      if (isBoardIssueTracker(boardTracker)) {
        yield* forkParked(
          Stream.runForEach(boardTracker.finished, (finished) =>
            settleFinished(finished).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("settling a done issue's chats failed", { cause }),
              ),
            ),
          ),
        );
        // People who follow a copied issue's own tracker see its card move there too.
        yield* forkParked(
          Stream.runForEach(boardTracker.moved, (move) =>
            mirrorMove(issues, boardTracker, move).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("showing a board move on the original issue failed", { cause }),
              ),
            ),
          ),
        );
      }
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
