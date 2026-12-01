import { boardSearchFromUrl, type BoardSearch } from "./board.logic";

const STORAGE_KEY = "t3code:board:last-view";

/** The view worth coming back to: project, cycle, trackers, order and layout. A search is of the moment. */
export function boardViewToRemember(search: BoardSearch): BoardSearch {
  return {
    ...(search.boardEnvironmentId && search.boardProjectId
      ? { boardEnvironmentId: search.boardEnvironmentId, boardProjectId: search.boardProjectId }
      : {}),
    ...(search.cycle ? { cycle: search.cycle } : {}),
    ...(search.boardOnly ? { boardOnly: true as const } : {}),
    ...(search.boardSort ? { boardSort: search.boardSort } : {}),
    ...(search.boardView ? { boardView: search.boardView } : {}),
  };
}

export function rememberBoardView(search: BoardSearch): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(boardViewToRemember(search)));
  } catch {
    // Storage that refuses the write costs only the convenience.
  }
}

export function recallBoardView(): BoardSearch {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof stored !== "object" || stored === null) return {};
    return boardViewToRemember(boardSearchFromUrl(stored as Record<string, unknown>));
  } catch {
    return {};
  }
}
