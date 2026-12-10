/** Browser canvas limits: no side over 16,384 px and about 100 megapixels in all. */
const MAX_SIDE = 16_384;
const MAX_AREA = 100_000_000;
const PNG_RATIO = 2;

/** The PNG pixel ratio: 2×, lowered so the image stays within the canvas limits. */
export function pngPixelRatio(width: number, height: number): number {
  let ratio = PNG_RATIO;
  const side = Math.max(width, height);
  if (side > 0) ratio = Math.min(ratio, MAX_SIDE / side);
  const area = width * height;
  if (area > 0) ratio = Math.min(ratio, Math.sqrt(MAX_AREA / area));
  return ratio;
}

const REFUSED = '\\/:*?"<>|';

/** `<db>[-<schema>]-erd.<ext>`, with characters file systems refuse (and controls) as `_`. */
export function exportFileName(db: string, schema: string | null, ext: "png" | "svg"): string {
  const base = schema === null ? db : `${db}-${schema}`;
  const safe = [...base].map((char) => (char < " " || REFUSED.includes(char) ? "_" : char));
  return `${safe.join("")}-erd.${ext}`;
}

/** The corner stamp: where the diagram is from and the local date it was exported. */
export function stampText(db: string, schema: string | null, date: Date): string {
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, i) => String(part).padStart(i === 0 ? 4 : 2, "0"))
    .join("-");
  return `${schema === null ? db : `${db} · ${schema}`} · ${day}`;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const EXPORT_PADDING = 32;
/** Room under the nodes for the stamp. */
export const STAMP_HEIGHT = 32;

/** The image size and the viewport transform that fit every node, plus the stamp below them. */
export function exportFrame(bounds: Bounds): { width: number; height: number; transform: string } {
  const width = Math.ceil(bounds.width + EXPORT_PADDING * 2);
  const height = Math.ceil(bounds.height + EXPORT_PADDING * 2 + STAMP_HEIGHT);
  const x = EXPORT_PADDING - bounds.x;
  const y = EXPORT_PADDING - bounds.y;
  return { width, height, transform: `translate(${x}px, ${y}px) scale(1)` };
}
