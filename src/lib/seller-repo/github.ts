// ============================================================
// 公開 GitHub リポを鍵なしで読む（GitHub の API は使わない。1 時間 60 回の制限に当たらない道）。
// 入口: resolveCommit（git protocol v2 の ls-refs）、openArchive（codeload の tar.gz）。
//
// 関門: 行き先は GITHUB_HOSTS の 2 つだけ。転送は自分で辿り、1 回ごとに同じ検査を通す（redirect: "manual"）。
// 資格情報は送らない。だから非公開のリポは読めず、「見つからない」と同じ答えになる。
// ============================================================
import { FULL_SHA, isRepoName, refCandidates, type RepoTarget } from "./target";

export const GITHUB_HOSTS: ReadonlySet<string> = new Set(["github.com", "codeload.github.com"]);
const MAX_REDIRECTS = 3;
const MAX_REFS_BYTES = 1024 * 1024;
const USER_AGENT = "vet402.com-repo-check";

export type RepoReadCode = "repo_not_public" | "repo_ref_not_found" | "repo_path_not_found" | "repo_empty" | "github_unreadable" | "github_rate_limited";

export class RepoReadError extends Error {
  constructor(readonly code: RepoReadCode) {
    super(code);
    this.name = "RepoReadError";
  }
}

export function assertGithubUrl(url: URL): void {
  if (url.protocol !== "https:" || !GITHUB_HOSTS.has(url.hostname) || url.port !== "" || url.username !== "" || url.password !== "") {
    throw new RepoReadError("github_unreadable");
  }
}

async function githubFetch(start: string, init: RequestInit, doFetch: typeof fetch, signal: AbortSignal): Promise<{ res: Response; url: URL }> {
  let url = new URL(start);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertGithubUrl(url);
    let res: Response;
    try {
      res = await doFetch(url.href, {
        ...init,
        headers: { "user-agent": USER_AGENT, ...(init.headers as Record<string, string> | undefined) },
        redirect: "manual",
        cache: "no-store",
        credentials: "omit",
        signal,
      });
    } catch {
      throw new RepoReadError("github_unreadable");
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw new RepoReadError("github_unreadable");
      try {
        url = new URL(location, url);
      } catch {
        throw new RepoReadError("github_unreadable");
      }
      continue;
    }
    if (res.status === 200) return { res, url };
    await res.body?.cancel().catch(() => undefined);
    // Without credentials GitHub answers 401 for a repository that is private or does not exist.
    if (res.status === 401 || res.status === 404 || res.status === 451) throw new RepoReadError("repo_not_public");
    if (res.status === 429 || res.status === 403) throw new RepoReadError("github_rate_limited");
    throw new RepoReadError("github_unreadable");
  }
  throw new RepoReadError("github_unreadable");
}

const pkt = (line: string): string => (Buffer.byteLength(line) + 4).toString(16).padStart(4, "0") + line;

export function lsRefsBody(prefixes: readonly string[]): string {
  return pkt("command=ls-refs\n") + "0001" + pkt("peel\n") + pkt("symrefs\n") + prefixes.map((p) => pkt(`ref-prefix ${p}\n`)).join("") + "0000";
}

/** ref name to commit id (an annotated tag gives the commit it points at). symref-target of HEAD is under "HEAD target". */
export function parseLsRefs(body: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  let ended = false;
  while (at + 4 <= body.length) {
    const head = body.toString("latin1", at, at + 4);
    if (!/^[0-9a-f]{4}$/.test(head)) throw new RepoReadError("github_unreadable");
    const size = parseInt(head, 16);
    if (size < 4) {
      ended = size === 0;
      at += 4;
      continue;
    }
    if (at + size > body.length) throw new RepoReadError("github_unreadable");
    const line = body.toString("utf8", at + 4, at + size).replace(/\n$/, "");
    at += size;
    const m = line.match(/^([0-9a-f]{40}) (\S+)(.*)$/);
    if (!m) continue;
    out.set(m[2], m[3].match(/ peeled:([0-9a-f]{40})/)?.[1] ?? m[1]);
    const target = m[3].match(/ symref-target:refs\/heads\/(\S+)/)?.[1];
    if (m[2] === "HEAD" && target) out.set("HEAD target", target);
  }
  if (!ended) throw new RepoReadError("github_unreadable");
  return out;
}

async function readAll(res: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > max) throw new RepoReadError("github_unreadable");
      chunks.push(chunk);
    }
  } catch {
    throw new RepoReadError("github_unreadable");
  }
  return Buffer.concat(chunks);
}

export type ResolvedRepo = { owner: string; repo: string; commit: string; ref: string | null; path: string | null };

export async function resolveCommit(t: RepoTarget, doFetch: typeof fetch, signal: AbortSignal): Promise<ResolvedRepo> {
  if (t.ref !== null && FULL_SHA.test(t.ref)) return { owner: t.owner, repo: t.repo, commit: t.ref, ref: t.ref, path: t.path };
  const candidates = refCandidates(t);
  const prefixes = candidates.length === 0 ? ["HEAD"] : candidates.flatMap((c) => [`refs/heads/${c.ref}`, `refs/tags/${c.ref}`]);
  const { res, url } = await githubFetch(
    `https://github.com/${t.owner}/${t.repo}/git-upload-pack`,
    { method: "POST", headers: { "content-type": "application/x-git-upload-pack-request", "git-protocol": "version=2" }, body: lsRefsBody(prefixes) },
    doFetch,
    signal,
  );
  const refs = parseLsRefs(await readAll(res, MAX_REFS_BYTES));
  // A renamed repository redirects. Report and download the name GitHub sent the request to.
  const named = url.pathname.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?\/git-upload-pack$/);
  if (!named || !isRepoName(named[1], named[2])) throw new RepoReadError("github_unreadable");
  const [, owner, repo] = named;
  if (candidates.length === 0) {
    const commit = refs.get("HEAD");
    if (!commit) throw new RepoReadError("repo_empty");
    return { owner, repo, commit, ref: refs.get("HEAD target") ?? null, path: t.path };
  }
  for (const c of candidates) {
    const commit = refs.get(`refs/heads/${c.ref}`) ?? refs.get(`refs/tags/${c.ref}`);
    if (commit) return { owner, repo, commit, ref: c.ref, path: c.path };
  }
  throw new RepoReadError("repo_ref_not_found");
}

export async function openArchive(r: ResolvedRepo, doFetch: typeof fetch, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
  if (!isRepoName(r.owner, r.repo) || !FULL_SHA.test(r.commit)) throw new RepoReadError("github_unreadable");
  const { res } = await githubFetch(`https://codeload.github.com/${r.owner}/${r.repo}/tar.gz/${r.commit}`, { method: "GET" }, doFetch, signal).catch((error) => {
    // The repository was readable a moment ago or a commit id was given: a 404 here is about the commit.
    if (error instanceof RepoReadError && error.code === "repo_not_public" && r.ref !== null && FULL_SHA.test(r.ref)) throw new RepoReadError("repo_ref_not_found");
    throw error;
  });
  if (!res.body) throw new RepoReadError("github_unreadable");
  return res.body as unknown as AsyncIterable<Uint8Array>;
}
