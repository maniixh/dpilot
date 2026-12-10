/** True when a navigation would leave the page the unsaved changes live on. */
export function isLeaving(dirty: boolean, fromPath: string, toPath: string): boolean {
  if (!dirty) return false;
  const bare = (path: string) => (path.split(/[?#]/)[0] ?? "").replace(/\/+$/, "");
  return bare(fromPath) !== bare(toPath);
}
