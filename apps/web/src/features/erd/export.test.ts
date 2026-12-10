import { describe, expect, test } from "bun:test";
import { exportFileName, exportFrame, pngPixelRatio, stampText } from "./export.ts";

describe("diagram export", () => {
  test("pngPixelRatio keeps 2 for small diagrams and lowers it past the side and area caps", () => {
    expect(pngPixelRatio(800, 600)).toBe(2);
    expect(pngPixelRatio(8192, 100)).toBe(2);
    // One side caps it: 16,384 / 10,000.
    expect(pngPixelRatio(10_000, 100)).toBeCloseTo(1.6384, 6);
    expect(pngPixelRatio(100, 20_000)).toBeCloseTo(0.8192, 6);
    // The area caps it: sqrt(100,000,000 / (8,000 × 8,000)) = 1.25.
    expect(pngPixelRatio(8000, 8000)).toBeCloseTo(1.25, 6);
    for (const [width, height] of [
      [10_000, 100],
      [8000, 8000],
      [40_000, 30_000],
      [16_384, 6103],
    ] as const) {
      const ratio = pngPixelRatio(width, height);
      expect(width * ratio).toBeLessThanOrEqual(16_384);
      expect(height * ratio).toBeLessThanOrEqual(16_384);
      expect(width * ratio * height * ratio).toBeLessThanOrEqual(100_000_000);
    }
    expect(pngPixelRatio(40_000, 30_000)).toBeLessThan(1);
    // An empty diagram has nothing to scale.
    expect(pngPixelRatio(0, 0)).toBe(2);
  });

  test("exportFileName includes the schema only when set", () => {
    expect(exportFileName("shop", null, "png")).toBe("shop-erd.png");
    expect(exportFileName("shop", "public", "svg")).toBe("shop-public-erd.svg");
    // Characters a file system refuses are replaced.
    expect(exportFileName("a/b", "x:y", "png")).toBe("a_b-x_y-erd.png");
    expect(exportFileName("a\\b\n", null, "svg")).toBe("a_b_-erd.svg");
  });

  test("the stamp names the database, the schema when set, and the local date", () => {
    const date = new Date(2026, 0, 5, 23, 59);
    expect(stampText("shop", null, date)).toBe("shop · 2026-01-05");
    expect(stampText("shop", "public", date)).toBe("shop · public · 2026-01-05");
  });

  test("the frame fits the node bounds with padding and room for the stamp", () => {
    expect(exportFrame({ x: -100, y: 50, width: 400.5, height: 300 })).toEqual({
      width: 465,
      height: 396,
      transform: "translate(132px, -18px) scale(1)",
    });
  });
});
