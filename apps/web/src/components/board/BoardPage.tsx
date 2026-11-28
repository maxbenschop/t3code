import { useAtomValue } from "@effect/atom-react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  BOARD_DEFAULT_STATE,
  BOARD_TRACKER_HOST,
  BOARD_TRACKER_KIND,
  BOARD_WORKFLOW,
  withBoardField,
  type BoardPriority,
  type EnvironmentId,
  type IssueListInput,
  type IssueState,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  BotIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  CircleIcon,
  DownloadIcon,
  FolderIcon,
  LayersIcon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareKanbanIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { msg, T, useGT } from "gt-react";
import { useState } from "react";

import { IssueDetailPanel } from "~/components/issue/IssueDetailPanel";
import {
  issueStatePresentation,
  issueTrackerPresentation,
} from "~/components/issue/issuePresentation";
import { readableFailure } from "~/components/pullRequest/pullRequestDetail.logic";
import { PullRequestListGhost } from "~/components/pullRequest/PullRequestGhosts";
import { PullRequestSearchInput } from "~/components/pullRequest/PullRequestListFilters";
import { PullRequestsUnavailableState } from "~/components/pullRequest/PullRequestsUnavailableState";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useProjects, useThreadShells } from "~/state/entities";
import { useEnvironments, useIssuesSupported } from "~/state/environments";
import { boardIssueRead } from "~/state/board";
import { issueEnvironment, refreshIssueLists, useIssueList } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { BoardCard, BoardCardPreview } from "./BoardCard";
import { boardViewToRemember, rememberBoardView } from "./boardMemory";
import { BoardImportDialog } from "./BoardImportDialog";
import { BoardIssueDialog, type BoardIssueScope } from "./BoardIssueDialog";
import {
  boardCardId,
  boardColumnOf,
  boardColumns,
  boardCycles,
  boardEntries,
  boardImportCandidates,
  boardLinkedThreads,
  boardLinkKey,
  boardMoveTarget,
  boardScopes,
  isBoardEntry,
  type BoardSearch,
} from "./board.logic";

const OPEN_LIMIT = 200;
/** Finished work piles up for ever; the board keeps the most recently closed. */
const CLOSED_LIMIT = 50;
const ALL_PROJECTS = "";
const ALL_CYCLES = "";

/** The open columns each get a mark of their own; closed ones keep the issue pages' marks. */
const OPEN_COLUMN_ICONS: Partial<Record<string, LucideIcon>> = {
  Backlog: CircleDashedIcon,
  Todo: CircleIcon,
  "In Progress": LoaderCircleIcon,
  "In Review": CircleDotDashedIcon,
};

const projectKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
  `${environmentId}\u0000${projectId}`;

interface PendingMove {
  readonly state: string;
  /** The card's `updatedAt` when it was dropped: a newer listing has the real state. */
  readonly since: string;
}

export function BoardPage() {
  const gt = useGT();
  const navigate = useNavigate({ from: "/board" });
  const search = useSearch({ from: "/_chat/board" });
  const { environments } = useEnvironments();
  const projects = useProjects();
  const threads = useThreadShells();
  const issuesSupported = useIssuesSupported();
  const handleNewThread = useNewThreadHandler();
  const setState = useAtomCommand(issueEnvironment.setState, { reportFailure: false });
  const readIssue = useAtomCommand(boardIssueRead, { reportFailure: false });
  const update = useAtomCommand(issueEnvironment.update, { reportFailure: false });

  const capableEnvironments = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.issues === true,
  );
  const chosenProject =
    search.boardEnvironmentId !== undefined && search.boardProjectId !== undefined
      ? { environmentId: search.boardEnvironmentId, projectId: search.boardProjectId }
      : null;
  const targetsFor = (input: IssueListInput) =>
    capableEnvironments
      .filter(
        (environment) =>
          chosenProject === null || environment.environmentId === chosenProject.environmentId,
      )
      .map((environment) => ({
        environmentId: environment.environmentId,
        input: chosenProject === null ? input : { ...input, projectId: chosenProject.projectId },
      }));
  // Without a host the listing also reads each project's other trackers, such as GitHub.
  const host = search.boardOnly ? { host: BOARD_TRACKER_HOST } : {};
  const openTargets = targetsFor({ state: "open", ...host, limit: OPEN_LIMIT });
  const closedTargets = targetsFor({ state: "closed", ...host, limit: CLOSED_LIMIT });
  const open = useIssueList(openTargets);
  const closed = useIssueList(closedTargets);
  const isPending = open.isPending || closed.isPending;
  const refresh = () => {
    open.refresh();
    closed.refresh();
  };
  useLiveRefresh(
    () => {
      if (!open.isPending) open.reload();
      if (!closed.isPending) closed.reload();
    },
    { key: JSON.stringify(openTargets) },
  );

  const entries = boardEntries([open.answers, closed.answers], search.boardOnly !== true);
  const importable = boardImportCandidates(entries);
  const projectTitles = new Map(
    projects.map((project) => [projectKey(project.environmentId, project.id), project.title]),
  );
  const scopes: ReadonlyArray<BoardIssueScope> = boardScopes(open.answers).map((scope) => ({
    ...scope,
    projectTitle:
      projectTitles.get(projectKey(scope.environmentId, scope.projectId)) ?? scope.scope,
  }));
  const boardProjects = projects.filter((project) =>
    capableEnvironments.some((e) => e.environmentId === project.environmentId),
  );
  const cycles = boardCycles(entries);
  const linkedThreads = boardLinkedThreads(threads, isThreadWorking);

  const [moves, setMoves] = useState<ReadonlyMap<string, PendingMove>>(new Map());
  const [dragging, setDragging] = useState<string | null>(null);
  const [composing, setComposing] = useState<string | null>(null);
  const [opened, setOpened] = useState<EnvironmentIssueEntry | null>(null);
  const [importing, setImporting] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const entryById = new Map(entries.map((entry) => [boardCardId(entry), entry]));
  const activeMoves = new Map(
    [...moves].flatMap(([id, move]) =>
      entryById.get(id)?.updatedAt === move.since ? [[id, move.state] as const] : [],
    ),
  );
  const columns = boardColumns(
    entries,
    { query: search.q ?? "", cycle: search.cycle ?? null },
    activeMoves,
  );

  const updateSearch = (patch: Partial<BoardSearch>) => {
    const merged = { ...search, ...patch };
    rememberBoardView(merged);
    void navigate({
      search: { ...boardViewToRemember(merged), ...(merged.q ? { q: merged.q } : {}) },
    });
  };

  const reference = ({ projectId, tracker, host, scope, key }: EnvironmentIssueEntry) => ({
    projectId,
    tracker,
    host,
    scope,
    key,
  });

  const report = (title: string, failure: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: readableFailure(failure, m(msg("The board refused it."))),
    });

  /** The tracker's own name for a column: the column's, on the board; asked of any other. */
  const stateFor = async (entry: EnvironmentIssueEntry, column: IssueState) => {
    if (isBoardEntry(entry)) return column.name;
    const detail = await readIssue({
      environmentId: entry.environmentId,
      input: reference(entry),
    });
    if (detail._tag === "Failure") {
      report(m(msg("The issue could not be moved")), squashAtomCommandFailure(detail));
      return null;
    }
    const target = boardMoveTarget(detail.value.states, detail.value.state, column);
    if (target === null) {
      toastManager.add({
        type: "info",
        title: gt("{tracker} has no {column} state", {
          tracker: issueTrackerPresentation(entry.tracker).providerName,
          column: column.name,
        }),
        description: gt("Import the issue to the board to move it through every column."),
      });
    }
    return target;
  };

  const move = async (entry: EnvironmentIssueEntry, column: IssueState) => {
    const id = boardCardId(entry);
    if ((activeMoves.get(id) ?? boardColumnOf(entry)) === column.name) return;
    setMoves((current) => new Map(current).set(id, { state: column.name, since: entry.updatedAt }));
    const forget = () =>
      setMoves((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    const state = await stateFor(entry, column);
    if (state === null) return forget();
    const result = await setState({
      environmentId: entry.environmentId,
      input: { ...reference(entry), state },
    });
    if (result._tag === "Failure") {
      forget();
      report(m(msg("The issue could not be moved")), squashAtomCommandFailure(result));
      return;
    }
    refreshIssueLists(entry.environmentId);
  };

  const setField = async (
    entry: EnvironmentIssueEntry,
    field: "priority" | "cycle",
    value: string | null,
  ) => {
    const result = await update({
      environmentId: entry.environmentId,
      input: {
        ...reference(entry),
        labels: withBoardField(
          entry.labels.map((label) => label.name),
          field,
          value,
        ),
      },
    });
    if (result._tag === "Failure") {
      report(m(msg("The issue could not be updated")), squashAtomCommandFailure(result));
      return;
    }
    refreshIssueLists(entry.environmentId);
  };

  const startThread = (entry: EnvironmentIssueEntry) =>
    void handleNewThread(scopeProjectRef(entry.environmentId, entry.projectId), {
      // Sent to an agent, so it stays English like the tool name it cites. Naming the key is what
      // links the issue to the thread; the server moves the card from there.
      prompt: `Work on ${entry.displayKey}: ${entry.title}\n\nRead it with read_issue (key ${entry.displayKey}) first.`,
    });

  const onDragEnd = (event: DragEndEvent) => {
    setDragging(null);
    const entry = entryById.get(String(event.active.id));
    if (entry === undefined || event.over === null) return;
    const column = BOARD_WORKFLOW.find((state) => state.name === String(event.over?.id));
    if (column !== undefined) void move(entry, column);
  };

  const noneAnswered = open.answers.length === 0;
  const hasBoard = open.answers.some(([, answer]) =>
    answer.trackers.some((tracker) => tracker.tracker === BOARD_TRACKER_KIND),
  );
  const draggingEntry = dragging === null ? undefined : entryById.get(dragging);
  const chosenKey =
    chosenProject === null
      ? ALL_PROJECTS
      : projectKey(chosenProject.environmentId, chosenProject.projectId);
  const chosenTitle = projectTitles.get(chosenKey);

  const body = !issuesSupported ? (
    <PullRequestsUnavailableState
      title={gt("Board unavailable")}
      error={gt("Update this environment's T3 Code server to use the board.")}
    />
  ) : noneAnswered && isPending ? (
    <PullRequestListGhost />
  ) : noneAnswered && open.error ? (
    <PullRequestsUnavailableState error={open.error} onRetry={open.retry} refreshing={isPending} />
  ) : !hasBoard ? (
    <Empty>
      <EmptyMedia variant="icon">
        <SquareKanbanIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>No board here yet</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Add a project to get its board, on a T3 Code server that has boards.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <DndContext
      sensors={sensors}
      onDragStart={(event) => setDragging(String(event.active.id))}
      onDragCancel={() => setDragging(null)}
      onDragEnd={onDragEnd}
    >
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-5 pb-5 [scrollbar-width:none] sm:px-6">
        {columns.map((column) => (
          <BoardColumnView
            key={column.state.name}
            state={column.state}
            count={column.cards.length}
            onAdd={scopes.length > 0 ? () => setComposing(column.state.name) : null}
          >
            {column.cards.map((entry) => (
              <BoardCardSlot
                key={boardCardId(entry)}
                entry={entry}
                showProject={chosenProject === null && scopes.length > 1}
                linkedThreads={linkedThreads.get(boardLinkKey(entry.environmentId, entry))}
                cycles={cycles}
                onOpen={setOpened}
                onPriority={(target, priority: BoardPriority | null) =>
                  void setField(target, "priority", priority)
                }
                onCycle={(target, cycle) => void setField(target, "cycle", cycle)}
                onStartThread={startThread}
              />
            ))}
          </BoardColumnView>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {draggingEntry === undefined ? null : <BoardCardPreview entry={draggingEntry} />}
      </DragOverlay>
    </DndContext>
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt("Board breadcrumb")}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page title, kanban board of issues">Board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <div className="flex flex-wrap items-center gap-2 px-5 pt-2 pb-4 sm:px-6">
          {boardProjects.length > 1 ? (
            <Menu>
              <MenuTrigger
                aria-label={gt("Filter by project")}
                render={<Button variant="outline" />}
              >
                {chosenProject === null ? <LayersIcon aria-hidden /> : <FolderIcon aria-hidden />}
                <span className="truncate">{chosenTitle ?? gt("All projects")}</span>
              </MenuTrigger>
              <MenuPopup align="start">
                <MenuRadioGroup
                  value={chosenKey}
                  onValueChange={(next) => {
                    const project = boardProjects.find(
                      (candidate) => projectKey(candidate.environmentId, candidate.id) === next,
                    );
                    updateSearch({
                      boardEnvironmentId: project?.environmentId,
                      boardProjectId: project?.id,
                    });
                  }}
                >
                  <MenuRadioItem value={ALL_PROJECTS}>
                    <T>All projects</T>
                  </MenuRadioItem>
                  {boardProjects.map((project) => (
                    <MenuRadioItem
                      key={projectKey(project.environmentId, project.id)}
                      value={projectKey(project.environmentId, project.id)}
                    >
                      <span className="truncate">{project.title}</span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          ) : null}
          <div className="min-w-48 flex-1 sm:max-w-sm">
            <PullRequestSearchInput
              value={search.q ?? ""}
              label={gt("Search the board")}
              placeholder={gt("Search the board")}
              onChange={(q) => updateSearch({ q: q || undefined })}
              onSubmit={(q) => updateSearch({ q: q || undefined })}
            />
          </div>
          {cycles.length > 0 || search.cycle !== undefined ? (
            <Menu>
              <MenuTrigger aria-label={gt("Filter by cycle")} render={<Button variant="outline" />}>
                <RefreshCwIcon aria-hidden />
                <span className="truncate">{search.cycle ?? gt("All cycles")}</span>
              </MenuTrigger>
              <MenuPopup align="start">
                <MenuRadioGroup
                  value={search.cycle ?? ALL_CYCLES}
                  onValueChange={(next) =>
                    updateSearch({ cycle: next === ALL_CYCLES ? undefined : String(next) })
                  }
                >
                  <MenuRadioItem value={ALL_CYCLES}>
                    <T>All cycles</T>
                  </MenuRadioItem>
                  {[...new Set([...cycles, ...(search.cycle ? [search.cycle] : [])])].map(
                    (cycle) => (
                      <MenuRadioItem key={cycle} value={cycle}>
                        {cycle}
                      </MenuRadioItem>
                    ),
                  )}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          ) : null}
          <div className="min-w-0 flex-1" />
          <Menu>
            <MenuTrigger aria-label={gt("Board sources")} render={<Button variant="outline" />}>
              <LayersIcon aria-hidden />
              <T context="button, chooses which trackers the board shows">Sources</T>
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuCheckboxItem
                checked={search.boardOnly !== true}
                onCheckedChange={(checked) =>
                  updateSearch({ boardOnly: checked ? undefined : true })
                }
              >
                <T>Show issues from other trackers</T>
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuItem
                disabled={importable.length === 0 || scopes.length === 0}
                onClick={() => setImporting(true)}
              >
                <DownloadIcon />
                {gt(
                  "{count, plural, =0 {Nothing to import} one {Import {count} issue to the board…} other {Import {count} issues to the board…}}",
                  { count: importable.length },
                )}
              </MenuItem>
            </MenuPopup>
          </Menu>
          <Button
            size="icon"
            variant="outline"
            aria-label={gt("Refresh the board")}
            onClick={refresh}
            disabled={isPending}
          >
            <RefreshIcon size="md" refreshing={isPending} />
          </Button>
          <Button disabled={scopes.length === 0} onClick={() => setComposing(BOARD_DEFAULT_STATE)}>
            <PlusIcon aria-hidden />
            <T>New issue</T>
          </Button>
        </div>
        {body}
      </div>

      {composing === null ? null : (
        <BoardIssueDialog
          scopes={scopes}
          state={composing}
          cycle={search.cycle ?? null}
          onClose={() => setComposing(null)}
        />
      )}

      {importing ? (
        <BoardImportDialog
          candidates={importable}
          scopes={scopes}
          onClose={() => setImporting(false)}
        />
      ) : null}

      <Sheet
        open={opened !== null}
        onOpenChange={(next) => {
          if (!next) setOpened(null);
        }}
      >
        <SheetPopup side="right" showCloseButton={false} className="w-[min(92vw,44rem)] max-w-none">
          <SheetHeader className="sr-only">
            <SheetTitle>{opened?.displayKey ?? gt("Issue")}</SheetTitle>
          </SheetHeader>
          {opened === null ? null : (
            // The panel is built for the page background and for a tab bar above it, so the
            // sheet supplies both: its sticky section headers would otherwise show as bands.
            <div className="flex min-h-0 flex-1 flex-col bg-background [&_*]:[scrollbar-width:none]">
              <div className="flex h-10 shrink-0 items-center justify-end gap-1 px-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const entry = opened;
                    setOpened(null);
                    startThread(entry);
                  }}
                >
                  <BotIcon aria-hidden />
                  <T>Hand to agent</T>
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("Close", { $context: "button, closes the panel" })}
                  onClick={() => setOpened(null)}
                >
                  <XIcon />
                </Button>
              </div>
              <div className="min-h-0 flex-1">
                <IssueDetailPanel
                  key={boardCardId(opened)}
                  environmentId={opened.environmentId}
                  listEntry={opened}
                  reference={reference(opened)}
                />
              </div>
            </div>
          )}
        </SheetPopup>
      </Sheet>
    </SidebarInset>
  );
}

/** Reads the card's own environment's permission, since a board can span several. */
function BoardCardSlot(
  props: Omit<Parameters<typeof BoardCard>[0], "canWrite"> & {
    readonly entry: EnvironmentIssueEntry;
  },
) {
  const canWrite = useAtomValue(
    issueEnvironment.setState.permissionAtom(props.entry.environmentId),
  );
  return <BoardCard {...props} canWrite={canWrite} />;
}

function BoardColumnView({
  state,
  count,
  onAdd,
  children,
}: {
  state: IssueState;
  count: number;
  /** Null where no project can take a new issue. */
  onAdd: (() => void) | null;
  children: React.ReactNode;
}) {
  const gt = useGT();
  const { setNodeRef, isOver } = useDroppable({ id: state.name });
  const presentation = issueStatePresentation(state);
  const StateIcon = OPEN_COLUMN_ICONS[state.name] ?? presentation.Icon;
  return (
    <section
      ref={setNodeRef}
      aria-label={state.name}
      className={cn(
        "flex min-h-0 w-72 shrink-0 flex-col rounded-xl border border-transparent bg-muted/40",
        isOver && "border-ring/40 bg-muted/70",
      )}
    >
      <h2 className="flex items-center gap-1.5 px-3 pt-2.5 pb-1.5 text-xs font-medium text-muted-foreground">
        <StateIcon
          aria-hidden
          className={cn(
            "size-3.5",
            state.name === "Backlog" || state.name === "Todo"
              ? "text-muted-foreground"
              : presentation.toneClassName,
          )}
        />
        <span className="truncate text-foreground">{state.name}</span>
        <span className="tabular-nums">{count}</span>
        <span className="min-w-0 flex-1" />
        {onAdd === null ? null : (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("New issue in {state}", { state: state.name })}
            onClick={onAdd}
          >
            <PlusIcon />
          </Button>
        )}
      </h2>
      <div className="flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2 [scrollbar-width:none]">
        {children}
      </div>
    </section>
  );
}
