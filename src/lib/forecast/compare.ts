/** Plain UTF-16 order. localeCompare can differ between machines, and the report must be the same bytes everywhere. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
