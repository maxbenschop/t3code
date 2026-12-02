import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import {
  BOARD_DEFAULT_STATE,
  BOARD_REVIEW_STATE,
  BOARD_PRIORITIES,
  BOARD_TRACKER_KIND,
  BOARD_WORKFLOW,
  boardBlockersOf,
  boardCycleOf,
  boardImportLabel,
  isBoardMirrorLabel,
  boardPriorityOf,
  threadIssueKeyOf,
  type EnvironmentId,
  type IssueListResult,
  type IssueScopeRef,
  type IssueState,
  type ProjectId,
  type ThreadIssueKey,
} from "@t3tools/contracts";

export interface BoardColumn {
  readonly state: IssueState;
  readonly cards: ReadonlyArray<EnvironmentIssueEntry>;
}

export interface BoardFilter {
  readonly query: string;
  /** Null shows every cycle. */
  readonly cycle: string | null;
}

/** One card across the page: the same issue read through two environments is two cards. */
export function boardCardId(entry: EnvironmentIssueEntry): string {
  return `${entry.environmentId}\u0000${issueEntryKey(entry)}`;
}

/**
 * Every issue the environments answered with, open and closed listings laid together. An issue
 * of another tracker that was imported is left out: its copy on the board stands for it.
 */
export function boardEntries(
  listings: ReadonlyArray<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>,
  includeOutside: boolean,
): ReadonlyArray<EnvironmentIssueEntry> {
  const byId = new Map<string, EnvironmentIssueEntry>();
  for (const answers of listings) {
    for (const [environmentId, answer] of answers) {
      for (const entry of answer.entries) {
        const card = { ...entry, environmentId };
        byId.set(boardCardId(card), card);
      }
    }
  }
  const all = [...byId.values()];
  const own = all.filter(isBoardEntry);
  if (!includeOutside) return own;
  const imported = new Set(
    own.flatMap((entry) => entry.labels.map((label) => projectLabelKey(entry, label.name))),
  );
  return all.filter(
    (entry) =>
      isBoardEntry(entry) || !imported.has(projectLabelKey(entry, boardImportLabel(entry))),
  );
}

/** A board issue whose work is waiting to be looked at. */
export function canBoardReview(entry: Pick<EnvironmentIssueEntry, "tracker" | "state">): boolean {
  return isBoardEntry(entry) && entry.state.name === BOARD_REVIEW_STATE;
}

export function isBoardEntry(entry: Pick<EnvironmentIssueEntry, "tracker">): boolean {
  return entry.tracker === BOARD_TRACKER_KIND;
}

const projectLabelKey = (entry: EnvironmentIssueEntry, label: string) =>
  `${entry.environmentId}\u0000${entry.projectId}\u0000${label}`;

/** The open issues of other trackers that have no copy on their project's board yet. */
export function boardImportCandidates(
  entries: ReadonlyArray<EnvironmentIssueEntry>,
): ReadonlyArray<EnvironmentIssueEntry> {
  return entries.filter((entry) => !isBoardEntry(entry) && entry.state.category === "open");
}

/** What files a copy of another tracker's issue on a board: the import label ties the two. */
export function boardCopyFields(entry: EnvironmentIssueEntry, body: string) {
  return {
    title: entry.title,
    body: `${body.trim()}\n\n---\nImported from ${entry.url}`.trim(),
    labels: [
      boardImportLabel(entry),
      // A priority or cycle label on the original carries over as the board's own. The labels
      // the board puts on originals to show a card's column do not: the column says it.
      ...entry.labels.map((label) => label.name).filter((name) => !isBoardMirrorLabel(name)),
    ],
    assignees: [],
  };
}

/**
 * The column a card sits in. A board issue's state is its column. Another tracker's issue goes
 * where its own state name says when the board has a column of that name, and otherwise by
 * whether it is open, done, or closed some other way.
 */
export function boardColumnOf(entry: Pick<EnvironmentIssueEntry, "tracker" | "state">): string {
  if (isBoardEntry(entry)) return entry.state.name;
  const named = BOARD_WORKFLOW.find(
    (state) => state.name.toLowerCase() === entry.state.name.toLowerCase(),
  );
  if (named !== undefined) return named.name;
  if (entry.state.category === "open") return BOARD_DEFAULT_STATE;
  const completed =
    entry.state.closeReason === undefined || entry.state.closeReason === "completed";
  return BOARD_WORKFLOW.filter((state) => state.category === "closed").find(
    (state) => (state.closeReason === "completed") === completed,
  )!.name;
}

/**
 * The state to ask a tracker for when a card is dropped in a column, out of the states the
 * issue can be in. Null when the tracker has nothing that means the column: GitHub knows open
 * and closed, so a card cannot be moved between two open columns there.
 */
export function boardMoveTarget(
  states: ReadonlyArray<IssueState>,
  current: IssueState,
  column: IssueState,
): string | null {
  const named = states.find((state) => state.name.toLowerCase() === column.name.toLowerCase());
  if (named !== undefined) return named.name;
  if (column.category === "open") {
    if (current.category === "open") return null;
    return states.find((state) => state.category === "open")?.name ?? null;
  }
  const completes = column.closeReason === "completed";
  const closing = states.filter((state) => state.category === "closed");
  const match = closing.find(
    (state) => (state.closeReason === undefined || state.closeReason === "completed") === completes,
  );
  return (match ?? (completes ? closing[0] : undefined))?.name ?? null;
}

/** Colours a board label falls back on when no tracker gave it one, picked by its name. */
const LABEL_PALETTE = [
  "3e63dd",
  "30a46c",
  "e5484d",
  "f76b15",
  "8e4ec6",
  "12a594",
  "d6409f",
  "ffc53d",
  "0090ff",
  "978365",
];

function fallbackLabelColor(name: string): string {
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return LABEL_PALETTE[hash % LABEL_PALETTE.length]!;
}

/**
 * The board stores a label's name, not its colour. A label also on another tracker's issue in
 * the same listing wears that colour, so an imported copy matches its original; any other gets
 * a colour of its own, the same every time.
 */
export function boardWithLabelColors(
  entries: ReadonlyArray<EnvironmentIssueEntry>,
  listings: ReadonlyArray<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>,
): ReadonlyArray<EnvironmentIssueEntry> {
  const known = new Map<string, string>();
  for (const answers of listings) {
    for (const [, answer] of answers) {
      for (const entry of answer.entries) {
        for (const label of entry.labels) {
          if (label.color !== null) known.set(label.name.toLowerCase(), label.color);
        }
      }
    }
  }
  return entries.map((entry) =>
    entry.labels.every((label) => label.color !== null)
      ? entry
      : {
          ...entry,
          labels: entry.labels.map((label) =>
            label.color !== null
              ? label
              : {
                  ...label,
                  color: known.get(label.name.toLowerCase()) ?? fallbackLabelColor(label.name),
                },
          ),
        },
  );
}

/** Where each project files a new issue, as the server named its board. */
export function boardScopes(
  answers: ReadonlyArray<readonly [EnvironmentId, IssueListResult]>,
): ReadonlyArray<IssueScopeRef & { readonly environmentId: EnvironmentId }> {
  return answers.flatMap(([environmentId, answer]) =>
    (answer.scopes ?? [])
      .filter((scope) => scope.tracker === BOARD_TRACKER_KIND)
      .map((scope) => ({ ...scope, environmentId })),
  );
}

const priorityRank = (entry: EnvironmentIssueEntry) => {
  const priority = boardPriorityOf(entry.labels);
  return priority === null ? BOARD_PRIORITIES.length : BOARD_PRIORITIES.indexOf(priority);
};

/**
 * The workflow's columns with their cards, most pressing first and then most recently touched.
 * `moves` names the column a card was just dropped in, until the listing catches up.
 */
/** How a column orders its cards. Absent from a board's view means `number`. */
const BOARD_SORTS = ["number", "priority", "updated"] as const;
export type BoardSort = (typeof BOARD_SORTS)[number];

/** The number in an issue's key: `12` for `WEB-12` and for GitHub's `12`. */
const issueNumber = (entry: EnvironmentIssueEntry): number => {
  const digits = /(\d+)$/.exec(entry.key)?.[1];
  return digits === undefined ? Number.MAX_SAFE_INTEGER : Number(digits);
};

const byNumber = (a: EnvironmentIssueEntry, b: EnvironmentIssueEntry) =>
  issueNumber(a) - issueNumber(b) ||
  a.displayKey.localeCompare(b.displayKey, undefined, { numeric: true });

const COMPARE: Record<BoardSort, (a: EnvironmentIssueEntry, b: EnvironmentIssueEntry) => number> = {
  number: byNumber,
  priority: (a, b) => priorityRank(a) - priorityRank(b) || byNumber(a, b),
  updated: (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || byNumber(a, b),
};

export function boardColumns(
  entries: ReadonlyArray<EnvironmentIssueEntry>,
  filter: BoardFilter,
  moves: ReadonlyMap<string, string>,
  sort: BoardSort = "number",
): ReadonlyArray<BoardColumn> {
  const query = filter.query.trim().toLowerCase();
  const shown = entries.filter(
    (entry) =>
      (filter.cycle === null || boardCycleOf(entry.labels) === filter.cycle) &&
      (query === "" ||
        entry.title.toLowerCase().includes(query) ||
        entry.displayKey.toLowerCase().includes(query)),
  );
  return BOARD_WORKFLOW.map((state) => ({
    state,
    cards: shown
      .filter((entry) => (moves.get(boardCardId(entry)) ?? boardColumnOf(entry)) === state.name)
      .toSorted(COMPARE[sort]),
  }));
}

export function boardCycles(entries: ReadonlyArray<EnvironmentIssueEntry>): ReadonlyArray<string> {
  return [...new Set(entries.flatMap((entry) => boardCycleOf(entry.labels) ?? []))].toSorted(
    (a, b) => a.localeCompare(b, undefined, { numeric: true }),
  );
}

/** What a linked thread is doing, the way the sidebar tells threads apart. */
export type BoardThreadActivity = "working" | "needs-input" | "idle";

const ACTIVITY_RANK: Record<BoardThreadActivity, number> = {
  working: 2,
  "needs-input": 1,
  idle: 0,
};

export interface BoardLinkedThreads<Thread = unknown> {
  readonly count: number;
  /** The busiest of them: working over waiting on a person over idle. */
  readonly activity: BoardThreadActivity;
  /** The thread to open or to review the work of: the busiest, then the latest touched. */
  readonly lead: Thread;
}

/** The threads each issue is linked from, keyed as `boardLinkKey` spells an issue. */
export function boardLinkedThreads<
  Thread extends {
    readonly environmentId: EnvironmentId;
    readonly updatedAt: string;
    readonly issues?: ReadonlyArray<ThreadIssueKey> | undefined;
  },
>(
  threads: ReadonlyArray<Thread>,
  activityOf: (thread: Thread) => BoardThreadActivity,
): ReadonlyMap<string, BoardLinkedThreads<Thread>> {
  const linked = new Map<string, BoardLinkedThreads<Thread>>();
  for (const thread of threads) {
    if (thread.issues === undefined || thread.issues.length === 0) continue;
    const activity = activityOf(thread);
    for (const issue of thread.issues) {
      const key = boardLinkKey(thread.environmentId, issue);
      const before = linked.get(key);
      const leads =
        before === undefined ||
        ACTIVITY_RANK[activity] > ACTIVITY_RANK[before.activity] ||
        (activity === before.activity && thread.updatedAt > before.lead.updatedAt);
      linked.set(key, {
        count: (before?.count ?? 0) + 1,
        activity: leads ? activity : before.activity,
        lead: leads ? thread : before.lead,
      });
    }
  }
  return linked;
}

/**
 * Names which threads are working, so a change in it marks an agent starting or stopping. Every
 * thread counts, not only linked ones: a reviewer is linked to nothing and still moves a card.
 */
export function boardActivitySignature<Thread extends { readonly id: string }>(
  threads: ReadonlyArray<Thread>,
  isWorking: (thread: Thread) => boolean,
): string {
  return threads
    .filter(isWorking)
    .map((thread) => thread.id)
    .toSorted()
    .join(" ");
}

/** The columns to draw: an empty Canceled column shows only as somewhere to drop a card. */
export function boardVisibleColumns(
  columns: ReadonlyArray<BoardColumn>,
  dragging: boolean,
): ReadonlyArray<BoardColumn> {
  return columns.filter(
    (column) => column.state.name !== "Canceled" || column.cards.length > 0 || dragging,
  );
}

export function boardLinkKey(environmentId: EnvironmentId, issue: ThreadIssueKey): string {
  return `${environmentId}\u0000${threadIssueKeyOf(issue)}`;
}

/**
 * The blockers of an issue that are not done yet, by key. A blocker the board no longer lists,
 * such as one closed long ago, holds nothing up.
 */
export function boardOpenBlockers(
  entry: EnvironmentIssueEntry,
  entries: ReadonlyArray<EnvironmentIssueEntry>,
): ReadonlyArray<string> {
  const blockers = boardBlockersOf(entry.labels);
  if (blockers.length === 0) return [];
  return blockers.filter((key) => {
    const blocker = entries.find(
      (candidate) =>
        isBoardEntry(candidate) &&
        candidate.environmentId === entry.environmentId &&
        candidate.projectId === entry.projectId &&
        candidate.displayKey.toUpperCase() === key,
    );
    return blocker !== undefined && blocker.state.name !== "Done";
  });
}

/** The issues of the same board that an issue could wait on, lowest number first. */
export function boardBlockerCandidates(
  entry: EnvironmentIssueEntry,
  entries: ReadonlyArray<EnvironmentIssueEntry>,
): ReadonlyArray<EnvironmentIssueEntry> {
  return entries
    .filter(
      (candidate) =>
        isBoardEntry(candidate) &&
        candidate.environmentId === entry.environmentId &&
        candidate.projectId === entry.projectId &&
        candidate.displayKey !== entry.displayKey &&
        candidate.state.category === "open",
    )
    .toSorted(byNumber);
}

/** The cards in the order the keyboard walks them: column by column, top to bottom. */
export function boardKeyboardOrder(columns: ReadonlyArray<BoardColumn>): ReadonlyArray<string> {
  return columns.flatMap((column) => column.cards.map(boardCardId));
}

/** The card `step` places from `current` in `order`, staying at the ends; the first without one. */
export function boardStepFocus(
  order: ReadonlyArray<string>,
  current: string | null,
  step: 1 | -1,
): string | null {
  if (order.length === 0) return null;
  const at = current === null ? -1 : order.indexOf(current);
  if (at === -1) return step === 1 ? order[0]! : order.at(-1)!;
  return order[Math.min(order.length - 1, Math.max(0, at + step))]!;
}

export type BoardView = "board" | "list";

export interface BoardSearch {
  readonly boardEnvironmentId?: EnvironmentId | undefined;
  readonly boardProjectId?: ProjectId | undefined;
  readonly q?: string | undefined;
  readonly cycle?: string | undefined;
  /** Leaves other trackers' issues off the board. */
  readonly boardOnly?: true | undefined;
  /** Absent is the default order, lowest number first. */
  readonly boardSort?: Exclude<BoardSort, "number"> | undefined;
  /** Absent is the kanban. */
  readonly boardView?: "list" | undefined;
}

const text = (value: unknown): string | undefined => {
  const raw = typeof value === "number" ? String(value) : value;
  const trimmed = typeof raw === "string" ? raw.trim().slice(0, 200) : "";
  return trimmed || undefined;
};

// Every key is an own key even when undefined, as the issues page's search is: the router lays
// these over the parent route's unvalidated search.
export const boardSearchFromUrl = (raw: Record<string, unknown>): BoardSearch => ({
  boardEnvironmentId: text(raw.boardEnvironmentId) as EnvironmentId | undefined,
  boardProjectId: text(raw.boardProjectId) as ProjectId | undefined,
  q: text(raw.q),
  cycle: text(raw.cycle),
  boardOnly: raw.boardOnly === true || raw.boardOnly === "true" ? true : undefined,
  boardSort:
    raw.boardSort === "priority" || raw.boardSort === "updated" ? raw.boardSort : undefined,
  boardView: raw.boardView === "list" ? "list" : undefined,
});
