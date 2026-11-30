import { useDraggable } from "@dnd-kit/core";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import {
  BOARD_PRIORITIES,
  BOARD_WORKFLOW,
  boardAutopilotOf,
  boardReviewState,
  boardShipState,
  boardCycleOf,
  boardPriorityOf,
  isBoardFieldLabel,
  type BoardPriority,
  type IssueState,
} from "@t3tools/contracts";
import {
  ArrowRightIcon,
  CheckIcon,
  BotIcon,
  CircleAlertIcon,
  EllipsisIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  MinusIcon,
  RefreshCwIcon,
  RepeatIcon,
  ScanSearchIcon,
  ShieldCheckIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  TriangleAlertIcon,
  Undo2Icon,
  type LucideIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";

import {
  PullRequestActorAvatar,
  PullRequestLabelChip,
} from "../pullRequest/pullRequestPresentation";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { issueTrackerPresentation } from "../issue/issuePresentation";
import {
  boardCardId,
  boardColumnOf,
  canBoardReview,
  isBoardEntry,
  type BoardLinkedThreads,
} from "./board.logic";

export const BOARD_PRIORITY_PRESENTATION = {
  urgent: { label: msg("Urgent", { $context: "issue priority" }), Icon: CircleAlertIcon },
  high: { label: msg("High", { $context: "issue priority" }), Icon: SignalHighIcon },
  medium: { label: msg("Medium", { $context: "issue priority" }), Icon: SignalMediumIcon },
  low: { label: msg("Low", { $context: "issue priority" }), Icon: SignalLowIcon },
} as const satisfies Record<BoardPriority, { label: string; Icon: LucideIcon }>;

const NO_PRIORITY = "none";
const NO_CYCLE = "";

function BoardCardBody({
  entry,
  showProject,
  linkedThreads,
}: {
  entry: EnvironmentIssueEntry;
  showProject: boolean;
  linkedThreads: Pick<BoardLinkedThreads, "count" | "activity"> | undefined;
}) {
  const resolve = useMessages();
  const gt = useGT();
  const priority = boardPriorityOf(entry.labels);
  const cycle = boardCycleOf(entry.labels);
  const autopilot = boardAutopilotOf(entry.labels);
  const shipState = boardShipState(entry.labels);
  const shipBlocked = shipState === "blocked";
  // Only while it waits in review: the mark outlives the review once the card moves on.
  const reviewState =
    shipState === null && entry.state.name === "In Review" ? boardReviewState(entry.labels) : null;
  const tags = entry.labels.filter((label) => !isBoardFieldLabel(label.name));
  const presentation = priority === null ? null : BOARD_PRIORITY_PRESENTATION[priority];
  // Another tracker's card wears that tracker's mark where a board card shows its priority.
  const tracker = isBoardEntry(entry) ? null : issueTrackerPresentation(entry.tracker);
  const PriorityIcon = presentation?.Icon ?? MinusIcon;
  return (
    <>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {tracker === null ? (
          <PriorityIcon
            role="img"
            aria-label={
              presentation === null
                ? gt("No priority")
                : gt("{priority} priority", { priority: resolve(presentation.label) })
            }
            className={cn("size-3.5 shrink-0", priority === "urgent" && "text-destructive")}
          />
        ) : (
          <tracker.Icon
            role="img"
            aria-label={tracker.providerName}
            className="size-3.5 shrink-0"
          />
        )}
        <span className="truncate font-mono">{entry.displayKey}</span>
        {showProject ? <span className="truncate">· {entry.projectTitle}</span> : null}
      </span>
      <span className="line-clamp-3 text-sm text-foreground">{entry.title}</span>
      {reviewState === "stopped" ? (
        <Badge size="sm" variant="warning" className="self-start">
          <TriangleAlertIcon aria-hidden />
          <T context="the board's automatic review gave up on this issue and waits for a person">
            Autopilot stopped · needs you
          </T>
        </Badge>
      ) : null}
      {reviewState === "passed" ? (
        <Badge size="sm" variant="success" className="self-start">
          <ShieldCheckIcon aria-hidden />
          <T context="an AI review passed this work, and a person's review is next">
            AI approved · needs you
          </T>
        </Badge>
      ) : null}
      {shipState === "pending" ? (
        <Badge size="sm" variant="info" className="self-start">
          <LoaderCircleIcon aria-hidden />
          <T context="approved work on this issue is being pushed and merged">Shipping…</T>
        </Badge>
      ) : null}
      {shipBlocked ? (
        <Badge size="sm" variant="error" className="self-start">
          <TriangleAlertIcon aria-hidden />
          <T context="approved work on this issue could not be merged or pushed">
            Shipping stopped
          </T>
        </Badge>
      ) : null}
      {tags.length > 0 || cycle !== null || autopilot !== null ? (
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {autopilot === null ? null : (
            <Badge size="sm" variant="outline">
              <RepeatIcon aria-hidden />
              <span className="truncate">
                {autopilot === "done" ? (
                  <T context="an issue the board reviews, fixes and closes by itself">
                    Auto to done
                  </T>
                ) : (
                  <T context="an issue the board reviews and fixes by itself">Auto review</T>
                )}
              </span>
            </Badge>
          )}
          {cycle === null ? null : (
            <Badge size="sm" variant="outline">
              <RefreshCwIcon aria-hidden />
              <span className="truncate">{cycle}</span>
            </Badge>
          )}
          {tags.slice(0, 3).map((label) => (
            <PullRequestLabelChip key={label.name} label={label} />
          ))}
        </span>
      ) : null}
      {entry.assignees.length > 0 || entry.commentCount > 0 || linkedThreads !== undefined ? (
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {linkedThreads?.activity === "working" ? (
            <span className="inline-flex items-center gap-1 text-foreground">
              <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-primary" />
              <T context="an agent is working on this issue right now">Working</T>
            </span>
          ) : linkedThreads?.activity === "needs-input" ? (
            <span className="inline-flex items-center gap-1 text-warning-foreground">
              <span aria-hidden className="size-1.5 rounded-full bg-warning" />
              <T context="the agent on this issue is waiting for the person to answer or approve">
                Needs you
              </T>
            </span>
          ) : linkedThreads !== undefined ? (
            <span className="inline-flex items-center gap-0.5 tabular-nums">
              <MessagesSquareIcon role="img" aria-label={gt("Linked threads")} className="size-3" />
              {linkedThreads.count}
            </span>
          ) : null}
          {entry.commentCount > 0 ? (
            <span className="inline-flex items-center gap-0.5 tabular-nums">
              <MessageSquareIcon aria-hidden className="size-3" />
              {entry.commentCount}
            </span>
          ) : null}
          <span className="min-w-0 flex-1" />
          {entry.assignees.length > 0 ? (
            <span className="flex items-center -space-x-1">
              {entry.assignees.slice(0, 3).map((assignee) => (
                <PullRequestActorAvatar
                  key={assignee.login}
                  actor={assignee}
                  className="ring-1 ring-card"
                />
              ))}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

const CARD_CLASS =
  "flex w-full flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-left shadow-xs/5 outline-none";

/** The card as it follows the pointer: the same face, with none of the controls. */
export function BoardCardPreview({ entry }: { entry: EnvironmentIssueEntry }) {
  return (
    <div className={cn(CARD_CLASS, "cursor-grabbing shadow-lg")}>
      <BoardCardBody entry={entry} showProject={false} linkedThreads={undefined} />
    </div>
  );
}

function BoardCardImpl({
  entry,
  showProject,
  linkedThreads,
  cycles,
  canWrite,
  onOpen,
  onPriority,
  onCycle,
  onStartThread,
  onReview,
  onApprove,
  onRequestChanges,
  onOpenThread,
  onMove,
}: {
  entry: EnvironmentIssueEntry;
  /** Only when the board spans more than one project, where the key alone may not place it. */
  showProject: boolean;
  linkedThreads: Pick<BoardLinkedThreads, "count" | "activity"> | undefined;
  cycles: ReadonlyArray<string>;
  canWrite: boolean;
  onOpen: (entry: EnvironmentIssueEntry) => void;
  onPriority: (entry: EnvironmentIssueEntry, priority: BoardPriority | null) => void;
  onCycle: (entry: EnvironmentIssueEntry, cycle: string | null) => void;
  onStartThread: (entry: EnvironmentIssueEntry) => void;
  onReview: (entry: EnvironmentIssueEntry) => void;
  onApprove: (entry: EnvironmentIssueEntry) => void;
  onRequestChanges: (entry: EnvironmentIssueEntry) => void;
  onOpenThread: (entry: EnvironmentIssueEntry) => void;
  onMove: (entry: EnvironmentIssueEntry, column: IssueState) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: boardCardId(entry),
    disabled: !canWrite,
  });
  const priority = boardPriorityOf(entry.labels);
  const cycle = boardCycleOf(entry.labels);
  return (
    <div
      ref={setNodeRef}
      className={cn("group/board-card relative", isDragging && "opacity-40")}
      {...attributes}
      {...listeners}
    >
      <button
        type="button"
        onClick={() => onOpen(entry)}
        className={cn(
          CARD_CLASS,
          "hover:border-ring/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          canWrite && "cursor-grab",
        )}
      >
        <BoardCardBody entry={entry} showProject={showProject} linkedThreads={linkedThreads} />
      </button>
      <div className="absolute end-1.5 top-1.5 flex items-center gap-0.5 rounded-md bg-card opacity-0 group-focus-within/board-card:opacity-100 group-hover/board-card:opacity-100 has-[[data-popup-open]]:opacity-100">
        {linkedThreads === undefined ? null : (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Open the thread working on {key}", { key: entry.displayKey })}
                onClick={() => onOpenThread(entry)}
              >
                <MessagesSquareIcon />
              </Button>
            }
            label={gt("Open thread")}
          />
        )}
        {canBoardReview(entry) ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Review {key} with AI", { key: entry.displayKey })}
                onClick={() => onReview(entry)}
              >
                <ScanSearchIcon />
              </Button>
            }
            label={gt("Review with AI")}
          />
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Hand {key} to an agent", { key: entry.displayKey })}
              onClick={() => onStartThread(entry)}
            >
              <BotIcon />
            </Button>
          }
          label={gt("Hand to agent")}
        />
        <Menu>
          <MenuTrigger
            aria-label={gt("Actions for {key}", { key: entry.displayKey })}
            render={<Button size="icon-xs" variant="ghost" />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onStartThread(entry)}>
              <BotIcon />
              <T>Hand to agent</T>
            </MenuItem>
            {canBoardReview(entry) ? (
              <>
                <MenuItem onClick={() => onReview(entry)}>
                  <ScanSearchIcon />
                  <T>Review with AI</T>
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => onApprove(entry)}>
                  <CheckIcon />
                  <T context="menu item, accepts work that is in review">Approve</T>
                </MenuItem>
                <MenuItem onClick={() => onRequestChanges(entry)}>
                  <Undo2Icon />
                  <T>Request changes…</T>
                </MenuItem>
              </>
            ) : null}
            {linkedThreads === undefined ? null : (
              <MenuItem onClick={() => onOpenThread(entry)}>
                <MessagesSquareIcon />
                <T>Open thread</T>
              </MenuItem>
            )}
            {canWrite ? (
              <>
                <MenuSeparator />
                <MenuSub>
                  <MenuSubTrigger>
                    <ArrowRightIcon />
                    <T context="menu, moves an issue to another column">Move to</T>
                  </MenuSubTrigger>
                  <MenuSubPopup>
                    <MenuRadioGroup
                      value={boardColumnOf(entry)}
                      onValueChange={(next) => {
                        const column = BOARD_WORKFLOW.find((state) => state.name === next);
                        if (column !== undefined) onMove(entry, column);
                      }}
                    >
                      {BOARD_WORKFLOW.map((state) => (
                        <MenuRadioItem key={state.name} value={state.name} closeOnClick>
                          {state.name}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuSubPopup>
                </MenuSub>
              </>
            ) : null}
            {canWrite && isBoardEntry(entry) ? (
              <>
                <MenuSeparator />
                <MenuSub>
                  <MenuSubTrigger>
                    <SignalHighIcon />
                    <T context="issue field">Priority</T>
                  </MenuSubTrigger>
                  <MenuSubPopup>
                    <MenuRadioGroup
                      value={priority ?? NO_PRIORITY}
                      onValueChange={(next) =>
                        onPriority(
                          entry,
                          BOARD_PRIORITIES.find((candidate) => candidate === next) ?? null,
                        )
                      }
                    >
                      <MenuRadioItem value={NO_PRIORITY}>
                        <T>No priority</T>
                      </MenuRadioItem>
                      {BOARD_PRIORITIES.map((candidate) => (
                        <MenuRadioItem key={candidate} value={candidate}>
                          {resolve(BOARD_PRIORITY_PRESENTATION[candidate].label)}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuSubPopup>
                </MenuSub>
                {cycles.length > 0 ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <RefreshCwIcon />
                      <T context="issue field, a time-boxed sprint">Cycle</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      <MenuGroup>
                        <MenuGroupLabel>
                          <T>Move to cycle</T>
                        </MenuGroupLabel>
                        <MenuRadioGroup
                          value={cycle ?? NO_CYCLE}
                          onValueChange={(next) => onCycle(entry, next === NO_CYCLE ? null : next)}
                        >
                          <MenuRadioItem value={NO_CYCLE}>
                            <T>No cycle</T>
                          </MenuRadioItem>
                          {cycles.map((candidate) => (
                            <MenuRadioItem key={candidate} value={candidate}>
                              {candidate}
                            </MenuRadioItem>
                          ))}
                        </MenuRadioGroup>
                      </MenuGroup>
                    </MenuSubPopup>
                  </MenuSub>
                ) : null}
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}

export const BoardCard = memo(BoardCardImpl);
