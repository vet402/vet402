// Which files the static rules read. Shared by the local scan (collect.ts) and by vet402.com's GitHub repository check.
export const SOURCE_EXT: ReadonlySet<string> = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py"]);
export const SKIP_DIR: ReadonlySet<string> = new Set(["node_modules", "dist", ".git", ".next", "coverage", ".turbo", "build"]);

/** Languages x402 sellers are written in that no rule reads yet. Reported as not checked. */
const UNREAD_LANGUAGE_EXT: ReadonlySet<string> = new Set([
  ".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs", ".swift", ".sol", ".ex", ".exs", ".vue", ".svelte",
]);

export type SourcePathKind = "source" | "skipped_directory" | "unsupported_language" | "other";

export function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot);
}

/** rel uses "/" separators and is relative to the scanned root. */
export function classifySourcePath(rel: string): SourcePathKind {
  const ext = extensionOf(rel);
  const isSource = SOURCE_EXT.has(ext);
  if (!isSource && !UNREAD_LANGUAGE_EXT.has(ext)) return "other";
  if (inSkippedDirectory(rel)) return "skipped_directory";
  return isSource ? "source" : "unsupported_language";
}

export function inSkippedDirectory(rel: string): boolean {
  const parts = rel.split("/");
  parts.pop();
  return parts.some((p) => SKIP_DIR.has(p));
}

/** Test files describe wrong input on purpose, so a hit there says nothing about the running seller. */
export function isTestPath(rel: string): boolean {
  return (
    /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures|spec|e2e)\//i.test(rel) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(rel) ||
    /(?:^|\/)(?:test_[^/]+|[^/]+_test|conftest)\.py$/i.test(rel)
  );
}
