import {
  boardLabelsToStore,
  boardReviewPrompt,
  boardReviewVerdict,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  BOARD_HAND_OFF_OPUS_MODEL,
  boardHandOffModelSelection,
  boardHandOffPrompt,
  boardModelChoices,
  boardHandOffTitle,
} from "./boardHandOff.logic";

const provider = (instanceId: string, driver: string, usable = true) =>
  ({
    instanceId,
    driver,
    enabled: usable,
    installed: true,
    status: usable ? "ready" : "error",
    models: [],
  }) as unknown as ServerProvider;

const CODEX_DEFAULT = { instanceId: "codex", model: "gpt-6" } as unknown as ModelSelection;

describe("boardHandOffModelSelection", () => {
  it("runs on Opus when a Claude provider can take it", () => {
    expect(
      boardHandOffModelSelection({
        preference: "opus",
        providers: [provider("codex", "codex"), provider("claudeAgent", "claudeAgent")],
        projectDefault: CODEX_DEFAULT,
      }),
    ).toEqual({ instanceId: "claudeAgent", model: BOARD_HAND_OFF_OPUS_MODEL });
  });

  it("falls back to the project's model without a usable Claude provider", () => {
    expect(
      boardHandOffModelSelection({
        preference: "opus",
        providers: [provider("codex", "codex"), provider("claudeAgent", "claudeAgent", false)],
        projectDefault: CODEX_DEFAULT,
      }),
    ).toEqual(CODEX_DEFAULT);
  });

  it("keeps the project's model when that is what was asked for", () => {
    expect(
      boardHandOffModelSelection({
        preference: "project",
        providers: [provider("claudeAgent", "claudeAgent")],
        projectDefault: CODEX_DEFAULT,
      }),
    ).toEqual(CODEX_DEFAULT);
  });
});

describe("the hand-off message", () => {
  it("names a board issue by its key, which is what links the thread to it", () => {
    const issue = {
      displayKey: "WEB-12",
      title: "Fix the header",
      url: "t3code://board/WEB/12",
      tracker: "board",
    };
    expect(boardHandOffPrompt(issue)).toContain("read_issue (key WEB-12)");
    expect(
      boardHandOffPrompt({ ...issue, copiedFrom: "https://github.com/o/r/issues/4" }),
    ).toContain("copy of https://github.com/o/r/issues/4");
    expect(boardHandOffTitle(issue)).toBe("WEB-12: Fix the header");
    expect(boardHandOffTitle({ displayKey: "WEB-1", title: "x".repeat(400) }).length).toBe(120);
  });

  it("names another tracker's issue by its address, which a bare number does not place", () => {
    expect(
      boardHandOffPrompt({
        displayKey: "#4",
        title: "Recheck",
        url: "https://github.com/o/r/issues/4",
        tracker: "github",
      }),
    ).toContain("read_issue (url https://github.com/o/r/issues/4)");
  });
});

describe("the review message", () => {
  const issue = { displayKey: "WEB-12", title: "Fix the header" };

  it("opens the way the server knows a reviewer by, and names the issue to read", () => {
    const prompt = boardReviewPrompt(issue);
    expect(prompt.startsWith("Independent review of WEB-12: Fix the header")).toBe(true);
    expect(prompt).toContain("read_issue (key WEB-12)");
    expect(prompt).not.toContain("{key}");
    expect(prompt).toContain('"Verdict: changes needed"');
  });

  it("points the reviewer at the project's own review rules", () => {
    expect(boardReviewPrompt(issue)).toContain("REVIEW.md");
  });
});

describe("boardReviewVerdict", () => {
  it("reads the first line of a review, however it is dressed", () => {
    expect(boardReviewVerdict("Verdict: approve\n\nNothing found.")).toBe("approve");
    expect(boardReviewVerdict("**Verdict: changes needed**\n- blocker ...")).toBe("changes");
    expect(boardReviewVerdict("## Verdict: Approve")).toBe("approve");
  });

  it("takes no other comment for a review", () => {
    expect(boardReviewVerdict("I think the verdict: approve is wrong")).toBeNull();
    expect(boardReviewVerdict("Looks good to me")).toBeNull();
  });
});

describe("boardLabelsToStore", () => {
  const stored = ["bug", "imported:acme/web#4", "autopilot:review"];

  it("keeps the board's bookkeeping when somebody edits an issue's tags", () => {
    expect(boardLabelsToStore(stored, ["enhancement"])).toEqual([
      "enhancement",
      "imported:acme/web#4",
      "autopilot:review",
    ]);
  });

  it("replaces autopilot when it is named, and clears it when asked to", () => {
    expect(boardLabelsToStore(stored, ["bug", "autopilot:done"])).toEqual([
      "bug",
      "autopilot:done",
      "imported:acme/web#4",
    ]);
    expect(boardLabelsToStore(stored, ["bug", "autopilot:off"])).toEqual([
      "bug",
      "imported:acme/web#4",
    ]);
  });
});

describe("boardModelChoices", () => {
  it("offers the models of usable providers only, each under its provider", () => {
    const withModels = (instanceId: string, usable: boolean, slugs: ReadonlyArray<string>) =>
      ({
        ...provider(instanceId, instanceId, usable),
        models: slugs.map((slug) => ({ slug, name: slug.toUpperCase(), isCustom: false })),
      }) as unknown as ServerProvider;
    const choices = boardModelChoices([
      withModels("claudeAgent", true, ["opus", "fable"]),
      withModels("codex", false, ["gpt"]),
    ]);
    expect(choices.map((choice) => choice.selection)).toEqual([
      { instanceId: "claudeAgent", model: "opus" },
      { instanceId: "claudeAgent", model: "fable" },
    ]);
    expect(choices[1]?.label).toBe("FABLE");
  });
});
