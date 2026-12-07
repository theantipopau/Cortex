import { describe, it, expect } from "vitest";
import { projectName } from "../shared";

describe("projectName", () => {
  it("shows the last path segment, temp for scratch folders", () => {
    expect(projectName("E--SampleProject")).toBe("SampleProject");
    expect(projectName("F--AI-app")).toBe("AI-app");
    expect(projectName("C--Users-alice-AppData-Local-Temp-claude-F--AI-app")).toBe("temp");
    expect(projectName("harbor-lights")).toBe("harbor-lights");
    expect(projectName("C:\\Users\\x\\proj")).toBe("proj");
  });
});
