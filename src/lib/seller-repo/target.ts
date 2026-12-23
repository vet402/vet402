// ============================================================
// 公開 GitHub リポの指定（URL・枝やタグや commit・フォルダ）を読む。外へは出ない。
// 入口: parseRepoTarget。
//
// 受けるのは https://github.com/{owner}/{repo} と、その /tree/{ref}/{folder}・/commit/{sha} だけ。
// ここで作った owner・repo・ref だけが github.ts の URL と要求の本文に入る（呼び手の文字列をそのまま送らない）。
// ============================================================
export type RepoTarget = {
  owner: string;
  repo: string;
  /** ref the caller named, or null for the default branch. */
  ref: string | null;
  /** Folder below the repository root without slashes at the ends, or null for the whole repository. */
  path: string | null;
  /** Set for /tree/a/b/c: a branch name can hold slashes, so ref and folder are told apart with the list of refs. */
  tree: string[] | null;
};

export type RepoTargetError = "invalid_repo_url" | "invalid_repo_ref" | "invalid_repo_path";

const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
export const FULL_SHA = /^[0-9a-f]{40}$/;
const REF = /^[A-Za-z0-9_@+][A-Za-z0-9._@+/-]{0,199}$/;
/** Refs tried for one /tree/ URL. */
const MAX_REF_SEGMENTS = 6;

export function isRepoName(owner: string, repo: string): boolean {
  return OWNER.test(owner) && REPO.test(repo) && repo !== "." && repo !== "..";
}

function isRef(ref: string): boolean {
  return REF.test(ref) && !ref.includes("..") && !ref.includes("//") && !ref.endsWith("/");
}

function folderOf(raw: string): string | null | "invalid" {
  const path = raw.replace(/^\/+|\/+$/g, "");
  if (path === "") return null;
  if (path.length > 300 || /[\u0000-\u001f\u007f\\]/.test(path)) return "invalid";
  if (path.split("/").some((p) => p === "" || p === "." || p === "..")) return "invalid";
  return path;
}

export function parseRepoTarget(input: { url?: string; ref?: string; path?: string }): RepoTarget | { error: RepoTargetError } {
  const raw = (input.url ?? "").trim();
  // URL() drops tabs and newlines and resolves "..", so look at the text the caller sent first.
  if (raw.length > 2048 || !/^https:\/\/(?:www\.)?github\.com\//i.test(raw) || /[\s\\]/.test(raw)) return { error: "invalid_repo_url" };
  let url: URL;
  let parts: string[];
  try {
    url = new URL(raw);
    parts = url.pathname.split("/").filter((p) => p !== "").map((p) => decodeURIComponent(p));
  } catch {
    return { error: "invalid_repo_url" };
  }
  if (!/^(?:www\.)?github\.com$/.test(url.hostname) || url.port !== "" || url.username !== "" || url.password !== "") {
    return { error: "invalid_repo_url" };
  }
  const [owner = "", repoRaw = "", kind, ...rest] = parts;
  const repo = repoRaw.replace(/\.git$/, "");
  if (!isRepoName(owner, repo)) return { error: "invalid_repo_url" };

  let ref: string | null = null;
  let tree: string[] | null = null;
  if (kind === "tree" && rest.length > 0) tree = rest;
  else if (kind === "commit" && rest.length === 1 && FULL_SHA.test(rest[0])) ref = rest[0];
  else if (kind !== undefined) return { error: "invalid_repo_url" };

  const argRef = (input.ref ?? "").trim();
  if (argRef !== "") {
    if (ref !== null || tree !== null || !isRef(argRef)) return { error: "invalid_repo_ref" };
    ref = argRef;
  }
  let path: string | null = null;
  if ((input.path ?? "").trim() !== "") {
    const folder = folderOf(input.path!.trim());
    if (folder === "invalid" || (tree !== null && tree.length > 1)) return { error: "invalid_repo_path" };
    path = folder;
  }
  if (tree !== null) {
    if (!isRef(tree[0])) return { error: "invalid_repo_ref" };
    if (folderOf(tree.join("/")) === "invalid") return { error: "invalid_repo_path" };
    if (FULL_SHA.test(tree[0])) return { owner, repo, ref: tree[0], path: tree.slice(1).join("/") || path, tree: null };
  }
  return { owner, repo, ref, path, tree };
}

/** Ref names to look up: the ref itself, or for /tree/ each prefix that could be a branch or tag, longest first. */
export function refCandidates(t: RepoTarget): { ref: string; path: string | null }[] {
  if (t.ref !== null) return [{ ref: t.ref, path: t.path }];
  if (t.tree === null) return [];
  const out: { ref: string; path: string | null }[] = [];
  for (let n = Math.min(t.tree.length, MAX_REF_SEGMENTS); n >= 1; n--) {
    const ref = t.tree.slice(0, n).join("/");
    if (isRef(ref)) out.push({ ref, path: t.tree.slice(n).join("/") || t.path });
  }
  return out;
}
