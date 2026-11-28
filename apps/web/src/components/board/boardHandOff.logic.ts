import {
  BOARD_AUTOPILOT_MODES,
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
  /**
   * Where a handed-off agent works: a worktree of its own, the project folder, or absent for
   * whatever the project's own new threads use.
   */
  workspace: Schema.optional(Schema.Literals(["worktree", "local"])),
  /** How far the board carries a handed-off issue by itself; absent leaves each step to a person. */
  autopilot: Schema.optional(Schema.Literals(BOARD_AUTOPILOT_MODES)),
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

/** The name an agent goes by as an issue's assignee: its model, which is what tells agents apart. */
export function boardAgentName(model: string): string {
  return model.trim().slice(0, 60) || "agent";
}
