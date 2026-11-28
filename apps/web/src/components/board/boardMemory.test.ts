import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { boardViewToRemember } from "./boardMemory";

describe("boardViewToRemember", () => {
  it("keeps the project, cycle and tracker choice, and drops the search", () => {
    expect(
      boardViewToRemember({
        boardEnvironmentId: "env-1" as EnvironmentId,
        boardProjectId: "project-1" as ProjectId,
        q: "header",
        cycle: "Sprint 4",
        boardOnly: true,
      }),
    ).toEqual({
      boardEnvironmentId: "env-1",
      boardProjectId: "project-1",
      cycle: "Sprint 4",
      boardOnly: true,
    });
  });

  it("remembers no project from half of one", () => {
    expect(boardViewToRemember({ boardProjectId: "project-1" as ProjectId })).toEqual({});
  });
});
