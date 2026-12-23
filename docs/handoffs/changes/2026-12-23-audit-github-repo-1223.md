## 2026-12-23 公開 GitHub リポの受け取りコードを点検する MCP の道具 check_github_repo

- **何を**: リモートの MCP に `check_github_repo` を足す（`src/lib/mcp/check-github-repo.ts`・`src/lib/seller-repo/`）。公開リポの URL を受け、`npx vet402 audit` と同じ規則の当たりと、lockfile にある x402 の SDK の版を OSV の公表済みの脆弱性と比べた結果を返す。手元の `audit --advisories` にも同じ照合を足す（npm の公開は別）。`/legal/privacy` に GitHub と OSV を足す（オーナー承認 2026-12-23 08:35）。
- **なぜ**: 売り手が、手元に何も入れずに受け取りコードと SDK の版を確かめられるようにする（計画 J3 #21・#23）。
- **影響**: 送り先は github.com・codeload.github.com・api.osv.dev の 3 つだけ。環境変数・DDL は無く、DB に書かない。リポのコードは実行しない。量はリポを書いた人が決められるので、行・ファイル・件数・時間に上限がある。計算は 20ms ごとにほかの要求へ番を渡し（`src/lib/seller-repo/turns.ts`）、同時に走るのは 1 つのサーバーで 2 件まで（超えたら `repo_check_busy`）。規則に正規表現を足す時は `packages/vet402/src/audit/scan-file.ts` の頭の決まり（1 行は 2,000 字まで、ファイル全体に当てる物は 1 回で読み終わる物だけ）に従い、最悪の入力を `tests/helpers/slow-repo-inputs.ts` に足す。commit の ID を渡された時は、枝・タグの先頭と一致した時だけ `commit_origin: branch_or_tag` になる。`tests/check-github-repo.test.ts` が確かめる。
