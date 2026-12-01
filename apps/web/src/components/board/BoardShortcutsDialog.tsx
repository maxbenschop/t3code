import { msg, T, useMessages } from "gt-react";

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
import { Kbd, KbdGroup } from "../ui/kbd";

/** The board's own keys. They work anywhere on the board except while typing in a field. */
const BOARD_SHORTCUTS = [
  { keys: ["C"], label: msg("New issue") },
  { keys: ["J"], label: msg("Next issue") },
  { keys: ["K"], label: msg("Previous issue") },
  { keys: ["Enter"], label: msg("Open the selected issue") },
  {
    keys: ["1", "–", "6"],
    label: msg("Move it to Backlog, Todo, In Progress, In Review, Done or Canceled"),
  },
  { keys: ["A"], label: msg("Hand it to an agent") },
  { keys: ["/"], label: msg("Search the board, by title or key") },
  { keys: ["V"], label: msg("Switch between board and list") },
  { keys: ["Esc"], label: msg("Clear the selection") },
  { keys: ["?"], label: msg("Show these shortcuts") },
] as const;

export function BoardShortcutsDialog({ onClose }: { onClose: () => void }) {
  const resolve = useMessages();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Board shortcuts</T>
          </DialogTitle>
          <DialogDescription>
            <T>They work anywhere on the board, except while you type in a field.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <dl className="flex flex-col gap-2 text-sm">
            {BOARD_SHORTCUTS.map((shortcut) => (
              <div key={shortcut.keys.join("")} className="flex items-center gap-3">
                <dt className="w-20 shrink-0">
                  <KbdGroup>
                    {shortcut.keys.map((key) =>
                      key === "–" ? (
                        <span key={key} className="text-muted-foreground">
                          –
                        </span>
                      ) : (
                        <Kbd key={key}>{key}</Kbd>
                      ),
                    )}
                  </KbdGroup>
                </dt>
                <dd className="text-muted-foreground">{resolve(shortcut.label)}</dd>
              </div>
            ))}
          </dl>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
