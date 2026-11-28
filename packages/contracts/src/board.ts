import { IssueTrackerKind, type IssueLabel, type IssueState } from "./issue.ts";

/**
 * The tracker T3 Code keeps itself: every project has one, with no account and no network. Its
 * scope is a short key minted per project (`WEB`), and an issue's key is that plus a number
 * (`WEB-12`).
 */
export const BOARD_TRACKER_KIND = IssueTrackerKind.make("board");
export const BOARD_TRACKER_HOST = "board";

/** The board's columns, left to right. Fixed, so a client can draw an empty board. */
export const BOARD_WORKFLOW = [
  { category: "open", name: "Backlog" },
  { category: "open", name: "Todo" },
  { category: "open", name: "In Progress" },
  { category: "open", name: "In Review" },
  { category: "closed", name: "Done", closeReason: "completed" },
  { category: "closed", name: "Canceled", closeReason: "canceled" },
] as const satisfies ReadonlyArray<IssueState>;

export type BoardStateName = (typeof BOARD_WORKFLOW)[number]["name"];

/**
 * How the message that asks for an independent review of an issue begins. A reviewer is not
 * the one doing the work, so its thread neither links to the issue nor moves its card.
 */
export const BOARD_REVIEW_MESSAGE_PREFIX = "Independent review of ";

/** Where a new issue starts. */
export const BOARD_DEFAULT_STATE: BoardStateName = "Todo";

/** Most pressing first. */
export const BOARD_PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export type BoardPriority = (typeof BOARD_PRIORITIES)[number];

/**
 * Priority and cycle travel as labels (`priority:high`, `cycle:Sprint 4`), so they ride the
 * neutral issue contract and any tracker whose labels are spelled this way sorts the same.
 */
const PRIORITY_LABEL_PREFIX = "priority:";
const CYCLE_LABEL_PREFIX = "cycle:";
/** Marks a board issue copied from another tracker, naming the original (`imported:acme/web#12`). */
const IMPORT_LABEL_PREFIX = "imported:";

export const BOARD_PRIORITY_COLORS: Record<BoardPriority, string> = {
  urgent: "e5484d",
  high: "f76b15",
  medium: "ffc53d",
  low: "8b8d98",
};

export function boardPriorityLabel(priority: BoardPriority): string {
  return `${PRIORITY_LABEL_PREFIX}${priority}`;
}

export function boardCycleLabel(cycle: string): string {
  return `${CYCLE_LABEL_PREFIX}${cycle.trim()}`;
}

function labelValue(name: string, prefix: string): string | null {
  const lowered = name.toLowerCase();
  if (!lowered.startsWith(prefix)) return null;
  return name.slice(prefix.length).trim() || null;
}

export function boardPriorityOf(labels: ReadonlyArray<Pick<IssueLabel, "name">>) {
  for (const label of labels) {
    const value = labelValue(label.name, PRIORITY_LABEL_PREFIX)?.toLowerCase();
    const priority = BOARD_PRIORITIES.find((candidate) => candidate === value);
    if (priority !== undefined) return priority;
  }
  return null;
}

export function boardCycleOf(labels: ReadonlyArray<Pick<IssueLabel, "name">>) {
  for (const label of labels) {
    const cycle = labelValue(label.name, CYCLE_LABEL_PREFIX);
    if (cycle !== null) return cycle;
  }
  return null;
}

/** Names an issue of another tracker on the board issue copied from it. */
export function boardImportLabel(source: { readonly scope: string; readonly key: string }): string {
  return `${IMPORT_LABEL_PREFIX}${source.scope.toLowerCase()}#${source.key}`;
}

/** Whether a label carries a board field rather than being a tag somebody chose. */
export function isBoardFieldLabel(name: string): boolean {
  return [PRIORITY_LABEL_PREFIX, CYCLE_LABEL_PREFIX, IMPORT_LABEL_PREFIX].some(
    (prefix) => labelValue(name, prefix) !== null,
  );
}

/** The labels with one board field replaced: a priority or cycle is one value, not a set. */
export function withBoardField(
  labels: ReadonlyArray<string>,
  field: "priority" | "cycle",
  value: string | null,
): ReadonlyArray<string> {
  const prefix = field === "priority" ? PRIORITY_LABEL_PREFIX : CYCLE_LABEL_PREFIX;
  const kept = labels.filter((label) => labelValue(label, prefix) === null);
  return value === null || value.trim() === "" ? kept : [...kept, `${prefix}${value.trim()}`];
}
