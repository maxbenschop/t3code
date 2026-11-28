import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { boardImportLabel } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { boardIssueRead } from "~/state/board";
import { issueEnvironment, refreshIssueLists } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { issueTrackerPresentation } from "../issue/issuePresentation";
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
import type { BoardIssueScope } from "./BoardIssueDialog";

/** One run copies at most this many, so a large repository cannot flood a board in one press. */
const IMPORT_LIMIT = 100;

/**
 * Copies other trackers' open issues onto their projects' boards. One way: the copy carries a
 * label naming its original, which is how the board knows not to show or import it again, and
 * nothing later written on either side reaches the other.
 */
export function BoardImportDialog({
  candidates,
  scopes,
  onClose,
}: {
  candidates: ReadonlyArray<EnvironmentIssueEntry>;
  scopes: ReadonlyArray<BoardIssueScope>;
  onClose: () => void;
}) {
  const gt = useGT();
  const read = useAtomCommand(boardIssueRead, { reportFailure: false });
  const create = useAtomCommand(issueEnvironment.create, { reportFailure: false });
  // Fixed when the dialog opens: each copy refreshes the board, which shrinks `candidates`.
  const [batch] = useState(() =>
    candidates
      .flatMap((entry) => {
        const scope = scopes.find(
          (candidate) =>
            candidate.environmentId === entry.environmentId &&
            candidate.projectId === entry.projectId,
        );
        return scope === undefined ? [] : [{ entry, scope }];
      })
      .slice(0, IMPORT_LIMIT),
  );
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = done !== null && done < batch.length && error === null;
  const trackers = [
    ...new Set(batch.map(({ entry }) => issueTrackerPresentation(entry.tracker).providerName)),
  ].join(", ");

  const run = async () => {
    setError(null);
    for (let index = done ?? 0; index < batch.length; index += 1) {
      const item = batch[index];
      if (item === undefined) break;
      const { entry, scope } = item;
      setDone(index);
      const { environmentId, projectId, tracker, host, scope: source, key } = entry;
      const detail = await read({
        environmentId,
        input: { projectId, tracker, host, scope: source, key },
      });
      const { environmentId: _environmentId, projectTitle: _projectTitle, ...board } = scope;
      const created =
        detail._tag === "Failure"
          ? detail
          : await create({
              environmentId,
              input: {
                ...board,
                title: entry.title,
                body: `${detail.value.body.trim()}\n\n---\nImported from ${entry.url}`.trim(),
                labels: [
                  boardImportLabel(entry),
                  // A priority or cycle label on the original carries over as the board's own.
                  ...entry.labels.map((label) => label.name),
                ],
                assignees: [],
              },
            });
      if (created._tag === "Failure") {
        refreshIssueLists(environmentId);
        setError(
          gt("{key} could not be imported: {reason}", {
            key: entry.displayKey,
            reason: readableFailure(squashAtomCommandFailure(created), gt("the read failed.")),
          }),
        );
        return;
      }
    }
    setDone(batch.length);
    for (const environmentId of new Set(batch.map(({ entry }) => entry.environmentId))) {
      refreshIssueLists(environmentId);
    }
  };

  const finished = done === batch.length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Import to the board</T>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "{count, plural, one {Copies {count} open issue from {trackers} onto its project's board.} other {Copies {count} open issues from {trackers} onto their projects' boards.}}",
              { count: batch.length, trackers },
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-2 text-sm text-muted-foreground">
            <p>
              <T>
                Each copy links back to its original and replaces it on the board. The originals are
                not changed, and later edits on either side do not carry over.
              </T>
            </p>
            {candidates.length > IMPORT_LIMIT && done === null ? (
              <p>
                {gt("The first {limit} are copied now; run it again for the rest.", {
                  limit: IMPORT_LIMIT,
                })}
              </p>
            ) : null}
            {done === null ? null : (
              <p role="status" className="text-foreground tabular-nums">
                {finished
                  ? gt(
                      "{count, plural, one {Imported {count} issue.} other {Imported {count} issues.}}",
                      {
                        count: batch.length,
                      },
                    )
                  : gt("Importing {current} of {total}…", {
                      current: done + 1,
                      total: batch.length,
                    })}
              </p>
            )}
            {error === null ? null : (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={running} onClick={onClose}>
            {finished ? <T>Close</T> : <T>Cancel</T>}
          </Button>
          {finished ? null : (
            <Button
              type="button"
              disabled={running || batch.length === 0}
              onClick={() => void run()}
            >
              {error === null ? <T>Import</T> : <T>Retry</T>}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
