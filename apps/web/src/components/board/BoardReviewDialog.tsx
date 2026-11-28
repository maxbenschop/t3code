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
import { DEFAULT_BOARD_REVIEW_INSTRUCTIONS } from "./boardHandOff.logic";

/** Edits what "Review with AI" tells the reviewer. Saving the default again stores nothing. */
export function BoardReviewDialog({
  instructions,
  onSave,
  onClose,
}: {
  instructions: string | undefined;
  onSave: (instructions: string | undefined) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [draft, setDraft] = useState(instructions ?? DEFAULT_BOARD_REVIEW_INSTRUCTIONS);
  const isDefault = draft.trim() === DEFAULT_BOARD_REVIEW_INSTRUCTIONS.trim();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(isDefault || draft.trim() === "" ? undefined : draft);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Review instructions</T>
            </DialogTitle>
            <DialogDescription>
              {gt(
                "What a reviewer is told when you choose Review with AI. Write {placeholder} where the issue's key belongs.",
                // oxlint-disable-next-line t3code/no-untranslated-copy -- the placeholder as it is typed
                { placeholder: "{key}" },
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={`${id}-instructions`}>
                <T>Instructions</T>
              </Label>
              <Textarea
                id={`${id}-instructions`}
                value={draft}
                rows={16}
                onChange={(event) => setDraft(event.target.value)}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={isDefault}
              onClick={() => setDraft(DEFAULT_BOARD_REVIEW_INSTRUCTIONS)}
            >
              <T>Reset to default</T>
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit">
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
