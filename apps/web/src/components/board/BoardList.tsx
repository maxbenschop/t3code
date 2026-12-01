import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { boardCycleOf, boardPriorityOf, type IssueState } from "@t3tools/contracts";
import {
  CircleDashedIcon,
  CircleDotDashedIcon,
  CircleIcon,
  LoaderCircleIcon,
  MinusIcon,
  RefreshCwIcon,
  type LucideIcon,
} from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { issueStatePresentation, issueTrackerPresentation } from "../issue/issuePresentation";
import { PullRequestActorAvatar } from "../pullRequest/pullRequestPresentation";
import { Badge } from "../ui/badge";
import { cn } from "~/lib/utils";
import { issueEnvironment } from "~/state/issues";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import {
  BOARD_PRIORITY_PRESENTATION,
  BoardCardActions,
  BoardStatusBadges,
  type BoardCardActionProps,
} from "./BoardCard";
import {
  boardCardId,
  isBoardEntry,
  type BoardColumn,
  type BoardLinkedThreads,
} from "./board.logic";

/** The open columns each get a mark of their own; closed ones keep the issue pages' marks. */
const OPEN_COLUMN_ICONS: Partial<Record<string, LucideIcon>> = {
  Backlog: CircleDashedIcon,
  Todo: CircleIcon,
  "In Progress": LoaderCircleIcon,
  "In Review": CircleDotDashedIcon,
};

/** A column's mark, the same on the board and in the list. */
export function BoardColumnIcon({ state }: { state: IssueState }) {
  const presentation = issueStatePresentation(state);
  const StateIcon = OPEN_COLUMN_ICONS[state.name] ?? presentation.Icon;
  return (
    <StateIcon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        state.name === "Backlog" || state.name === "Todo"
          ? "text-muted-foreground"
          : presentation.toneClassName,
      )}
    />
  );
}

export interface BoardListRowProps extends Omit<BoardCardActionProps, "canWrite"> {
  showProject: boolean;
  blockers: ReadonlyArray<string>;
  focused: boolean;
  onOpen: (entry: EnvironmentIssueEntry) => void;
}

/** The board as rows, a section per column: more issues in view than the columns hold. */
export function BoardList({
  columns,
  rowProps,
}: {
  columns: ReadonlyArray<BoardColumn>;
  rowProps: (entry: EnvironmentIssueEntry) => BoardListRowProps;
}) {
  const gt = useGT();
  const shown = columns.filter((column) => column.cards.length > 0);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 [scrollbar-width:none] sm:px-6">
      {shown.length === 0 ? (
        <p className="px-1 py-6 text-sm text-muted-foreground">
          <T>No issues match.</T>
        </p>
      ) : null}
      {shown.map((column) => (
        <section key={column.state.name} aria-label={column.state.name} className="pb-3">
          <h2 className="sticky top-0 z-10 flex items-center gap-1.5 rounded-lg bg-muted/60 px-3 py-1.5 text-xs font-medium text-muted-foreground backdrop-blur">
            <BoardColumnIcon state={column.state} />
            <span className="truncate text-foreground">{column.state.name}</span>
            <span className="tabular-nums">{column.cards.length}</span>
          </h2>
          <ul aria-label={gt("{state} issues", { state: column.state.name })} className="pt-1">
            {column.cards.map((entry) => (
              <li key={boardCardId(entry)}>
                <BoardListRow {...rowProps(entry)} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function BoardListRow({ showProject, blockers, focused, onOpen, ...actions }: BoardListRowProps) {
  const gt = useGT();
  const resolve = useMessages();
  const { entry, linkedThreads } = actions;
  // Read per row, since a board can span environments with different permissions.
  const canWrite = useAtomValue(issueEnvironment.setState.permissionAtom(entry.environmentId));
  const priority = boardPriorityOf(entry.labels);
  const cycle = boardCycleOf(entry.labels);
  const presentation = priority === null ? null : BOARD_PRIORITY_PRESENTATION[priority];
  const tracker = isBoardEntry(entry) ? null : issueTrackerPresentation(entry.tracker);
  const PriorityIcon = presentation?.Icon ?? MinusIcon;
  const ref = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the row the keyboard moved to in view
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  return (
    <div
      className={cn(
        "group/board-card flex items-center gap-2 rounded-lg border border-transparent pe-1.5 hover:bg-muted/40",
        focused && "border-ring/60 bg-muted/40",
      )}
    >
      <button
        ref={ref}
        type="button"
        data-board-focused={focused || undefined}
        onClick={() => onOpen(entry)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {tracker === null ? (
          <PriorityIcon
            role="img"
            aria-label={
              presentation === null
                ? gt("No priority")
                : gt("{priority} priority", { priority: resolve(presentation.label) })
            }
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground",
              priority === "urgent" && "text-destructive",
            )}
          />
        ) : (
          <tracker.Icon
            role="img"
            aria-label={tracker.providerName}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        )}
        <span className="w-16 shrink-0 truncate font-mono text-xs text-muted-foreground">
          {entry.displayKey}
        </span>
        <span className="min-w-0 truncate text-foreground">{entry.title}</span>
        <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden">
          <BoardStatusBadges entry={entry} blockers={blockers} />
        </span>
        <span className="min-w-0 flex-1" />
        {showProject ? (
          <span className="hidden truncate text-xs text-muted-foreground md:inline">
            {entry.projectTitle}
          </span>
        ) : null}
        {cycle === null ? null : (
          <Badge size="sm" variant="outline" className="hidden shrink-0 md:inline-flex">
            <RefreshCwIcon aria-hidden />
            {cycle}
          </Badge>
        )}
        <BoardListActivity linkedThreads={linkedThreads} />
        {entry.assignees.length > 0 ? (
          <span className="flex shrink-0 items-center -space-x-1">
            {entry.assignees.slice(0, 2).map((assignee) => (
              <PullRequestActorAvatar
                key={assignee.login}
                actor={assignee}
                className="ring-1 ring-background"
              />
            ))}
          </span>
        ) : null}
        <span className="hidden w-20 shrink-0 text-end text-xs text-muted-foreground tabular-nums sm:inline">
          {formatRelativeTimeLabel(entry.updatedAt, undefined, resolve)}
        </span>
      </button>
      <BoardCardActions {...actions} canWrite={canWrite} className="shrink-0" />
    </div>
  );
}

function BoardListActivity({
  linkedThreads,
}: {
  linkedThreads: Pick<BoardLinkedThreads, "count" | "activity"> | undefined;
}) {
  if (linkedThreads?.activity === "working") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-foreground">
        <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-primary" />
        <T context="an agent is working on this issue right now">Working</T>
      </span>
    );
  }
  if (linkedThreads?.activity === "needs-input") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-warning-foreground">
        <span aria-hidden className="size-1.5 rounded-full bg-warning" />
        <T context="the agent on this issue is waiting for the person to answer or approve">
          Needs you
        </T>
      </span>
    );
  }
  return null;
}
