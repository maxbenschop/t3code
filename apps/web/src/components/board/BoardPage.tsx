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
  BOARD_DEFAULT_STATE,
  BOARD_TRACKER_HOST,
  BOARD_TRACKER_KIND,
  BOARD_WORKFLOW,
  boardChangesComment,
  boardFixPrompt,
  boardReviewPrompt,
  boardReviewTitle,
  boardReviewState,
  boardShipState,
  boardShipPrompt,
  withBoardBlockers,
  withBoardField,
  type BoardPriority,
  type EnvironmentId,
  type IssueListInput,
  type IssueState,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ShieldCheckIcon,
  ArrowDownUpIcon,
  BanIcon,
  KeyboardIcon,
  ListIcon,
  BotIcon,
  CheckIcon,
  TriangleAlertIcon,
  WrenchIcon,
  DownloadIcon,
  LayersIcon,
  LoaderCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  Settings2Icon,
  Undo2Icon,
  SquareKanbanIcon,
} from "lucide-react";
import { msg, T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { issueTrackerPresentation } from "~/components/issue/issuePresentation";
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
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarInset } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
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
import { BoardColumnIcon, BoardList } from "./BoardList";
import { BoardShortcutsDialog } from "./BoardShortcutsDialog";
import { boardViewToRemember, rememberBoardView } from "./boardMemory";
import {
  BOARD_HAND_OFF_STORAGE_KEY,
  BoardHandOffSettings,
  DEFAULT_BOARD_HAND_OFF_SETTINGS,
  boardHandOffModelSelection,
  boardHandOffPrompt,
  boardAgentName,
  boardHandOffTitle,
  boardModelChoices,
  type BoardModelChoice,
} from "./boardHandOff.logic";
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
import {
  BOARD_PANEL_ROW_CLASS,
  BoardIssuePanel,
  closeBoardIssue,
  openBoardIssue,
  useBoardPanelOpen,
} from "./BoardIssuePanel";
import { BoardProjectPicker } from "./BoardProjectPicker";
import { BoardChangesDialog } from "./BoardChangesDialog";
import { BoardImportDialog } from "./BoardImportDialog";
import { BoardIssueDialog, type BoardIssueScope } from "./BoardIssueDialog";
import {
  boardCardId,
  boardColumnOf,
  boardColumns,
  boardCycles,
  boardEntries,
  boardWithLabelColors,
  boardImportCandidates,
  boardCopyFields,
  canBoardReview,
  boardActivitySignature,
  boardBlockerCandidates,
  boardKeyboardOrder,
  boardLinkedThreads,
  boardOpenBlockers,
  boardStepFocus,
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
const NO_MODELS: ReadonlyArray<BoardModelChoice> = [];
const BOARD_REREAD_DELAYS_MS = [800, 4000] as const;
const DONE_COLUMN = BOARD_WORKFLOW.find((state) => state.name === "Done")!;
const TODO_COLUMN = BOARD_WORKFLOW.find((state) => state.name === "Todo")!;
const ALL_CYCLES = "";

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

  const entries = boardWithLabelColors(
    boardEntries([open.answers, closed.answers], search.boardOnly !== true),
    [open.answers, closed.answers],
  );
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
  const panelOpen = useBoardPanelOpen();
  const [importing, setImporting] = useState(false);
  const [rejecting, setRejecting] = useState<EnvironmentIssueEntry | null>(null);
  const [showingShortcuts, setShowingShortcuts] = useState(false);
  // The card the keyboard is on, by card id; it is dropped when the card leaves the view.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [handingOff, setHandingOff] = useState<ReadonlySet<string>>(new Set());
  const [handOff] = useLocalStorage(
    BOARD_HAND_OFF_STORAGE_KEY,
    DEFAULT_BOARD_HAND_OFF_SETTINGS,
    BoardHandOffSettings,
  );
  const closesPanel = handOff.closePanel ?? true;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const linkIssue = useAtomCommand(threadEnvironment.linkIssue, { reportFailure: false });
  const createIssue = useAtomCommand(issueEnvironment.create, { reportFailure: false });
  const comment = useAtomCommand(issueEnvironment.comment, { reportFailure: false });
  // The server moves cards as agents start, stop and review, and says nothing to this page when
  // it does. Those moves follow a thread starting or stopping, which this page does hear of.
  const agentActivity =
    threads.length === 0 ? null : boardActivitySignature(threads, isThreadWorking);
  const liveEnvironments = capableEnvironments.map((environment) => environment.environmentId);
  const liveEnvironmentsKey = liveEnvironments.join("\u0000");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timers that reread the issue lists a moment after agent activity changes, once the server has placed the cards
  useEffect(() => {
    // Nothing to follow before any agent has run; the page's own first read covers that.
    if (agentActivity === null) return;
    const reread = () => {
      for (const environmentId of liveEnvironmentsKey.split("\u0000")) {
        if (environmentId !== "") refreshIssueLists(environmentId as EnvironmentId);
      }
    };
    // Twice: the first catches the move itself, the second what it set off, such as a reviewer.
    const timers = BOARD_REREAD_DELAYS_MS.map((delay) => window.setTimeout(reread, delay));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [agentActivity, liveEnvironmentsKey]);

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
    search.boardSort ?? "number",
  );

  const view = search.boardView ?? "board";
  const shownColumns = boardVisibleColumns(columns, dragging !== null);
  const keyOrder = boardKeyboardOrder(view === "list" ? columns : shownColumns);
  const focused = focusedId !== null && keyOrder.includes(focusedId) ? focusedId : null;
  const blockersOf = (entry: EnvironmentIssueEntry) => boardOpenBlockers(entry, entries);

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

  /** Replaces the issues this one waits on. */
  const setBlockers = async (entry: EnvironmentIssueEntry, keys: ReadonlyArray<string>) => {
    const result = await update({
      environmentId: entry.environmentId,
      input: {
        ...reference(entry),
        labels: withBoardBlockers(
          entry.labels.map((label) => label.name),
          keys,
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
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const modelChoices = new Map(
    [...serverConfigs].map(([environmentId, config]) => [
      environmentId,
      boardModelChoices(config.providers),
    ]),
  );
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
  const startThread = async (
    picked: EnvironmentIssueEntry,
    fromPanel = false,
    /** A model picked for this issue alone, over the board's usual one. */
    model?: ModelSelection,
  ) => {
    // Work that waits on another issue would build on something that is not there yet.
    const waitingOn = blockersOf(picked);
    if (waitingOn.length > 0) {
      toastManager.add({
        type: "info",
        title: gt("{key} is blocked", { key: picked.displayKey }),
        description: gt("It waits on {keys}. Finish those first, or take them off its blockers.", {
          keys: waitingOn.join(", "),
        }),
      });
      return;
    }
    // A model picked for one issue only means something when the board starts the agent itself.
    if (!handOff.autoSend && model === undefined) return openDraft(picked);
    let entry = picked;
    const usual = launchPlan(picked);
    const plan =
      usual === null || model === undefined ? usual : { ...usual, modelSelection: model };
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
                assignees: [boardAgentName(plan.modelSelection.model)],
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
      if (fromPanel) {
        closeBoardIssue(picked);
        if (!closesPanel) openBoardIssue(entry);
      }
    }
    // How far the board carries it afterwards rides on the issue, where the server reads it.
    if (entry === picked && isBoardEntry(picked)) {
      // The agent is the assignee, as whoever has an issue is; a reader sees who that is.
      await update({
        environmentId: picked.environmentId,
        input: {
          ...reference(picked),
          labels: withBoardField(
            picked.labels.map((label) => label.name),
            "autopilot",
            // Leaving it out would keep what is stored, so off is said outright.
            autopilot ?? "off",
          ),
          assignees: [boardAgentName(plan.modelSelection.model)],
        },
      });
    }
    const copiedFrom = entry === picked ? undefined : picked.url;
    // An issue that already has an agent goes back to it: it has the branch, the worktree and
    // every earlier round, and a second agent on the same issue would redo or undo its work.
    const told =
      entry === picked
        ? await tellWorker(entry, boardHandOffPrompt({ ...entry, copiedFrom }))
        : null;
    if (told !== null) {
      release();
      if (told._tag === "Failure") {
        report(m(msg("The agent could not be told")), squashAtomCommandFailure(told));
        return;
      }
      toastManager.add({
        type: "success",
        title: gt("Handed {key} back to its agent", { key: entry.displayKey }),
      });
      refreshIssueLists(entry.environmentId);
      return;
    }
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

  /** Sends a message to the thread that did the issue's work, behind anything it is doing. */
  const tellWorker = async (entry: EnvironmentIssueEntry, text: string) => {
    const worker = linkedTo(entry)?.lead;
    if (worker === undefined) return null;
    return startTurn({
      environmentId: worker.environmentId,
      input: {
        threadId: worker.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: worker.runtimeMode,
        interactionMode: worker.interactionMode,
        dispatchMode: "queue",
        // A new session: the message says what it needs, and the old conversation is most of
        // what a round would otherwise cost.
        freshContext: true,
        createdAt: new Date().toISOString(),
      },
    });
  };

  /**
   * A person accepts work in review. The agent that did it commits, merges and closes the
   * issue; work no thread is known to have done is simply closed.
   */
  const approve = async (entry: EnvironmentIssueEntry) => {
    const release = hold(boardCardId(entry));
    if (release === null) return;
    const told = await tellWorker(entry, boardShipPrompt(entry.displayKey));
    release();
    if (told === null) return move(entry, DONE_COLUMN);
    if (told._tag === "Failure") {
      report(m(msg("The approval could not be sent")), squashAtomCommandFailure(told));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Approved {key}", { key: entry.displayKey }),
      description: gt("Its agent is merging it, and marks it done when that is through."),
    });
  };

  /** Sends approved work whose shipping stopped back to its agent, to fix the cause and ship. */
  const retryShip = async (entry: EnvironmentIssueEntry) => {
    const release = hold(boardCardId(entry));
    if (release === null) return;
    const told = await tellWorker(entry, boardShipPrompt(entry.displayKey, { retry: true }));
    release();
    if (told === null) {
      toastManager.add({
        type: "info",
        title: gt("No agent thread is linked to {key}", { key: entry.displayKey }),
        description: gt("Hand it to an agent to finish shipping it, or mark it done."),
      });
      return;
    }
    if (told._tag === "Failure") {
      report(m(msg("The agent could not be told")), squashAtomCommandFailure(told));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Fixing and shipping {key}", { key: entry.displayKey }),
      description: gt("Its agent fixes what stopped the merge, then ships it."),
    });
  };

  /** A person shipped it themselves, or no longer needs it shipped: the mark goes with it. */
  const markShipped = async (entry: EnvironmentIssueEntry) => {
    const cleared = await update({
      environmentId: entry.environmentId,
      input: {
        ...reference(entry),
        labels: withBoardField(
          entry.labels.map((label) => label.name),
          "ship",
          "off",
        ),
      },
    });
    if (cleared._tag === "Failure") {
      report(m(msg("The issue could not be updated")), squashAtomCommandFailure(cleared));
      return;
    }
    await move(entry, DONE_COLUMN);
  };

  /** A person sends work in review back, with what is wrong as a comment on the issue. */
  const requestChanges = async (entry: EnvironmentIssueEntry, note: string) => {
    const commented = await comment({
      environmentId: entry.environmentId,
      input: { ...reference(entry), body: boardChangesComment(note) },
    });
    if (commented._tag === "Failure") {
      report(m(msg("The changes could not be requested")), squashAtomCommandFailure(commented));
      return;
    }
    await move(entry, TODO_COLUMN);
    const told = await tellWorker(entry, boardFixPrompt(entry.displayKey));
    if (told?._tag === "Failure") {
      report(m(msg("The agent could not be told")), squashAtomCommandFailure(told));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Changes requested on {key}", { key: entry.displayKey }),
      ...(told === null ? {} : { description: gt("Its agent is fixing it.") }),
    });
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
        text: boardReviewPrompt(entry),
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

  // Linear's keys; off while a dialog is up, where a letter is just a letter.
  const dialogOpen = composing !== null || importing || rejecting !== null || showingShortcuts;
  const onBoardKey = useEffectEvent((event: KeyboardEvent) => {
    // A menu, dialog or field takes the key first.
    if (event.defaultPrevented || dialogOpen) return;
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("input, textarea, select") !== null);
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    const entry = focused === null ? undefined : entryById.get(focused);
    const key = event.key;
    const act = (action: () => void) => {
      event.preventDefault();
      action();
    };
    if (key === "?") return act(() => setShowingShortcuts(true));
    if (key === "/") {
      return act(() =>
        document.querySelector<HTMLInputElement>("[data-board-search] input")?.focus(),
      );
    }
    switch (key.toLowerCase()) {
      case "c":
        if (scopes.length > 0) act(() => setComposing(BOARD_DEFAULT_STATE));
        return;
      case "j":
        return act(() => setFocusedId(boardStepFocus(keyOrder, focused, 1)));
      case "k":
        return act(() => setFocusedId(boardStepFocus(keyOrder, focused, -1)));
      case "v":
        return act(() => updateSearch({ boardView: view === "list" ? undefined : "list" }));
      case "escape":
        if (focused !== null) act(() => setFocusedId(null));
        return;
      case "enter":
        if (entry !== undefined) act(() => openBoardIssue(entry));
        return;
      case "a":
        if (entry !== undefined) act(() => void startThread(entry));
        return;
    }
    const column = /^[1-9]$/.test(key) ? BOARD_WORKFLOW[Number(key) - 1] : undefined;
    if (column !== undefined && entry !== undefined) act(() => void move(entry, column));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window key listener for the board's own keys, which belong to no focused element
  useEffect(() => {
    window.addEventListener("keydown", onBoardKey);
    return () => window.removeEventListener("keydown", onBoardKey);
  }, []);

  const noneAnswered = open.answers.length === 0;
  const hasBoard = open.answers.some(([, answer]) =>
    answer.trackers.some((tracker) => tracker.tracker === BOARD_TRACKER_KIND),
  );
  const draggingEntry = dragging === null ? undefined : entryById.get(dragging);
  const chosenKey =
    chosenProject === null
      ? ALL_PROJECTS
      : projectKey(chosenProject.environmentId, chosenProject.projectId);

  /** What a card or list row needs, the same in either layout. */
  const cardProps = (entry: EnvironmentIssueEntry) => ({
    entry,
    showProject: chosenProject === null && scopes.length > 1,
    linkedThreads: linkedTo(entry),
    blockers: blockersOf(entry),
    blockerOptions: isBoardEntry(entry) ? boardBlockerCandidates(entry, entries) : [],
    focused: focused === boardCardId(entry),
    cycles,
    onOpenThread: openThread,
    onMove: (target: EnvironmentIssueEntry, state: IssueState) => void move(target, state),
    onOpen: (target: EnvironmentIssueEntry) => {
      setFocusedId(boardCardId(target));
      openBoardIssue(target);
    },
    onPriority: (target: EnvironmentIssueEntry, priority: BoardPriority | null) =>
      void setField(target, "priority", priority),
    onCycle: (target: EnvironmentIssueEntry, cycle: string | null) =>
      void setField(target, "cycle", cycle),
    onBlockers: (target: EnvironmentIssueEntry, keys: ReadonlyArray<string>) =>
      void setBlockers(target, keys),
    onStartThread: (target: EnvironmentIssueEntry) => void startThread(target),
    models: modelChoices.get(entry.environmentId) ?? NO_MODELS,
    onStartThreadWith: (target: EnvironmentIssueEntry, model: BoardModelChoice) =>
      void startThread(target, false, model.selection),
    onReview: (target: EnvironmentIssueEntry) => void startReview(target),
    onApprove: (target: EnvironmentIssueEntry) => void approve(target),
    onRequestChanges: setRejecting,
  });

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
  ) : view === "list" ? (
    <BoardList columns={columns} rowProps={cardProps} />
  ) : (
    <DndContext
      sensors={sensors}
      onDragStart={(event) => setDragging(String(event.active.id))}
      onDragCancel={() => setDragging(null)}
      onDragEnd={onDragEnd}
    >
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-5 pb-5 [scrollbar-width:none] sm:px-6">
        {shownColumns.map((column) => (
          <BoardColumnView
            key={column.state.name}
            state={column.state}
            count={column.cards.length}
            onAdd={scopes.length > 0 ? () => setComposing(column.state.name) : null}
          >
            {column.cards.map((entry) => (
              <BoardCardSlot key={boardCardId(entry)} {...cardProps(entry)} />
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
      <div className={cn("relative flex min-h-0 flex-1", BOARD_PANEL_ROW_CLASS)}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={!panelOpen}
            className="relative bg-background"
          >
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
            <div data-board-search className="min-w-48 flex-1 sm:max-w-sm">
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
                <MenuTrigger
                  aria-label={gt("Filter by cycle")}
                  render={<Button variant="outline" />}
                >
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
            <Menu>
              <MenuTrigger aria-label={gt("Sort the board")} render={<Button variant="outline" />}>
                <ArrowDownUpIcon aria-hidden />
                <span className="truncate">
                  {search.boardSort === "priority"
                    ? gt("Priority", { $context: "sort order, most pressing first" })
                    : search.boardSort === "updated"
                      ? gt("Recently updated")
                      : gt("Number", { $context: "sort order, lowest issue number first" })}
                </span>
              </MenuTrigger>
              <MenuPopup align="start">
                <MenuRadioGroup
                  value={search.boardSort ?? "number"}
                  onValueChange={(next) =>
                    updateSearch({
                      boardSort: next === "priority" || next === "updated" ? next : undefined,
                    })
                  }
                >
                  <MenuRadioItem value="number" closeOnClick>
                    <T context="sort order, lowest issue number first">Number, lowest first</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="priority" closeOnClick>
                    <T context="sort order, most pressing first">Priority</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="updated" closeOnClick>
                    <T>Recently updated</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
            <ToggleGroup
              aria-label={gt("Board layout")}
              value={[view]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "board" || value === "list") {
                  updateSearch({ boardView: value === "list" ? "list" : undefined });
                }
              }}
            >
              <Toggle value="board" aria-label={gt("Board layout: columns")}>
                <SquareKanbanIcon aria-hidden />
                <T context="layout, issues as kanban columns">Board</T>
              </Toggle>
              <Toggle value="list" aria-label={gt("Board layout: list")}>
                <ListIcon aria-hidden />
                <T context="layout, issues as rows">List</T>
              </Toggle>
            </ToggleGroup>
            <div className="min-w-0 flex-1" />
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={gt("Keyboard shortcuts")}
                  onClick={() => setShowingShortcuts(true)}
                >
                  <KeyboardIcon />
                </Button>
              }
              label={gt("Keyboard shortcuts (?)")}
            />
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
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={gt("Board settings")}
                  onClick={() => void navigate({ to: "/settings/board" })}
                >
                  <Settings2Icon />
                </Button>
              }
              label={gt("Board settings")}
            />
            <Button
              size="icon"
              variant="outline"
              aria-label={gt("Refresh the board")}
              onClick={refresh}
              disabled={isPending}
            >
              <RefreshIcon size="md" refreshing={isPending} />
            </Button>
            <Button
              disabled={scopes.length === 0}
              onClick={() => setComposing(BOARD_DEFAULT_STATE)}
            >
              <PlusIcon aria-hidden />
              <T>New issue</T>
            </Button>
          </div>
          {body}
        </div>
        <BoardIssuePanel
          entries={entries}
          renderActions={(issue) => (
            <>
              {canBoardReview(issue) && boardShipState(issue.labels) === "pending" ? (
                <>
                  <p className="flex w-full items-center gap-1.5 pb-1 text-xs text-info-foreground">
                    <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0" />
                    <T>
                      Approved. Its agent is shipping it: pushing, waiting for checks and merging.
                    </T>
                  </p>
                  <Button size="xs" variant="outline" onClick={() => void markShipped(issue)}>
                    <CheckIcon aria-hidden />
                    <T context="button, closes approved work whose shipping stopped">Mark done</T>
                  </Button>
                </>
              ) : canBoardReview(issue) && boardShipState(issue.labels) === "blocked" ? (
                <>
                  <p className="flex w-full items-center gap-1.5 pb-1 text-xs text-destructive-foreground">
                    <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                    <T>Shipping stopped. Its agent says why in the activity below.</T>
                  </p>
                  <Button
                    size="xs"
                    disabled={handingOff.has(boardCardId(issue))}
                    onClick={() => void retryShip(issue)}
                  >
                    <WrenchIcon aria-hidden />
                    <T context="button, has the agent fix what stopped the merge and ship again">
                      Fix and ship
                    </T>
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => void markShipped(issue)}>
                    <CheckIcon aria-hidden />
                    <T context="button, closes approved work whose shipping stopped">Mark done</T>
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => setRejecting(issue)}>
                    <Undo2Icon aria-hidden />
                    <T>Request changes</T>
                  </Button>
                </>
              ) : canBoardReview(issue) ? (
                <>
                  {boardReviewState(issue.labels) === "stopped" ? (
                    <p className="flex w-full items-center gap-1.5 pb-1 text-xs text-warning-foreground">
                      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                      <T>
                        Autopilot stopped after the last allowed review asked for changes. Its
                        latest fixes are not reviewed yet: review them with AI, approve, or request
                        changes.
                      </T>
                    </p>
                  ) : null}
                  {boardReviewState(issue.labels) === "passed" ? (
                    <p className="flex w-full items-center gap-1.5 pb-1 text-xs text-success-foreground">
                      <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0" />
                      <T>The AI review passed. Yours is next: approve it or request changes.</T>
                    </p>
                  ) : null}
                  <Button
                    size="xs"
                    disabled={handingOff.has(boardCardId(issue))}
                    onClick={() => {
                      if (closesPanel) closeBoardIssue(issue);
                      void approve(issue);
                    }}
                  >
                    <CheckIcon aria-hidden />
                    <T context="button, accepts work that is in review">Approve</T>
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => setRejecting(issue)}>
                    <Undo2Icon aria-hidden />
                    <T>Request changes</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={handingOff.has(boardCardId(issue))}
                    onClick={() => {
                      if (closesPanel) closeBoardIssue(issue);
                      void startReview(issue);
                    }}
                  >
                    <ScanSearchIcon aria-hidden />
                    <T>Review with AI</T>
                  </Button>
                </>
              ) : null}
              {canBoardReview(issue) || blockersOf(issue).length === 0 ? null : (
                <p className="flex w-full items-center gap-1.5 pb-1 text-xs text-warning-foreground">
                  <BanIcon aria-hidden className="size-3.5 shrink-0" />
                  {gt("Blocked by {keys}. Hand it to an agent once those are done.", {
                    keys: blockersOf(issue).join(", "),
                  })}
                </p>
              )}
              {canBoardReview(issue) ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={handingOff.has(boardCardId(issue)) || blockersOf(issue).length > 0}
                  onClick={() => {
                    // A draft opens the thread instead, which leaves the board anyway.
                    if (closesPanel && handOff.autoSend) closeBoardIssue(issue);
                    void startThread(issue, true);
                  }}
                >
                  <BotIcon aria-hidden />
                  <T>Hand to agent</T>
                </Button>
              )}
            </>
          )}
        />
      </div>

      {composing === null ? null : (
        <BoardIssueDialog
          scopes={scopes}
          state={composing}
          cycle={search.cycle ?? null}
          onClose={() => setComposing(null)}
        />
      )}

      {rejecting === null ? null : (
        <BoardChangesDialog
          issueKey={rejecting.displayKey}
          hasAgent={linkedTo(rejecting) !== undefined}
          onSubmit={(note) => {
            if (closesPanel) closeBoardIssue(rejecting);
            void requestChanges(rejecting, note);
          }}
          onClose={() => setRejecting(null)}
        />
      )}

      {showingShortcuts ? (
        <BoardShortcutsDialog onClose={() => setShowingShortcuts(false)} />
      ) : null}

      {importing ? (
        <BoardImportDialog
          candidates={importable}
          scopes={scopes}
          onClose={() => setImporting(false)}
        />
      ) : null}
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
        <BoardColumnIcon state={state} />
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
