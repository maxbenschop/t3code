import { createFileRoute } from "@tanstack/react-router";

import { BoardSettingsPanel } from "../components/board/BoardSettingsPanel";

export const Route = createFileRoute("/_chat/settings/board")({
  component: BoardSettingsPanel,
});
