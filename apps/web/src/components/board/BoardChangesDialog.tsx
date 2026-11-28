import { T, useGT } from "gt-react";
import { useId, useState } from "react";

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
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

/** Asks what is wrong with work in review, before it goes back to the agent that did it. */
export function BoardChangesDialog({
  issueKey,
  hasAgent,
  onSubmit,
  onClose,
}: {
  issueKey: string;
  /** Whether a thread did the work, so the note has somebody to go back to. */
  hasAgent: boolean;
  onSubmit: (note: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [note, setNote] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (note.trim() === "") return;
            onSubmit(note);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>{gt("Request changes on {key}", { key: issueKey })}</DialogTitle>
            <DialogDescription>
              {hasAgent ? (
                <T>
                  Your note is added to the issue as a comment, the issue goes back to Todo, and the
                  agent that did the work is asked to fix it.
                </T>
              ) : (
                <T>Your note is added to the issue as a comment and the issue goes back to Todo.</T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${id}-note`}>
                <T>What needs to change</T>
              </Label>
              <Textarea
                id={`${id}-note`}
                value={note}
                rows={6}
                autoFocus
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={note.trim() === ""}>
              <T>Request changes</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
