import { BOARD_AUTOPILOT_MODES } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";

import { useLocalStorage } from "~/hooks/useLocalStorage";

import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  BOARD_HAND_OFF_STORAGE_KEY,
  BoardHandOffSettings,
  DEFAULT_BOARD_HAND_OFF_SETTINGS,
} from "./boardHandOff.logic";

const FOLLOW = "follow";
const OFF = "off";

const MODEL_LABELS = {
  opus: "Claude Opus 5.5",
  project: msg("The project's default model"),
} as const;

const WORKSPACE_LABELS = {
  [FOLLOW]: msg("As the project's new threads do"),
  worktree: msg("A worktree for each issue"),
  local: msg("The project folder"),
} as const;

const AUTOPILOT_LABELS = {
  [OFF]: msg("Wait for me in review"),
  review: msg("Review and fix, then wait for me"),
  done: msg("Review and fix, then mark it done"),
} as const;

function Choice<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value;
  options: Readonly<Record<Value, string>>;
  onChange: (value: Value) => void;
}) {
  const m = useMessages();
  const values = Object.keys(options) as unknown as ReadonlyArray<Value>;
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const chosen = values.find((candidate) => candidate === next);
        if (chosen !== undefined) onChange(chosen);
      }}
    >
      <SelectTrigger size="sm" className="w-full sm:w-64" aria-label={label}>
        <SelectValue>{m(options[value])}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {values.map((candidate) => (
          <SelectItem hideIndicator key={candidate} value={candidate}>
            {m(options[candidate])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** How the board hands issues to agents. Saved on this device, like the board's last view. */
export function BoardSettingsPanel() {
  const gt = useGT();
  const [settings, setSettings] = useLocalStorage(
    BOARD_HAND_OFF_STORAGE_KEY,
    DEFAULT_BOARD_HAND_OFF_SETTINGS,
    BoardHandOffSettings,
  );
  return (
    <SettingsPageContainer>
      <SettingsSection id="board-hand-off" title={gt("Handing an issue to an agent")}>
        <SettingsRow
          devicePreference
          id="board-auto-send"
          title={gt("Start right away")}
          description={gt(
            "Hand to agent starts the agent in the background and keeps you on the board. Off, it opens a draft thread for you to send.",
          )}
          control={
            <Switch
              checked={settings.autoSend}
              onCheckedChange={(autoSend) => setSettings({ ...settings, autoSend })}
              aria-label={gt("Start the agent right away")}
            />
          }
        />
        <SettingsRow
          devicePreference
          id="board-close-issue"
          title={gt("Close the issue after starting")}
          description={gt(
            "Starting an agent or a review from an open issue closes that issue's panel.",
          )}
          control={
            <Switch
              checked={settings.closePanel ?? true}
              onCheckedChange={(closePanel) => setSettings({ ...settings, closePanel })}
              aria-label={gt("Close the issue after starting an agent or a review")}
            />
          }
        />
        <SettingsRow
          devicePreference
          id="board-model"
          title={gt("Model", { $context: "which AI model a handed-off issue runs on" })}
          description={gt(
            "What agents and reviewers started from the board run on. Without a Claude provider, the project's default is used.",
          )}
          control={
            <Choice
              label={gt("Model for agents started from the board")}
              value={settings.model}
              options={MODEL_LABELS}
              onChange={(model) => setSettings({ ...settings, model })}
            />
          }
        />
        <SettingsRow
          devicePreference
          id="board-workspace"
          title={gt("Where the agent works")}
          description={gt(
            "A worktree keeps each issue's changes on a branch of its own, so several agents can work in one project at once.",
          )}
          control={
            <Choice
              label={gt("Where an agent started from the board works")}
              value={settings.workspace ?? FOLLOW}
              options={WORKSPACE_LABELS}
              onChange={(workspace) =>
                setSettings({
                  ...settings,
                  workspace: workspace === FOLLOW ? undefined : workspace,
                })
              }
            />
          }
        />
      </SettingsSection>
      <SettingsSection id="board-review" title={gt("Review")}>
        <SettingsRow
          devicePreference
          id="board-autopilot"
          title={gt("When the agent finishes")}
          description={gt(
            "An independent agent can review the work and send it back until it passes, for at most {rounds} rounds. Every verdict is a comment on the issue. Set when an issue is handed over.",
            { rounds: 3 },
          )}
          control={
            <Choice
              label={gt("What happens when the agent finishes")}
              value={settings.autopilot ?? OFF}
              options={AUTOPILOT_LABELS}
              onChange={(next) =>
                setSettings({
                  ...settings,
                  autopilot: BOARD_AUTOPILOT_MODES.find((mode) => mode === next),
                })
              }
            />
          }
        />
        <SettingsRow
          id="board-review-rules"
          title={gt("Review rules")}
          description={gt(
            "A reviewer follows the REVIEW.md file in a project's repository when there is one, on top of its own checks. Put what your team always or never accepts there.",
          )}
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
