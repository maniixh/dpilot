import { expect, test } from "bun:test";
import { menuPlacement } from "./RowMenu.tsx";

const viewport = { width: 1000, height: 800 };

test("opens below the button when there is room", () => {
  const anchor = { top: 100, bottom: 120, right: 300 };
  expect(menuPlacement(anchor, 120, viewport)).toEqual({ top: 124, right: 700 });
});

test("flips above the button when the bottom of the viewport is too close", () => {
  const anchor = { top: 740, bottom: 760, right: 300 };
  expect(menuPlacement(anchor, 120, viewport)).toEqual({ top: 616, right: 700 });
});

test("stays below when there is no more room above either", () => {
  const anchor = { top: 40, bottom: 60, right: 300 };
  expect(menuPlacement(anchor, 400, { width: 1000, height: 300 })).toEqual({
    top: 64,
    right: 700,
  });
});
