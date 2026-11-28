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
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  BOARD_AUTOPILOT_MODES,
  BOARD_DEFAULT_STATE,
  BOARD_TRACKER_HOST,
  BOARD_TRACKER_KIND,
  BOARD_WORKFLOW,
  boardAutopilotOf,
  boardReviewPrompt,
  boardReviewTitle,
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
  LayersIcon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  Settings2Icon,
  SquareKanbanIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { msg, T, useGT } from "gt-react";
import { useEffect, useState } from "react";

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
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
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
import { boardCheckoutStatus, boardIssueRead } from "~/state/board";
import { buildThreadRouteParams } from "~/threadRoutes";
import { issueEnvironment, refreshIssueLists, useIssueList } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { BoardCard, BoardCardPreview } from "./BoardCard";
import { boardViewToRemember, rememberBoardView } from "./boardMemory";
import {
  BOARD_HAND_OFF_STORAGE_KEY,
  BoardHandOffSettings,
  DEFAULT_BOARD_HAND_OFF_SETTINGS,
  boardHandOffModelSelection,
  boardHandOffPrompt,
  boardHandOffTitle,
} from "./boardHandOff.logic";
import { BoardReviewDialog } from "./BoardReviewDialog";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { newMessageId, newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentServerConfigsAtom } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "~/types";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { BoardProjectPicker } from "./BoardProjectPicker";
import { BoardImportDialog } from "./BoardImportDialog";
import { BoardIssueDialog, type BoardIssueScope } from "./BoardIssueDialog";
import {
  boardCardId,
  boardColumnOf,
  boardColumns,
  boardCycles,
  boardEntries,
  boardImportCandidates,
  boardCopyFields,
  canBoardReview,
  boardLinkedThreads,
  boardVisibleColumns,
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
const AUTOPILOT_OFF = "off";
const WORKSPACE_PROJECT = "project";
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
  const checkoutStatus = useAtomCommand(boardCheckoutStatus, { reportFailure: false });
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
  const linkedThreads = boardLinkedThreads(threads, (thread) =>
    isThreadWorking(thread)
      ? "working"
      : thread.hasPendingApprovals || thread.hasPendingUserInput
        ? "needs-input"
        : "idle",
  );
  const linkedTo = (entry: EnvironmentIssueEntry) =>
    linkedThreads.get(boardLinkKey(entry.environmentId, entry));
  const openThread = (entry: EnvironmentIssueEntry) => {
    const lead = linkedTo(entry)?.lead;
    if (lead === undefined) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(lead.environmentId, lead.id)),
    });
  };

  const [moves, setMoves] = useState<ReadonlyMap<string, PendingMove>>(new Map());
  const [dragging, setDragging] = useState<string | null>(null);
  const [composing, setComposing] = useState<string | null>(null);
  const [opened, setOpened] = useState<EnvironmentIssueEntry | null>(null);
  const [importing, setImporting] = useState(false);
  const [editingReview, setEditingReview] = useState(false);
  const [handingOff, setHandingOff] = useState<ReadonlySet<string>>(new Set());
  const [handOff, setHandOff] = useLocalStorage(
    BOARD_HAND_OFF_STORAGE_KEY,
    DEFAULT_BOARD_HAND_OFF_SETTINGS,
    BoardHandOffSettings,
  );
  const closesPanel = handOff.closePanel ?? true;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const linkIssue = useAtomCommand(threadEnvironment.linkIssue, { reportFailure: false });
  const createIssue = useAtomCommand(issueEnvironment.create, { reportFailure: false });
  const isOpened = opened !== null;
  // Linear's key for a new issue; off while a dialog is up, where a letter is just a letter.
  const canCompose = scopes.length > 0 && composing === null && !importing && !editingReview;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window key listener for the board's own keys, which belong to no focused element
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A menu, dialog or field takes the key first.
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && isOpened) return setOpened(null);
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select") !== null);
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() === "c" && canCompose) {
        event.preventDefault();
        setComposing(BOARD_DEFAULT_STATE);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpened, canCompose]);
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
    field: "priority" | "cycle" | "autopilot",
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

  const openDraft = (entry: EnvironmentIssueEntry) =>
    void handleNewThread(scopeProjectRef(entry.environmentId, entry.projectId), {
      prompt: boardHandOffPrompt(entry),
    });

  /** What a background thread in the issue's project runs on, or null when nothing can run it. */
  const launchPlan = (entry: EnvironmentIssueEntry) => {
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === entry.environmentId && candidate.id === entry.projectId,
    );
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(entry.environmentId);
    const serverSettings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const providers = config?.providers ?? [];
    const projectSettings = resolveProjectSettings(serverSettings, entry.projectId, project);
    const modelSelection = boardHandOffModelSelection({
      preference: handOff.model,
      providers,
      projectDefault:
        projectSettings.settings.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(providers, serverSettings, entry.projectId),
    });
    return project === undefined || modelSelection === null
      ? null
      : {
          project,
          modelSelection,
          runtimeMode: projectSettings.settings.defaultRuntimeMode,
          worktree:
            (handOff.workspace ?? projectSettings.settings.defaultThreadEnvMode) === "worktree",
          startFromOrigin: projectSettings.settings.newWorktreesStartFromOrigin,
        };
  };

  /** Starts a thread in the issue's project folder without opening it. */
  const launch = async (
    entry: EnvironmentIssueEntry,
    plan: NonNullable<ReturnType<typeof launchPlan>>,
    message: { readonly title: string; readonly text: string },
    /** The checkout to work in, when the work is already somewhere: a reviewer joins it. */
    existing?: { readonly worktreePath: string | null; readonly branch: string | null },
  ) => {
    // A worktree is cut from the branch the project folder is on, as a new thread's would be.
    const checkout =
      existing === undefined && plan.worktree
        ? await checkoutStatus({
            environmentId: entry.environmentId,
            input: { cwd: plan.project.workspaceRoot },
          })
        : null;
    const baseBranch =
      checkout?._tag === "Success" && checkout.value.isRepo ? checkout.value.refName : null;
    const createdAt = new Date().toISOString();
    const threadId = newThreadId();
    const result = await startTurn({
      environmentId: entry.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: message.text,
          attachments: [],
        },
        modelSelection: plan.modelSelection,
        runtimeMode: plan.runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: entry.projectId,
            title: message.title,
            modelSelection: plan.modelSelection,
            runtimeMode: plan.runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: existing?.branch ?? baseBranch,
            worktreePath: existing?.worktreePath ?? null,
            createdAt,
          },
          // Without a repository there is nothing to cut one from: the folder itself is used.
          ...(baseBranch === null
            ? {}
            : {
                prepareWorktree: {
                  projectCwd: plan.project.workspaceRoot,
                  baseBranch,
                  requireWorktree: true,
                  ...(plan.startFromOrigin ? { startFromOrigin: true } : {}),
                },
                runSetupScript: true,
              }),
        },
        createdAt,
      },
    });
    return result._tag === "Failure" ? result : { _tag: "Success" as const, threadId };
  };

  /** Marks a card busy while a thread for it starts; false when one already is. */
  const hold = (cardId: string) => {
    if (handingOff.has(cardId)) return null;
    setHandingOff((current) => new Set(current).add(cardId));
    return () =>
      setHandingOff((current) => {
        const next = new Set(current);
        next.delete(cardId);
        return next;
      });
  };

  /** Starts an agent on the issue and stays on the board; the card moves as the agent works. */
  const startThread = async (picked: EnvironmentIssueEntry) => {
    if (!handOff.autoSend) return openDraft(picked);
    let entry = picked;
    const plan = launchPlan(picked);
    // Nothing to run it on from here: the draft's own picker says what is missing.
    if (plan === null) return openDraft(picked);
    const cardId = boardCardId(picked);
    const release = hold(cardId);
    if (release === null) return;
    const autopilot = handOff.autopilot ?? null;
    // Only a board issue has the columns an agent's work moves a card through, so another
    // tracker's issue is copied to the board first and the copy is what gets handed over.
    const boardScope = isBoardEntry(picked)
      ? undefined
      : scopes.find(
          (candidate) =>
            candidate.environmentId === picked.environmentId &&
            candidate.projectId === picked.projectId,
        );
    if (boardScope !== undefined) {
      const detail = await readIssue({
        environmentId: picked.environmentId,
        input: reference(picked),
      });
      const { environmentId: _environmentId, projectTitle: _projectTitle, ...board } = boardScope;
      const copy = boardCopyFields(picked, detail._tag === "Failure" ? "" : detail.value.body);
      const created =
        detail._tag === "Failure"
          ? detail
          : await createIssue({
              environmentId: picked.environmentId,
              input: {
                ...board,
                ...copy,
                labels: withBoardField(copy.labels, "autopilot", autopilot),
              },
            });
      if (created._tag === "Failure") {
        release();
        report(
          m(msg("The issue could not be copied to the board")),
          squashAtomCommandFailure(created),
        );
        return;
      }
      entry = { ...picked, ...board, host: board.host ?? BOARD_TRACKER_HOST, ...created.value };
      refreshIssueLists(picked.environmentId);
      // The panel follows the issue to its copy, unless starting was what closed it.
      if (!closesPanel && opened !== null && boardCardId(opened) === cardId) setOpened(entry);
    }
    // How far the board carries it afterwards rides on the issue, where the server reads it.
    if (entry === picked && isBoardEntry(picked) && boardAutopilotOf(picked.labels) !== autopilot) {
      await setField(picked, "autopilot", autopilot);
    }
    const copiedFrom = entry === picked ? undefined : picked.url;
    const result = await launch(entry, plan, {
      title: boardHandOffTitle(entry),
      text: boardHandOffPrompt({ ...entry, copiedFrom }),
    });
    release();
    if (result._tag === "Failure") {
      report(m(msg("The issue could not be handed to an agent")), squashAtomCommandFailure(result));
      return;
    }
    // Linked from here, where the issue is known exactly: the card shows the agent at once, and
    // an issue from another tracker has no key the server could find it by.
    void linkIssue({
      environmentId: entry.environmentId,
      input: {
        threadId: result.threadId,
        ...reference(entry),
        url: entry.url,
        displayKey: entry.displayKey,
        title: entry.title,
        source: "manual",
      },
    });
    toastManager.add({
      type: "success",
      title: gt("Handed {key} to an agent", { key: entry.displayKey }),
    });
    refreshIssueLists(entry.environmentId);
  };

  /**
   * Starts a reviewer on the issue: a thread of its own, which has seen none of the work's
   * conversation and so judges only what is in the repository. It answers as a comment.
   */
  const startReview = async (entry: EnvironmentIssueEntry) => {
    const plan = launchPlan(entry);
    if (plan === null) {
      report(
        m(msg("The review could not be started")),
        new Error(m(msg("No model is available in this project."))),
      );
      return;
    }
    const release = hold(boardCardId(entry));
    if (release === null) return;
    const worker = linkedTo(entry)?.lead;
    const result = await launch(
      entry,
      plan,
      {
        title: boardReviewTitle(entry),
        text: boardReviewPrompt(entry, handOff.reviewInstructions),
      },
      // Where the work is, or the project folder when no thread is known to have done it.
      { worktreePath: worker?.worktreePath ?? null, branch: worker?.branch ?? null },
    );
    release();
    if (result._tag === "Failure") {
      report(m(msg("The review could not be started")), squashAtomCommandFailure(result));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Reviewing {key}", { key: entry.displayKey }),
      description: gt("It comments on the issue, which goes back to Todo if changes are needed."),
    });
  };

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
      <div
        className={cn(
          "flex min-h-0 flex-1 gap-3 overflow-x-auto px-5 pb-5 [scrollbar-width:none] sm:px-6",
          // Room to scroll the last columns out from under the open issue.
          opened !== null && "pe-164 sm:pe-164",
        )}
      >
        {boardVisibleColumns(columns, dragging !== null).map((column) => (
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
                linkedThreads={linkedTo(entry)}
                onOpenThread={openThread}
                onMove={(target, state) => void move(target, state)}
                cycles={cycles}
                onOpen={setOpened}
                onPriority={(target, priority: BoardPriority | null) =>
                  void setField(target, "priority", priority)
                }
                onCycle={(target, cycle) => void setField(target, "cycle", cycle)}
                onStartThread={(target) => void startThread(target)}
                onReview={(target) => void startReview(target)}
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
    <SidebarInset className="relative h-dvh min-h-0 overflow-hidden overscroll-y-none">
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
        <div className="flex flex-wrap items-center gap-2 px-5 pt-6 pb-4 sm:px-6">
          {boardProjects.length > 1 ? (
            <BoardProjectPicker
              projects={boardProjects.map((project) => ({
                key: projectKey(project.environmentId, project.id),
                title: project.title,
              }))}
              value={chosenKey}
              onChange={(next) => {
                const project = boardProjects.find(
                  (candidate) => projectKey(candidate.environmentId, candidate.id) === next,
                );
                updateSearch({
                  boardEnvironmentId: project?.environmentId,
                  boardProjectId: project?.id,
                });
              }}
            />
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
                  <MenuRadioItem value={ALL_CYCLES} closeOnClick>
                    <T>All cycles</T>
                  </MenuRadioItem>
                  {[...new Set([...cycles, ...(search.cycle ? [search.cycle] : [])])].map(
                    (cycle) => (
                      <MenuRadioItem key={cycle} value={cycle} closeOnClick>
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
          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  aria-label={gt("Board settings")}
                  render={<Button size="icon" variant="outline" />}
                >
                  <Settings2Icon />
                </MenuTrigger>
              }
              label={gt("Board settings")}
            />
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Hand to agent</T>
                </MenuGroupLabel>
                <MenuCheckboxItem
                  checked={handOff.autoSend}
                  onCheckedChange={(autoSend) => setHandOff({ ...handOff, autoSend })}
                >
                  <T>Start right away and stay on the board</T>
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={closesPanel}
                  onCheckedChange={(closePanel) => setHandOff({ ...handOff, closePanel })}
                >
                  <T>Close the open issue after starting an agent or a review</T>
                </MenuCheckboxItem>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T>When the agent finishes</T>
                </MenuGroupLabel>
                <MenuRadioGroup
                  value={handOff.autopilot ?? AUTOPILOT_OFF}
                  onValueChange={(next) =>
                    setHandOff({
                      ...handOff,
                      autopilot: BOARD_AUTOPILOT_MODES.find((mode) => mode === next),
                    })
                  }
                >
                  <MenuRadioItem value={AUTOPILOT_OFF}>
                    <T>Wait for me in review</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="review">
                    <T>Review and fix until it passes, then wait for me</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="done">
                    <T>Review and fix until it passes, then mark it done</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Where the agent works</T>
                </MenuGroupLabel>
                <MenuRadioGroup
                  value={handOff.workspace ?? WORKSPACE_PROJECT}
                  onValueChange={(next) =>
                    setHandOff({
                      ...handOff,
                      workspace: next === "worktree" || next === "local" ? next : undefined,
                    })
                  }
                >
                  <MenuRadioItem value={WORKSPACE_PROJECT}>
                    <T>As the project's new threads do</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="worktree">
                    <T>A worktree of its own for each issue</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="local">
                    <T>The project folder</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T context="which AI model a handed-off issue runs on">Model</T>
                </MenuGroupLabel>
                <MenuRadioGroup
                  value={handOff.model}
                  onValueChange={(model) =>
                    setHandOff({ ...handOff, model: model === "project" ? "project" : "opus" })
                  }
                >
                  <MenuRadioItem value="opus">
                    {/* oxlint-disable-next-line t3code/no-untranslated-copy -- a model's product name */}
                    Claude Opus 5.5
                  </MenuRadioItem>
                  <MenuRadioItem value="project">
                    <T>The project's default model</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuItem onClick={() => setEditingReview(true)}>
                <ScanSearchIcon />
                <T>Edit the review instructions…</T>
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

      {editingReview ? (
        <BoardReviewDialog
          instructions={handOff.reviewInstructions}
          onSave={(reviewInstructions) => setHandOff({ ...handOff, reviewInstructions })}
          onClose={() => setEditingReview(false)}
        />
      ) : null}

      {importing ? (
        <BoardImportDialog
          candidates={importable}
          scopes={scopes}
          onClose={() => setImporting(false)}
        />
      ) : null}

      {opened === null ? null : (
        // Beside the board, not over it: the cards stay in reach, and another one swaps in.
        <aside
          aria-label={opened.displayKey}
          className="absolute inset-y-0 end-0 z-20 flex w-[min(92vw,40rem)] flex-col border-s bg-background shadow-xl [-webkit-app-region:no-drag] [&_*]:[scrollbar-width:none]"
        >
          <div className="flex h-(--workspace-topbar-height) min-h-(--workspace-topbar-height) shrink-0 items-center justify-end gap-1 px-3">
            {canBoardReview(opened) ? (
              <Button
                size="xs"
                variant="outline"
                disabled={handingOff.has(boardCardId(opened))}
                onClick={() => {
                  if (closesPanel) setOpened(null);
                  void startReview(opened);
                }}
              >
                <ScanSearchIcon aria-hidden />
                <T>Review with AI</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={handingOff.has(boardCardId(opened))}
              onClick={() => {
                // A draft opens the thread instead, which leaves the board anyway.
                if (closesPanel && handOff.autoSend) setOpened(null);
                void startThread(opened);
              }}
            >
              <BotIcon aria-hidden />
              <T>Hand to agent</T>
            </Button>
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt("Close", { $context: "button, closes the panel" })}
                  onClick={() => setOpened(null)}
                >
                  <XIcon />
                </Button>
              }
              label={gt("Close", { $context: "button, closes the panel" })}
            />
          </div>
          <div className="min-h-0 flex-1">
            <IssueDetailPanel
              key={boardCardId(opened)}
              environmentId={opened.environmentId}
              listEntry={opened}
              reference={reference(opened)}
            />
          </div>
        </aside>
      )}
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
