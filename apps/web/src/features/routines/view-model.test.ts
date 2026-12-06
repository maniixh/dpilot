import { describe, expect, test } from "bun:test";
import { viewTabs } from "./view-model.ts";

describe("view tabs", () => {
  test("keeps the requested tab while the view's details are still unknown", () => {
    expect(viewTabs("dependencies", null)).toEqual({
      tabs: ["data", "columns", "definition", "dependencies"],
      active: "dependencies",
    });
    expect(viewTabs("columns", null)).toEqual({
      tabs: ["data", "columns", "definition"],
      active: "columns",
    });
  });

  test("shows Dependencies only when the engine reports them", () => {
    expect(viewTabs("dependencies", true).active).toBe("dependencies");
    expect(viewTabs("dependencies", false)).toEqual({
      tabs: ["data", "columns", "definition"],
      active: "data",
    });
    expect(viewTabs("definition", false).active).toBe("definition");
  });
});
