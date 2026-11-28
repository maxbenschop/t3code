# Board

Every project has a board: a built-in issue tracker with a column per stage of work. It needs no account and no network, and its issues stay on the machine that runs the project.

## Open the board

Click **Board** at the bottom of the sidebar. With several projects, pick one from the project menu or keep **All projects** to see every board together.

## Work with issues

- **New issue**: Click **New issue**, or **+** on a column to start the issue there. Issue keys come from the project's name (`WEB-12`).
- **Move**: Drag a card to another column. **Done** and **Canceled** close the issue; dragging it back reopens it.
- **Open**: Click a card to read it, comment, edit the title or description, and change labels or assignees.
- **Priority**: Set it when you create the issue or from the card's menu. Cards sort by priority, then by what changed last.
- **Cycle**: Name a cycle (`Sprint 4`) when you create an issue, then move other cards into it from their menu. Filter the board to one cycle from the toolbar.
- **Start a thread**: Choose **Start a thread** from a card's menu to open a draft in the issue's project that asks the agent to pick it up.

The board keeps the 50 most recently closed issues in view; older ones are still on the **Issues** page.

## Boards and agents

Board issues are ordinary issues to an agent. It can list, read, file, comment on and move them, and link them to its thread, with the same tools it uses for GitHub or Linear. A project's board is where an agent files an issue when you don't name a tracker; name the repository to file on GitHub instead.

Priority and cycle are stored as labels (`priority:high`, `cycle:Sprint 4`), so an agent sets them by labelling an issue.
