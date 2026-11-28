import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import {
  BOARD_PRIORITIES,
  BOARD_TRACKER_KIND,
  BOARD_WORKFLOW,
  boardCycleOf,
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

/** Every board issue the environments answered with, open and closed listings laid together. */
export function boardEntries(
  listings: ReadonlyArray<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>,
): ReadonlyArray<EnvironmentIssueEntry> {
  const byId = new Map<string, EnvironmentIssueEntry>();
  for (const answers of listings) {
    for (const [environmentId, answer] of answers) {
      for (const entry of answer.entries) {
        if (entry.tracker !== BOARD_TRACKER_KIND) continue;
        const card = { ...entry, environmentId };
        byId.set(boardCardId(card), card);
      }
    }
  }
  return [...byId.values()];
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
export function boardColumns(
  entries: ReadonlyArray<EnvironmentIssueEntry>,
  filter: BoardFilter,
  moves: ReadonlyMap<string, string>,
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
      .filter((entry) => (moves.get(boardCardId(entry)) ?? entry.state.name) === state.name)
      .toSorted(
        (a, b) =>
          priorityRank(a) - priorityRank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      ),
  }));
}

export function boardCycles(entries: ReadonlyArray<EnvironmentIssueEntry>): ReadonlyArray<string> {
  return [...new Set(entries.flatMap((entry) => boardCycleOf(entry.labels) ?? []))].toSorted(
    (a, b) => a.localeCompare(b, undefined, { numeric: true }),
  );
}

/** How many threads each issue is linked from, keyed as `boardLinkKey` spells an issue. */
export function boardLinkedThreadCounts(
  threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly issues?: ReadonlyArray<ThreadIssueKey> | undefined;
  }>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    for (const issue of thread.issues ?? []) {
      const key = boardLinkKey(thread.environmentId, issue);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function boardLinkKey(environmentId: EnvironmentId, issue: ThreadIssueKey): string {
  return `${environmentId}\u0000${threadIssueKeyOf(issue)}`;
}

export interface BoardSearch {
  readonly boardEnvironmentId?: EnvironmentId | undefined;
  readonly boardProjectId?: ProjectId | undefined;
  readonly q?: string | undefined;
  readonly cycle?: string | undefined;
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
});
