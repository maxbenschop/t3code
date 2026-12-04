import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import {
  boardInternalLabelKind,
  EnvironmentId,
  ThreadId,
  type IssueTrackerKind,
  type ProjectId,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, type ReactNode } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { IssueDetailPanel } from "~/components/issue/IssueDetailPanel";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { PullRequestMarkdownPanelContext } from "~/components/pullRequest/PullRequestMarkdown";
import { RightPanelTabs } from "~/components/RightPanelTabs";
import { isElectron } from "~/env";
import { resolveShortcutCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { usePanelAnimationSettings, usePanelPresence } from "~/panelAnimations";
import {
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  type IssueSurface,
  type RightPanelSurface,
} from "~/rightPanelStore";
import { primaryServerKeybindingsAtom } from "~/state/server";

/** The board's own panel, with a fixed sentinel ref as the issues and pull-request pages have. */
const BOARD_PANEL_REF = scopeThreadRef(
  EnvironmentId.make("board-panel"),
  ThreadId.make("board-panel"),
);

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_RECORD = {} as const;
const EMPTY_MAP = new Map<string, string>();

function getShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

const shows = (surface: RightPanelSurface, entry: EnvironmentIssueEntry): boolean =>
  surface.kind === "issue" &&
  surface.projectId === entry.projectId &&
  surface.tracker === entry.tracker &&
  surface.scope.toLowerCase() === entry.scope.toLowerCase() &&
  surface.key === entry.key &&
  (surface.environmentId === undefined || surface.environmentId === entry.environmentId);

/**
 * Goes on the panel's row, never a wrapper: the panel caps its width by its parent's, and a
 * `display: contents` wrapper measures zero. Outlines the tabs, since a lone pill reads as a label.
 */
export const BOARD_PANEL_ROW_CLASS =
  "[&_[data-active-tab]]:border [&_[data-active-tab]]:border-border [&_[data-active-tab=true]]:border-ring/50 [&_[data-active-tab=true]]:shadow-xs/5 [&_[data-right-panel-tabbar]]:border-b";

/** Opens an issue as a tab of the board's panel, beside any already open. */
export function openBoardIssue(entry: EnvironmentIssueEntry): void {
  const { environmentId, projectId, tracker, host, scope, key, url } = entry;
  useRightPanelStore
    .getState()
    .openIssue(BOARD_PANEL_REF, { environmentId, projectId, tracker, host, scope, key, url });
}

/** Closes the issue's tab, and the panel with its last one. */
export function closeBoardIssue(entry: EnvironmentIssueEntry): void {
  const store = useRightPanelStore.getState();
  const { surfaces } = selectThreadRightPanelState(store.byThreadKey, BOARD_PANEL_REF);
  for (const surface of surfaces) {
    if (shows(surface, entry)) store.closeSurface(BOARD_PANEL_REF, surface.id);
  }
}

/** Whether the board's panel is taking part of the page. */
export function useBoardPanelOpen(): boolean {
  return useRightPanelStore(
    (state) =>
      selectThreadRightPanelState(state.byThreadKey, BOARD_PANEL_REF).isOpen &&
      selectSelectedRightPanelSurface(state.byThreadKey, BOARD_PANEL_REF) !== null,
  );
}

/**
 * The board's issue view: the app's own right panel, so issues open as tabs, the panel resizes
 * and the board beside it stays in reach. `renderActions` draws the board's buttons for the issue.
 */
export function BoardIssuePanel({
  entries,
  renderActions,
}: {
  entries: ReadonlyArray<EnvironmentIssueEntry>;
  renderActions: (entry: EnvironmentIssueEntry) => ReactNode;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const panelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, BOARD_PANEL_REF),
  );
  const selected = useRightPanelStore((state) =>
    selectSelectedRightPanelSurface(state.byThreadKey, BOARD_PANEL_REF),
  );
  const panelSurface =
    selected?.kind === "issue" || selected?.kind === "pull-request" ? selected : null;
  const { active: animated, durationMs } = usePanelAnimationSettings();
  const presenceValue = { activeSurface: panelSurface, surfaces: panelState.surfaces };
  const presence = usePanelPresence(
    panelState.isOpen && panelSurface !== null,
    presenceValue,
    animated,
    BOARD_PANEL_REF.threadId,
    durationMs,
  );
  const rendered = presence.value?.activeSurface ?? null;

  const closeSurface = (surface: RightPanelSurface) =>
    useRightPanelStore.getState().closeSurface(BOARD_PANEL_REF, surface.id);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen() || panelSurface === null) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: { ...getShortcutContext(), rightPanelOpen: panelState.isOpen },
    });
    if (command === "rightPanel.close" && !panelState.isOpen) return;
    if (command !== "rightPanel.toggle" && command !== "rightPanel.close") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const store = useRightPanelStore.getState();
    if (command === "rightPanel.close") closeSurface(panelSurface);
    else if (panelState.isOpen) store.close(BOARD_PANEL_REF);
    else store.show(BOARD_PANEL_REF);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the document right panel shortcut
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!presence.present || rendered === null) return null;
  const environmentId =
    (rendered.environmentId as EnvironmentId | undefined) ?? entries[0]?.environmentId ?? null;
  if (environmentId === null) return null;
  const entry =
    rendered.kind === "issue"
      ? (entries.find(
          (candidate) => candidate.environmentId === environmentId && shows(rendered, candidate),
        ) ?? null)
      : null;
  const issue = rendered.kind === "issue" ? (rendered as IssueSurface) : null;

  return (
    <RightPanelTabs
      mode="inline"
      open={panelState.isOpen}
      keybindings={keybindings}
      getShortcutContext={getShortcutContext}
      widthStorageKey="t3code:board-panel-width"
      defaultWidth={typeof window === "undefined" ? 640 : Math.floor(window.innerWidth / 2.5)}
      surfaces={presence.value?.surfaces ?? []}
      environmentId={environmentId}
      activeSurfaceId={rendered.id}
      pendingSurfaceIds={EMPTY_SET}
      previewSessions={EMPTY_RECORD}
      desktopByTabId={EMPTY_RECORD}
      terminalLabelsById={EMPTY_MAP}
      onActivate={(surface) =>
        useRightPanelStore.getState().activateSurface(BOARD_PANEL_REF, surface.id)
      }
      onCloseSurface={closeSurface}
      onCloseSelectedSurfaces={(surfaces) =>
        useRightPanelStore.getState().closeSurfaces(
          BOARD_PANEL_REF,
          surfaces.map((surface) => surface.id),
        )
      }
      onCloseOtherSurfaces={(surface) =>
        useRightPanelStore.getState().closeOtherSurfaces(BOARD_PANEL_REF, surface.id)
      }
      onCloseSurfacesToRight={(surface) =>
        useRightPanelStore.getState().closeSurfacesToRight(BOARD_PANEL_REF, surface.id)
      }
      onCloseAllSurfaces={() => useRightPanelStore.getState().closeAllSurfaces(BOARD_PANEL_REF)}
      onMoveSurfaces={(surfaceIds, targetId) =>
        useRightPanelStore.getState().moveSurfaces(BOARD_PANEL_REF, surfaceIds, targetId)
      }
      onCopyFilePath={() => undefined}
      onAddBrowser={() => undefined}
      onAddBrowserInProfile={() => undefined}
      onAddTerminal={() => undefined}
      onAddDiff={() => undefined}
      onAddFiles={() => undefined}
      onAddPullRequest={() => undefined}
      onAddPullRequests={() => undefined}
      onAddDevice={() => undefined}
      browserAvailable={false}
      terminalAvailable={false}
      diffAvailable={false}
      filesAvailable={false}
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      deviceAvailable={false}
    >
      <PullRequestMarkdownPanelContext value={BOARD_PANEL_REF}>
        {issue !== null ? (
          <div className="flex h-full min-h-0 flex-col">
            {entry === null ? null : (
              <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-4 py-1.5">
                {renderActions(entry)}
              </div>
            )}
            <div className="min-h-0 flex-1">
              <IssueDetailPanel
                key={`${environmentId}:${issue.id}`}
                environmentId={environmentId}
                listEntry={
                  entry === null
                    ? null
                    : {
                        ...entry,
                        // The issue's own view leaves the board's bookkeeping out, and so does its stand-in.
                        labels: entry.labels.filter(
                          (label) => boardInternalLabelKind(label.name) === null,
                        ),
                      }
                }
                reference={{
                  projectId: issue.projectId as ProjectId,
                  tracker: issue.tracker as IssueTrackerKind,
                  ...(issue.host ? { host: issue.host } : {}),
                  scope: issue.scope,
                  key: issue.key,
                }}
                onSelectPullRequest={(reference) =>
                  useRightPanelStore.getState().openPullRequest(BOARD_PANEL_REF, {
                    projectId: reference.projectId,
                    repository: reference.repository,
                    number: reference.number,
                    ...(reference.host === undefined ? {} : { host: reference.host }),
                    environmentId,
                  })
                }
                onSelectIssue={({ host, ...reference }) =>
                  useRightPanelStore.getState().openIssue(BOARD_PANEL_REF, {
                    ...reference,
                    ...(host === undefined ? {} : { host }),
                    environmentId,
                  })
                }
              />
            </div>
          </div>
        ) : rendered.kind === "pull-request" ? (
          <PullRequestDetailPanel
            key={rendered.id}
            getShortcutContext={getShortcutContext}
            shortcutsEnabled={panelSurface?.id === rendered.id}
            environmentId={environmentId}
            reference={{
              projectId: rendered.projectId as ProjectId,
              repository: rendered.repository,
              number: rendered.number,
              ...(rendered.host ? { host: rendered.host } : {}),
            }}
          />
        ) : null}
      </PullRequestMarkdownPanelContext>
    </RightPanelTabs>
  );
}
