import {
  BOARD_REVIEW_MESSAGE_PREFIX,
  BOARD_TRACKER_KIND,
  ProviderDriverKind,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { deriveProviderInstanceEntries } from "../../providerInstances";

export const BOARD_HAND_OFF_STORAGE_KEY = "t3code:board:hand-off";

export const BoardHandOffSettings = Schema.Struct({
  /** Start the agent at once and stay on the board, rather than open a draft to send by hand. */
  autoSend: Schema.Boolean,
  model: Schema.Literals(["opus", "project"]),
  /** Close the open issue once an agent or a reviewer was started from it. Absent means yes. */
  closePanel: Schema.optional(Schema.Boolean),
  /** What a reviewer is told, when somebody rewrote it; absent for the default. */
  reviewInstructions: Schema.optional(Schema.String),
});
export type BoardHandOffSettings = typeof BoardHandOffSettings.Type;

export const DEFAULT_BOARD_HAND_OFF_SETTINGS: BoardHandOffSettings = {
  autoSend: true,
  model: "opus",
};

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
export const BOARD_HAND_OFF_OPUS_MODEL = "claude-opus-5-5";

const TITLE_LIMIT = 120;

/**
 * What the agent is told. A board issue goes by its key, which also links it to the thread on
 * the server; another tracker's issue goes by its address, which names the tracker as well.
 */
export function boardHandOffPrompt(issue: {
  displayKey: string;
  title: string;
  url: string;
  tracker: string;
  /** The issue this board issue was copied from, when it was. */
  copiedFrom?: string | undefined;
}): string {
  const how = issue.tracker === BOARD_TRACKER_KIND ? `key ${issue.displayKey}` : `url ${issue.url}`;
  const origin =
    issue.copiedFrom === undefined
      ? ""
      : ` It is a copy of ${issue.copiedFrom}: name that one in commits and pull requests.`;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to an agent, and cites a tool by name
  return `Work on ${issue.displayKey}: ${issue.title}\n\nRead it with read_issue (${how}) first, comments included: an earlier review may list what is left to fix.${origin}`;
}

export function boardHandOffTitle(issue: { displayKey: string; title: string }): string {
  return `${issue.displayKey}: ${issue.title}`.slice(0, TITLE_LIMIT).trim();
}

/**
 * The model a handed-off issue runs on: Opus on a usable Claude provider when that is asked for
 * and there is one, else what a new thread in the project would start on.
 */
export function boardHandOffModelSelection(input: {
  readonly preference: BoardHandOffSettings["model"];
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectDefault: ModelSelection | null;
}): ModelSelection | null {
  if (input.preference === "project") return input.projectDefault;
  const usable = deriveProviderInstanceEntries(input.providers).filter(
    (entry) => entry.driverKind === CLAUDE_DRIVER && entry.enabled && entry.isAvailable,
  );
  const claude =
    usable.find((entry) => entry.instanceId === input.projectDefault?.instanceId) ??
    usable.find((entry) => entry.isDefault) ??
    usable[0];
  return claude === undefined
    ? input.projectDefault
    : { instanceId: claude.instanceId, model: BOARD_HAND_OFF_OPUS_MODEL };
}

/**
 * What an independent reviewer is told. `{key}` stands for the issue's key. It asks for proof
 * over opinion, since a reviewer told to review pads its findings unless nothing is an answer.
 */
export const DEFAULT_BOARD_REVIEW_INSTRUCTIONS = `You are reviewing work somebody else did. You did not write it, you have no stake in it, and you have not seen the conversation that produced it. Judge only what is in the repository. Do not change any code, and do not link this thread to the issue.

1. Read the issue with read_issue (key {key}). What it asks for is the standard the work is judged by.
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
   - First line: "Verdict: approve" or "Verdict: changes needed".
   - Findings, most severe first, each marked blocker, should fix or minor, with file:line, what triggers it, and a suggested fix.
   - What you checked, and what you could not check.
   If the change is a pull request, post the same review there as a comment too (gh pr comment).
7. Then place the issue with set_issue_state:
   - Changes needed, meaning at least one blocker or should-fix finding: move it to "Todo", so it is picked up again with your comment as the list of what to fix.
   - Approve, including with only minor findings: leave it in "In Review" for a person to accept.`;

export function boardReviewPrompt(
  issue: { displayKey: string; title: string },
  instructions: string | undefined,
): string {
  const body = (instructions?.trim() || DEFAULT_BOARD_REVIEW_INSTRUCTIONS).replaceAll(
    "{key}",
    issue.displayKey,
  );
  return `${BOARD_REVIEW_MESSAGE_PREFIX}${issue.displayKey}: ${issue.title}\n\n${body}`;
}

export function boardReviewTitle(issue: { displayKey: string; title: string }): string {
  return `Review ${issue.displayKey}: ${issue.title}`.slice(0, TITLE_LIMIT).trim();
}
