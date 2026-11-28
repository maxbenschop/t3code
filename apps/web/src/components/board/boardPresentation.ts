import { BOARD_TRACKER_KIND } from "@t3tools/contracts";
import { SquareKanbanIcon } from "lucide-react";

const BOARD_TRACKER_PRESENTATION = { providerName: "Board", Icon: SquareKanbanIcon };

/** The board's name and mark, or nothing for any other tracker. */
export function boardTrackerPresentation(tracker: string) {
  return tracker === BOARD_TRACKER_KIND ? BOARD_TRACKER_PRESENTATION : undefined;
}
