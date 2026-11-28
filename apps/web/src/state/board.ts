import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/**
 * One issue read on demand: the states another tracker's card can be moved to, or the body an
 * import copies. The issue pages read details as queries; the board asks only when it acts.
 */
export const boardIssueRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:board:issue-read",
  tag: WS_METHODS.issuesDetail,
});

/** The branch a project folder is on, asked when a hand-off needs a worktree cut from it. */
export const boardCheckoutStatus = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:board:checkout-status",
  tag: WS_METHODS.vcsRefreshStatus,
});
