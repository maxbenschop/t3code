/**
 * Shows a copied issue's progress on the issue it was copied from. The board itself lives on
 * this machine; whoever follows the original tracker sees the card move there instead: through
 * a status of the same name where that tracker has one, through a label where it has not, and
 * closed or reopened with the card.
 */
import {
  BOARD_WORKFLOW,
  boardImportSource,
  boardMirrorLabel,
  isBoardMirrorLabel,
  ProjectId,
  TrimmedNonEmptyString,
  type IssueDetail,
  type IssueState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { BoardIssueTrackerApi } from "./BoardIssueTracker.ts";
import type * as IssueService from "./IssueService.ts";

/** What to change on the original so it says what the card says; empty when it already does. */
export interface BoardMirrorPlan {
  readonly state?: string;
  readonly labels?: ReadonlyArray<string>;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The state the original should be in for the card's column, or null to leave it as it is. */
function mirroredState(column: string, original: IssueDetail): IssueState | null {
  const named = original.states.find((state) => sameName(state.name, column));
  if (named !== undefined) return named;
  const category = BOARD_WORKFLOW.find((state) => state.name === column)?.category;
  if (category === "open") {
    // Any open state says the work is not finished; only a closed original needs reopening.
    return original.state.category === "open"
      ? null
      : (original.states.find((state) => state.category === "open") ?? null);
  }
  if (category !== "closed") return null;
  const closed = original.states.filter((state) => state.category === "closed");
  const reasons = column === "Done" ? ["completed"] : ["canceled", "not-planned"];
  return closed.find((state) => reasons.includes(state.closeReason ?? "")) ?? closed.at(0) ?? null;
}

export function boardMirrorPlan(column: string, original: IssueDetail): BoardMirrorPlan {
  const target = mirroredState(column, original);
  const state =
    target === null || sameName(target.name, original.state.name) ? undefined : target.name;
  // A status of the column's own name says it already; a label would say it twice.
  const label = target !== null && sameName(target.name, column) ? null : boardMirrorLabel(column);
  const current = original.labels.map((entry) => entry.name);
  const wanted = [
    ...current.filter((name) => !isBoardMirrorLabel(name)),
    ...(label === null ? [] : [label]),
  ];
  const relabel =
    original.capabilities.labels &&
    (wanted.length !== current.length || wanted.some((name, index) => name !== current[index]));
  return {
    ...(state === undefined ? {} : { state }),
    ...(relabel ? { labels: wanted } : {}),
  };
}

/** Brings a card's original in line with the column the card just reached. */
export const mirrorMove = Effect.fn("BoardMirror.mirrorMove")(function* (
  issues: IssueService.IssueService["Service"],
  board: BoardIssueTrackerApi,
  move: { readonly scope: string; readonly key: string; readonly state: string },
) {
  const source = boardImportSource(yield* board.storedLabels(move));
  if (source === null) return;
  const projectId = yield* board.projectOf(move.scope);
  if (projectId === null) return;
  const scope = yield* issues.projectScope(ProjectId.make(projectId), { scope: source.scope });
  const reference = { ...scope, key: TrimmedNonEmptyString.make(source.key) };
  const original = yield* issues.detail({ ...reference, refresh: true });
  const plan = boardMirrorPlan(move.state, original);
  if (plan.labels !== undefined) {
    yield* issues.update({
      ...reference,
      labels: plan.labels.map((name) => TrimmedNonEmptyString.make(name)),
    });
  }
  if (plan.state !== undefined) yield* issues.setState({ ...reference, state: plan.state });
});
