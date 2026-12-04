# The board fork

This checkout is upstream T3 Code plus one feature: a built-in issue board for every project. It
is a personal build. It is not published anywhere, because T3 Code's name and branding are not
ours to distribute (see [TRADEMARK.md](../TRADEMARK.md)).

## What the fork adds

- **A board tracker** on the server ([BoardIssueTracker.ts](../apps/server/src/issue/BoardIssueTracker.ts),
  [BoardIssueStore.ts](../apps/server/src/issue/BoardIssueStore.ts)). It implements the same
  tracker port as GitHub and Linear, so the Issues page, thread links and the agent issue tools
  work on it unchanged. Its data lives in `board.sqlite` beside the server database, never in
  it: upstream owns the numbered migrations, and a table added there would collide with theirs.
- **Cards that follow the agent** ([BoardFlowReactor.ts](../apps/server/src/issue/BoardFlowReactor.ts)).
  A thread whose message names a board issue is linked to it. The issue moves to In Progress
  when that thread starts work, to In Review when the agent finishes its turn, and to Done when
  the thread is settled or its pull request merges.
- **Review, and an optional loop.** "Review with AI" starts an independent reviewer that posts a
  verdict as a comment; the reactor places the issue from that verdict (changes send it back to
  Todo). An `autopilot:review` or `autopilot:done` label, set at hand-off from the board's
  settings, makes the reactor start the reviewer itself and send findings back to the working
  thread, for at most three rounds; `done` also closes an issue that passes.
- **Progress on the original issue** ([BoardMirror.ts](../apps/server/src/issue/BoardMirror.ts)).
  The board lives on one Mac, so a card copied from GitHub (or Linear) shows its column on the
  issue it came from: a status of the same name where the repository has issue statuses, an
  `in progress` or `in review` label where it has not, and closed or reopened with the card.
- **A Board settings page** under Settings ([BoardSettingsPanel.tsx](../apps/web/src/components/board/BoardSettingsPanel.tsx)):
  device preferences, kept in local storage like the board's last view.
- **A Board page** in the web app ([components/board](../apps/web/src/components/board)), reached
  from the sidebar footer.
- **Shared constants** in [contracts/board.ts](../packages/contracts/src/board.ts). Priority and
  cycle are labels (`priority:high`, `cycle:Sprint 4`), so they need no change to the issue
  contract.

## Staying mergeable

Upstream lands hundreds of commits a week, so the fork touches as few upstream lines as it can.
New code goes in new files. The edits to upstream files are a handful of inserted lines:

| File                                                      | What is added                     |
| --------------------------------------------------------- | --------------------------------- |
| `apps/server/src/issue/IssueTrackerRegistry.ts`           | registers the board tracker       |
| `apps/server/src/issue/IssueService.ts`                   | binds every project to its board  |
| `apps/server/src/server.ts`                               | starts the board flow reactor     |
| `apps/web/src/components/settings/settingsSearch.ts`      | registers the Board settings page |
| `apps/web/src/components/settings/SettingsSidebarNav.tsx` | its sidebar icon                  |
| `apps/web/src/components/sidebar/SidebarChrome.tsx`       | one `<BoardSidebarItem />`        |
| `apps/web/src/components/sidebar/mainAppLocation.ts`      | `/board` is a utility page        |
| `apps/web/src/components/issue/issuePresentation.tsx`     | the board's name and icon         |
| `packages/contracts/src/index.ts`                         | exports `board.ts`                |

Keep it that way. Before changing an upstream file, look for a way to do it from a file of the
fork's own. Never add a migration to `apps/server/src/persistence/Migrations`, never add an RPC
method, and never commit `apps/web/src/i18n/translations`: the build regenerates those catalogs.

## Updates

The installed app is built with a local update feed (`http://localhost:47613`), served from
`~/.t3-board/feed` by a launch agent. `fork/sync.sh` runs daily from a second launch agent:

Set `T3_BOARD_CHANNEL=nightly` in `~/.t3-board/env` to follow upstream's nightly builds as
well as its stable releases.

1. takes in new commits on `origin/board` when they only add to the checkout (board changes
   pushed from another Mac), then fetches upstream and finds the newest stable tag;
2. merges it into the `board` branch;
3. type-checks and runs the board's tests;
4. builds, signs and publishes the app to the feed.

The app's own **Update** button then offers the new version. If any step fails, the branch and
the feed are put back as they were, the installed app keeps working on the last good build, and
`~/.t3-board/status` says what happened.

| Status       | Meaning                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `up to date` | Nothing newer upstream.                                                                                                        |
| `published`  | A new build is in the feed.                                                                                                    |
| `conflict`   | Upstream changed lines the board also changes. Merge the tag by hand, then run `fork/sync.sh`.                                 |
| `failed`     | The merge was clean but the board no longer type-checks, passes its tests, or builds. `~/.t3-board/verify.log` has the output. |
| `blocked`    | The checkout was not clean or not on the `board` branch.                                                                       |

Run `fork/sync.sh` by hand at any time; `fork/sync.sh --force` rebuilds the current version.
Every build must be signed with the same Developer ID certificate, because an update only
installs over a build that carries the same identity. Without one, builds are signed for the
building Mac alone: the app runs, but its Update button cannot install a new build, so
`fork/install.sh` does instead (it waits for the app to quit, swaps it, and reopens it).

## Setting up on another Mac

Clone the fork to `~/t3code` (not under `~/Documents`, which background jobs cannot read), add
`upstream` (`https://github.com/pingdotgg/t3code.git`), install Vite+ and Rust, run `vp install`,
then `fork/build.sh <version of the newest stable tag>`, `fork/install.sh`, and
`fork/install-agents.sh`.
