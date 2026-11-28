import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  BOARD_DEFAULT_STATE,
  BOARD_PRIORITIES,
  boardCycleLabel,
  boardPriorityLabel,
  type BoardPriority,
  type EnvironmentId,
  type IssueScopeRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { issueEnvironment, refreshIssueLists } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { BOARD_PRIORITY_PRESENTATION } from "./BoardCard";

export interface BoardIssueScope extends IssueScopeRef {
  readonly environmentId: EnvironmentId;
  readonly projectTitle: string;
}

const NO_PRIORITY = "none";

const scopeKey = (scope: BoardIssueScope) => `${scope.environmentId}\u0000${scope.projectId}`;

/** Files an issue on a project's board, in the column the dialog was opened from. */
export function BoardIssueDialog({
  scopes,
  state,
  cycle: initialCycle,
  onClose,
}: {
  /** The boards an issue can go on; the first is offered. */
  scopes: ReadonlyArray<BoardIssueScope>;
  state: string;
  cycle: string | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const id = useId();
  const create = useAtomCommand(issueEnvironment.create, { reportFailure: false });
  const setState = useAtomCommand(issueEnvironment.setState, { reportFailure: false });
  const [chosen, setChosen] = useState(scopes[0] ? scopeKey(scopes[0]) : "");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<BoardPriority | typeof NO_PRIORITY>(NO_PRIORITY);
  const [cycle, setCycle] = useState(initialCycle ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scope = scopes.find((candidate) => scopeKey(candidate) === chosen);

  const submit = async () => {
    if (scope === undefined || saving || title.trim() === "") return;
    setSaving(true);
    setError(null);
    const { environmentId, projectTitle: _projectTitle, ...reference } = scope;
    const created = await create({
      environmentId,
      input: {
        ...reference,
        title: title.trim(),
        body,
        labels: [
          ...(priority === NO_PRIORITY ? [] : [boardPriorityLabel(priority)]),
          ...(cycle.trim() === "" ? [] : [boardCycleLabel(cycle)]),
        ],
        assignees: [],
      },
    });
    if (created._tag === "Failure") {
      setSaving(false);
      setError(
        readableFailure(squashAtomCommandFailure(created), gt("The issue could not be created.")),
      );
      return;
    }
    // A new issue starts in the workflow's first column; one filed from another is moved there.
    if (state !== BOARD_DEFAULT_STATE) {
      await setState({ environmentId, input: { ...reference, key: created.value.key, state } });
    }
    refreshIssueLists(environmentId);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>New issue</T>
            </DialogTitle>
            <DialogDescription>{gt("It starts in {state}.", { state })}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              {scopes.length > 1 ? (
                <Label className="flex min-w-0 flex-col items-stretch" htmlFor={`${id}-project`}>
                  <T>Project</T>
                  <Select
                    value={chosen}
                    items={Object.fromEntries(
                      scopes.map((candidate) => [scopeKey(candidate), candidate.projectTitle]),
                    )}
                    onValueChange={(next) => {
                      if (typeof next === "string") setChosen(next);
                    }}
                  >
                    <SelectTrigger id={`${id}-project`} className="min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {scopes.map((candidate) => (
                        <SelectItem key={scopeKey(candidate)} value={scopeKey(candidate)}>
                          {candidate.projectTitle}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Label>
              ) : null}
              <div className="flex min-w-0 flex-col gap-2">
                <Label htmlFor={`${id}-title`}>
                  <T context="issue field">Title</T>
                </Label>
                <Input
                  id={`${id}-title`}
                  autoFocus
                  required
                  maxLength={1024}
                  value={title}
                  placeholder={gt("What needs doing?")}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <Label htmlFor={`${id}-body`}>
                  <T context="issue field">Description</T>
                </Label>
                <Textarea
                  id={`${id}-body`}
                  rows={5}
                  value={body}
                  placeholder={gt("Markdown is supported.")}
                  onChange={(event) => setBody(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Label className="flex min-w-0 flex-col items-stretch" htmlFor={`${id}-priority`}>
                  <T context="issue field">Priority</T>
                  <Select
                    value={priority}
                    items={{
                      [NO_PRIORITY]: gt("No priority"),
                      ...Object.fromEntries(
                        BOARD_PRIORITIES.map((candidate) => [
                          candidate,
                          resolve(BOARD_PRIORITY_PRESENTATION[candidate].label),
                        ]),
                      ),
                    }}
                    onValueChange={(next) =>
                      setPriority(
                        BOARD_PRIORITIES.find((candidate) => candidate === next) ?? NO_PRIORITY,
                      )
                    }
                  >
                    <SelectTrigger id={`${id}-priority`} className="min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NO_PRIORITY}>
                        <T>No priority</T>
                      </SelectItem>
                      {BOARD_PRIORITIES.map((candidate) => (
                        <SelectItem key={candidate} value={candidate}>
                          {resolve(BOARD_PRIORITY_PRESENTATION[candidate].label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Label>
                <div className="flex min-w-0 flex-col gap-2">
                  <Label htmlFor={`${id}-cycle`}>
                    <T context="issue field, a time-boxed sprint">Cycle</T>
                  </Label>
                  <Input
                    id={`${id}-cycle`}
                    maxLength={60}
                    value={cycle}
                    placeholder={gt("Sprint 4", { $context: "example name of a cycle" })}
                    onChange={(event) => setCycle(event.target.value)}
                  />
                </div>
              </div>
              {error === null ? null : (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={saving || scope === undefined || title.trim() === ""}>
              {saving ? <T>Creating…</T> : <T>Create issue</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
