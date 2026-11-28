import { useNavigate } from "@tanstack/react-router";
import { SquareKanbanIcon } from "lucide-react";
import { useGT } from "gt-react";

import { useIssuesSupported } from "../../state/environments";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { recallBoardView } from "./boardMemory";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

/**
 * The sidebar footer's link to the board. It repeats the footer's own item markup on purpose:
 * the footer then carries one line for it, which upstream changes around it rarely touch.
 */
export function BoardSidebarItem() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const issuesSupported = useIssuesSupported();
  if (!issuesSupported) return null;
  const label = gt("Board", { $context: "sidebar link to the kanban board of issues" });
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            size="icon"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to: "/board", search: recallBoardView() });
            }}
          >
            <SquareKanbanIcon />
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}
