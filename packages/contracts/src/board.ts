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

/** Where finished work waits for review. */
export const BOARD_REVIEW_STATE: BoardStateName = "In Review";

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
/** How far the board carries an issue by itself once an agent has it (`autopilot:review`). */
const AUTOPILOT_LABEL_PREFIX = "autopilot:";
/** Marks approved work whose shipping stopped short (`ship:blocked`), until a ship succeeds. */
const SHIP_LABEL_PREFIX = "ship:";
export const BOARD_SHIP_BLOCKED_LABEL = `${SHIP_LABEL_PREFIX}blocked`;
/** Approved work its agent is shipping right now, waiting on checks included. */
export const BOARD_SHIP_PENDING_LABEL = `${SHIP_LABEL_PREFIX}pending`;
/** Clears the mark when it is among an issue's new labels. */
const BOARD_SHIP_CLEAR_LABEL = `${SHIP_LABEL_PREFIX}off`;

/** Marks work in review that an independent AI review passed, so a person's review is next. */
const REVIEW_LABEL_PREFIX = "review:";
export const BOARD_REVIEW_PASSED_LABEL = `${REVIEW_LABEL_PREFIX}passed`;
export const BOARD_REVIEW_CLEAR_LABEL = `${REVIEW_LABEL_PREFIX}off`;
/** How the board's comment begins when autopilot gives up on an issue. */
export const BOARD_STAND_DOWN_PREFIX = "Autopilot stopped: ";

/** Marks work in review that autopilot gave up on after its last allowed round. */
export const BOARD_REVIEW_STOPPED_LABEL = `${REVIEW_LABEL_PREFIX}stopped`;

/** Names an issue that must be done before this one is started (`blocked-by:WEB-3`), one each. */
const BLOCKED_LABEL_PREFIX = "blocked-by:";
/** Clears every blocker when it is among an issue's new labels. */
const BOARD_BLOCKED_CLEAR_LABEL = `${BLOCKED_LABEL_PREFIX}off`;

/** The keys of the issues an issue waits on, as `WEB-3`. */
export function boardBlockersOf(
  labels: ReadonlyArray<{ readonly name: string }>,
): ReadonlyArray<string> {
  return [
    ...new Set(
      labels.flatMap((label) => {
        const value = labelValue(label.name, BLOCKED_LABEL_PREFIX)?.toUpperCase();
        return value === undefined || value === "OFF" ? [] : [value];
      }),
    ),
  ];
}

/** The labels with the issue's blockers replaced by `keys`; none clears them all. */
export function withBoardBlockers(
  labels: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const kept = labels.filter((label) => labelValue(label, BLOCKED_LABEL_PREFIX) === null);
  const named = [...new Set(keys.map((key) => key.trim().toUpperCase()).filter(Boolean))];
  return named.length === 0
    ? [...kept, BOARD_BLOCKED_CLEAR_LABEL]
    : [...kept, ...named.map((key) => `${BLOCKED_LABEL_PREFIX}${key}`)];
}

/** Where AI review of work in review stands: passed, given up on, or neither. */
export function boardReviewState(
  labels: ReadonlyArray<Pick<IssueLabel, "name">>,
): "passed" | "stopped" | null {
  for (const label of labels) {
    const name = label.name.toLowerCase();
    if (name === BOARD_REVIEW_PASSED_LABEL) return "passed";
    if (name === BOARD_REVIEW_STOPPED_LABEL) return "stopped";
  }
  return null;
}

/** Where shipping approved work stands, if it was approved at all. */
export function boardShipState(
  labels: ReadonlyArray<Pick<IssueLabel, "name">>,
): "pending" | "blocked" | null {
  for (const label of labels) {
    const name = label.name.toLowerCase();
    if (name === BOARD_SHIP_PENDING_LABEL) return "pending";
    if (name === BOARD_SHIP_BLOCKED_LABEL) return "blocked";
  }
  return null;
}

/**
 * The board's marks that belong to one stay in review: shipping and an AI review's pass. A card
 * that leaves review, for Done or for more work, sheds them.
 */
export function boardLabelsLeavingReview(labels: ReadonlyArray<string>): ReadonlyArray<string> {
  return labels.filter((label) => {
    const kind = boardInternalLabelKind(label);
    return kind !== "ship" && kind !== "review";
  });
}

/**
 * `review`: every finished round of work is reviewed by an independent agent and sent back
 * until it passes, then waits in review for a person. `done`: a passing review also closes it.
 */
export const BOARD_AUTOPILOT_MODES = ["review", "done"] as const;
export type BoardAutopilotMode = (typeof BOARD_AUTOPILOT_MODES)[number];

/** Reviews that may ask for changes before the board stops and waits for a person. */
export const BOARD_AUTOPILOT_MAX_ROUNDS = 3;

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

/** How trackers commonly spell a priority (`priority: p0`, `priority:critical`) in the board's terms. */
const PRIORITY_ALIASES: Record<string, BoardPriority> = {
  p0: "urgent",
  critical: "urgent",
  p1: "high",
  p2: "medium",
  p3: "low",
  p4: "low",
};

export function boardPriorityOf(labels: ReadonlyArray<Pick<IssueLabel, "name">>) {
  for (const label of labels) {
    const value = labelValue(label.name, PRIORITY_LABEL_PREFIX)?.toLowerCase();
    if (value === undefined) continue;
    const priority =
      BOARD_PRIORITIES.find((candidate) => candidate === value) ?? PRIORITY_ALIASES[value];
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

export function boardAutopilotOf(
  labels: ReadonlyArray<Pick<IssueLabel, "name">>,
): BoardAutopilotMode | null {
  for (const label of labels) {
    const value = labelValue(label.name, AUTOPILOT_LABEL_PREFIX)?.toLowerCase();
    const mode = BOARD_AUTOPILOT_MODES.find((candidate) => candidate === value);
    if (mode !== undefined) return mode;
  }
  return null;
}

/** Names an issue of another tracker on the board issue copied from it. */
export function boardImportLabel(source: { readonly scope: string; readonly key: string }): string {
  return `${IMPORT_LABEL_PREFIX}${source.scope.toLowerCase()}#${source.key}`;
}

/** The issue a board issue was copied from, as its import label names it. */
export function boardImportSource(
  labels: ReadonlyArray<string>,
): { readonly scope: string; readonly key: string } | null {
  for (const label of labels) {
    const value = labelValue(label, IMPORT_LABEL_PREFIX);
    if (value === null) continue;
    const split = value.lastIndexOf("#");
    if (split <= 0 || split === value.length - 1) continue;
    return { scope: value.slice(0, split), key: value.slice(split + 1) };
  }
  return null;
}

/**
 * What the board labels the original of a copied issue with while its card is in one of these
 * columns, so people who follow that tracker see where the work stands. Used only where the
 * tracker has no status of the same name.
 */
const BOARD_MIRROR_LABELS: Partial<Record<BoardStateName, string>> = {
  "In Progress": "in progress",
  "In Review": "in review",
};

export function boardMirrorLabel(state: string): string | null {
  return BOARD_MIRROR_LABELS[state as BoardStateName] ?? null;
}

export function isBoardMirrorLabel(name: string): boolean {
  const lowered = name.trim().toLowerCase();
  return Object.values(BOARD_MIRROR_LABELS).some((label) => label === lowered);
}

/** Asks for an issue's autopilot to be turned off; a request, never stored. */
const BOARD_AUTOPILOT_OFF_LABEL = `${AUTOPILOT_LABEL_PREFIX}off`;

/**
 * Which piece of the board's own bookkeeping a label is, if any. These are not tags somebody
 * chose, so an issue's own view leaves them out and editing its labels cannot drop them.
 */
export function boardInternalLabelKind(
  name: string,
): "imported" | "autopilot" | "ship" | "review" | "blocked" | null {
  const lowered = name.toLowerCase();
  if (lowered.startsWith(BLOCKED_LABEL_PREFIX)) return "blocked";
  if (lowered.startsWith(IMPORT_LABEL_PREFIX)) return "imported";
  if (lowered.startsWith(AUTOPILOT_LABEL_PREFIX)) return "autopilot";
  if (lowered.startsWith(SHIP_LABEL_PREFIX)) return "ship";
  if (lowered.startsWith(REVIEW_LABEL_PREFIX)) return "review";
  return null;
}

/**
 * The labels to store when an issue's are replaced: bookkeeping the new set does not mention
 * stays, a mention replaces its kind, and an off request (`autopilot:off`, `ship:off`,
 * `review:off`, `blocked-by:off`) clears it.
 */
export function boardLabelsToStore(
  stored: ReadonlyArray<string>,
  incoming: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const mentioned = new Set(incoming.map(boardInternalLabelKind));
  const kept = stored.filter((label) => {
    const kind = boardInternalLabelKind(label);
    return kind !== null && !mentioned.has(kind);
  });
  return [
    ...incoming.filter((label) => {
      const lowered = label.toLowerCase();
      return (
        lowered !== BOARD_AUTOPILOT_OFF_LABEL &&
        lowered !== BOARD_SHIP_CLEAR_LABEL &&
        lowered !== BOARD_REVIEW_CLEAR_LABEL &&
        lowered !== BOARD_BLOCKED_CLEAR_LABEL
      );
    }),
    ...kept,
  ];
}

/** Whether a label carries a board field rather than being a tag somebody chose. */
export function isBoardFieldLabel(name: string): boolean {
  return [
    PRIORITY_LABEL_PREFIX,
    CYCLE_LABEL_PREFIX,
    IMPORT_LABEL_PREFIX,
    AUTOPILOT_LABEL_PREFIX,
    SHIP_LABEL_PREFIX,
    REVIEW_LABEL_PREFIX,
    BLOCKED_LABEL_PREFIX,
  ].some((prefix) => labelValue(name, prefix) !== null);
}

/** The labels with one board field replaced: a priority or cycle is one value, not a set. */
export function withBoardField(
  labels: ReadonlyArray<string>,
  field: "priority" | "cycle" | "autopilot" | "ship",
  value: string | null,
): ReadonlyArray<string> {
  const prefix = {
    priority: PRIORITY_LABEL_PREFIX,
    cycle: CYCLE_LABEL_PREFIX,
    autopilot: AUTOPILOT_LABEL_PREFIX,
    ship: SHIP_LABEL_PREFIX,
  }[field];
  const kept = labels.filter((label) => labelValue(label, prefix) === null);
  return value === null || value.trim() === "" ? kept : [...kept, `${prefix}${value.trim()}`];
}

const REVIEW_TITLE_PREFIX = "Review ";
const THREAD_TITLE_LIMIT = 120;

/**
 * What an independent reviewer is told, with `{key}` for the issue's key. It asks for proof
 * over opinion, since a reviewer told to review pads its findings unless nothing is an answer.
 */
/**
 * How an agent's account of its own work on an issue begins: what changed, where, and how to
 * test it. A later round starts from this rather than from the whole conversation before it.
 */
export const BOARD_WORK_NOTES_PREFIX = "Work notes: ";

const BOARD_REVIEW_INSTRUCTIONS = `You are reviewing work somebody else did. You did not write it, you have no stake in it, and you have not seen the conversation that produced it. Judge only what is in the repository. Do not change any code, and do not link this thread to the issue.

1. Read the issue with read_issue (key {key}), comments included. What it asks for is the standard the work is judged by. A comment that starts "${BOARD_WORK_NOTES_PREFIX.trim()}" is the author's own account of what changed and how to test it: use it to find your way, and trust none of it unchecked. If the repository has a REVIEW.md, read it too: it holds this project's own review rules, and they bind as much as these.
   If the comments already hold a review (a comment that starts "Verdict:"), this is a follow-up, not a first review. Check that each finding of the latest "Verdict: changes needed" review is really fixed by reading the code, then review what was changed to fix them. Leave alone what an earlier review already covered and nobody touched since, unless you see a blocker there. Then go to step 5.
2. Find the change: a pull request linked to the issue if there is one, otherwise this repository's uncommitted and unpushed work (git status, git diff, and git log against the default branch).
3. Review it, most important first:
   - Correctness: bugs, wrong logic, broken behaviour that worked before.
   - The issue: does it do everything asked, and nothing unrelated?
   - Security: untrusted input, secrets, permissions, injection.
   - Failure and edge cases: empty, missing, huge, concurrent, repeated.
   - Tests: would they fail if this change were reverted or subtly broken?
   - Fit: does it follow the code around it and the project's own instructions?
4. Before believing a problem, read the code around the change: the callers, the configuration, and anything that already handles the case. Argue the author's side first. Run the tests or the code when that settles the question.
5. Report a problem only when you can give the file and line, the concrete input or state that triggers it, and what goes wrong. Leave out style preferences, anything a linter or type checker reports, and problems that were there before this change. Finding nothing is a valid result: do not pad the review.
6. Post the review on the issue with comment_on_issue, in this shape:
   - First line, exactly: "Verdict: approve" or "Verdict: changes needed". It is changes needed when there is at least one blocker or should-fix finding.
   - Findings, most severe first, each marked blocker, should fix or minor, with file:line, what triggers it, and a suggested fix.
   - What you checked, and what you could not check.
   If the change is a pull request, post the same review there as a comment too (gh pr comment).
Do not change the issue's state: the board places it from your verdict.`;

export function boardReviewPrompt(issue: {
  readonly displayKey: string;
  readonly title: string;
}): string {
  const body = BOARD_REVIEW_INSTRUCTIONS.replaceAll("{key}", issue.displayKey);
  return `${BOARD_REVIEW_MESSAGE_PREFIX}${issue.displayKey}: ${issue.title}\n\n${body}`;
}

export function boardReviewTitle(issue: {
  readonly displayKey: string;
  readonly title: string;
}): string {
  return `${REVIEW_TITLE_PREFIX}${issue.displayKey}: ${issue.title}`
    .slice(0, THREAD_TITLE_LIMIT)
    .trim();
}

/** Whether a thread of this title may be a reviewer's; its first message settles it. */
export function isBoardReviewTitle(title: string): boolean {
  return /^Review [A-Z][A-Z0-9]*-[1-9]\d*: /.test(title);
}

/** What a review comment decided, read from its first line; null for any other comment. */
export function boardReviewVerdict(body: string): "approve" | "changes" | null {
  const match = /^[\s*_#>-]*verdict\s*:\s*[*_]*\s*(approve|changes needed)/i.exec(body);
  if (match === null) return null;
  return match[1]?.toLowerCase() === "approve" ? "approve" : "changes";
}

/** What the agent that did the work is told when a review sends it back. */
export function boardFixPrompt(key: string): string {
  return `An independent review of ${key} asked for changes. You start this round with no memory of the earlier work, which keeps it cheap: everything you need is on the issue and in this checkout.
1. Read the issue with read_issue (key ${key}), comments included. The latest comment that starts "Verdict: changes needed" lists what to fix. Comments that start "${BOARD_WORK_NOTES_PREFIX.trim()}" say what was built so far and how to test it.
2. The work so far is in this checkout: see it with git status, git diff and git log against the default branch. Read only what the findings touch.
3. Fix every blocker and should-fix finding, and run the tests that cover them.
4. Finish with one comment on the issue (comment_on_issue) that starts "${BOARD_WORK_NOTES_PREFIX.trim()}": for each finding, what you changed and in which files, and which minor ones you left and why. If you disagree with a finding, say why there instead of ignoring it.`;
}

/**
 * How the message that tells an agent its work was approved begins. Shipping is not more work
 * on the issue, so its run neither pulls the card back nor sends it round for review again.
 */
export const BOARD_SHIP_MESSAGE_PREFIX = "Approved: ship ";

/** What the agent that did the work is told once a person approves it. */
/** How a shipping agent says it stopped short, on the issue, so the board can find it. */
export const BOARD_SHIP_STOPPED_PREFIX = "Shipping stopped: ";

export function boardShipPrompt(key: string, options: { readonly retry?: boolean } = {}): string {
  const retry = options.retry
    ? `\nShipping stopped last time. The latest comment on ${key} that starts with "${BOARD_SHIP_STOPPED_PREFIX.trim()}" says why; read it with read_issue (key ${key}). Fix the cause first:
- Merge conflicts: update from the default branch (rebase, or merge if the branch is shared), resolve each conflict so both sides' changes still work, and run the tests.
- Failing checks: read their logs, fix the code, and push again.
- A missing sign-in, permission or branch protection: do not work around it. Say exactly what a person has to do.
Then ship it:`
    : "";
  return `${BOARD_SHIP_MESSAGE_PREFIX}${key}. It was reviewed and approved. You start with no memory of the work: it is in this checkout (git status, git log against the default branch), and you only have to ship it, not read it again.${retry === "" ? " Finish it off, so the work reaches the repository and everyone else on it sees it:" : retry}
1. Commit anything uncommitted, with a message that names ${key}.
2. If the work is on a branch of its own, push it, open a pull request if there is none, and merge it once its checks pass.
3. If the work is on the default branch, pull with rebase, then push it. It is not shipped until it is pushed.
4. If ${key} is a copy of another tracker's issue (one of its labels is "imported:<repository>#<number>"), close that original too: write "Closes <repository>#<number>" in the pull request, or, with nothing to merge, move the original to its closed state with set_issue_state.
5. If a push, a check or the merge fails and you cannot fix it, stop and say why in one short paragraph instead of forcing it.
6. When it is merged or pushed, move ${key} to "Done" with set_issue_state, and say in one line what you shipped.`;
}

/** A person's request for changes, in the shape a reviewer's comment has so the agent finds it. */
export function boardChangesComment(note: string): string {
  return `Verdict: changes needed\n\nFrom a person's review:\n\n${note.trim()}`;
}
