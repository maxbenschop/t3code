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

## Blockers

Choose **Blocked by** from a card's menu to pick the issues this one waits on. While any of them is not done, the card shows **Blocked by WEB-3** and can't be handed to an agent. Clear a blocker from the same menu. A blocker that is no longer on the board doesn't hold anything up.

## List view

Switch between **Board** and **List** in the toolbar, or press `V`. The list shows one row per issue, in a section per column, with the same badges and actions as the cards. The board remembers which one you used last.

## Keyboard shortcuts

These work anywhere on the board, except while you type in a field. Press `?` to see them on the board.

| Key       | Does                                                               |
| --------- | ------------------------------------------------------------------ |
| `C`       | New issue                                                          |
| `J` / `K` | Select the next or previous issue                                  |
| `Enter`   | Open the selected issue                                            |
| `1`–`6`   | Move it to Backlog, Todo, In Progress, In Review, Done or Canceled |
| `A`       | Hand it to an agent                                                |
| `/`       | Search the board, by title or key                                  |
| `V`       | Switch between board and list                                      |
| `Esc`     | Clear the selection                                                |

## Activity

An issue's **Activity** shows its whole history: every move, comment and review verdict, when shipping started or stopped, when an AI review passed, blockers added or removed, and each chat that worked on or reviewed it.

## Issues from GitHub and other trackers

A project's GitHub, GitLab or Linear issues appear on the board beside its own, marked with their tracker's icon. Turn them off under **Sources**.

- **Where they sit**: An issue whose state has a column's name goes in that column. Otherwise open issues sit in **Todo**, completed ones in **Done**, and ones closed any other way in **Canceled**.
- **Moving them**: Dropping a card changes the issue on its tracker, so it can only go where that tracker has a state. A GitHub issue is open or closed: drag it to **Done** or **Canceled** to close it, or back to an open column to reopen it.
- **Import**: **Sources → Import** copies those open issues onto the board, where they move through every column. Each copy links back to its original and takes its place on the board. The original is not changed, and later edits on either side do not carry over.

## Boards and agents

Board issues are ordinary issues to an agent. It can list, read, file, comment on and move them, and link them to its thread, with the same tools it uses for GitHub or Linear. A project's board is where an agent files an issue when you don't name a tracker; name the repository to file on GitHub instead.

Priority and cycle are stored as labels (`priority:high`, `cycle:Sprint 4`), so an agent sets them by labelling an issue.

## When shipping stops

Approving work tells its agent to push or merge it and close the issue. If that fails (a merge conflict, a failing check, a missing permission), the card stays in **In Review** with a red **Shipping stopped** mark, and the agent's explanation is in the issue's activity.

- **Fix and ship** sends the agent back to fix the cause (update the branch and resolve conflicts, fix failing checks) and ship again. The mark clears once it reaches **Done**.
- **Mark done** closes it when you shipped it yourself or no longer need it shipped.
- **Request changes** sends it back for more work.

If the agent cannot fix it alone, for example a missing sign-in or branch protection, it says what you need to do instead of forcing it.

## Reviews

With autopilot on, an AI reviewer checks finished work. When it passes and the board waits for you, the card shows **AI approved · needs you**: open it and approve it or request changes. The mark clears when the work goes round again.

A card reaches **Done** only when its work ships: its pull request merges, or its agent pushes approved work. Settling a thread, by hand or automatically, does not move its card.

When a card reaches **Done**, however it got there, the board settles every thread that worked on or reviewed it. An agent still running, such as the one that just shipped it, is settled when its turn ends.

## Shipping

While approved work is being pushed and merged, its card shows **Shipping…**, including while the agent waits for checks to pass. It moves to **Done** once the pull request merges. Approving stops any AI review of the same work that is still running.

**Hand to agent** on an issue that already has an agent sends the work back to that agent, which still has the branch and the earlier rounds, rather than starting a second one.
