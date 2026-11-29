// ============================================================
// vet402 — 導線・段 2 の固定（2026-09-02 敵対的監査「導線」節への是正）。
//
// 監査所見 F1 / F8 / F9 と P2（LP 文言）を、ソース文字列で固定する。
//   F1  hero の主 CTA は製品の核＝endpoint 検証（観測所）へ。オーナー決定 2026-09-02。
//   F8  header の「Get API key」と nav 6 本にクリック計測がなかった。
//   F9  §4 の行動リンクが 16px のテキストリンクで、モバイルの当たり判定が足りない。
//   P2  npm スコープの自己矛盾・L2 語彙の方法論との不一致・書誌欄 Obsoletes。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("hero primary CTA opens the observatory; the methodology stays secondary", () => {
  const home = read("src/app/memo/page.tsx");
  const hero = home.slice(home.indexOf("Abstract</p>"), home.indexOf("dashbox mt-8"));
  assert.ok(hero.includes('position: "hero_observatory"'), "primary CTA is tracked as hero_observatory");
  assert.ok(hero.includes("Open the observatory"), "primary CTA label");
  assert.ok(hero.includes('position: "hero_method"'), "secondary CTA keeps its event position");
  assert.ok(hero.includes("Read the methodology"), "secondary CTA label unchanged");
  assert.ok(!hero.includes('position: "hero_verify"'), "payee lookup leaves the hero (§4 row carries it)");
  const primaryAt = hero.indexOf("hero_observatory");
  const secondaryAt = hero.indexOf("hero_method");
  assert.ok(primaryAt < secondaryAt, "primary is listed first");
});

test("abstract copy is unchanged", () => {
  const home = read("src/app/memo/page.tsx");
  assert.ok(
    home.includes(
      "vet402 buys from x402 endpoints, re-reads each payment on-chain, records what came\n            back, checks it against the seller&apos;s output declaration when there is one, and\n            publishes the results.",
    ),
  );
  // 2026-09-19 公開面監査 D2: 「Nothing on this site is an estimate.」は降ろした。
  // settledAmountPayeeOnly が settled の 44.7% あり、/observatory/state は同じ面で
  // 「同じ価格・同じ受取先の別 listing でも満たせる」と開示している——額と宛先だけの
  // 一致は推定である。実装が実際に保証しているのは「証拠の強さを添えて出す・弱いものを
  // 強いほうへ丸めない」で、抽象のコピーはそちらに合わせた。元の文へ戻さない。
  assert.ok(!home.includes("Nothing on this site is an estimate.</strong>"));
  // 2026-09-19 独立レビュー W3: 初稿の "Each figure here carries the strength of the
  // evidence behind it" は LP が保証していない（LP が出す L1 の数字は endpointsSettled
  // 1 本で、証拠の層はこの面に無い）。実装が保証しているのは「丸めない・層ごとに件数を
  // 公開する」だけなので、そこまでに狭めた。
  assert.ok(!home.includes("Each figure here carries the strength of the evidence"));
  assert.ok(
    home.includes(
      "A weaker tier of evidence is not rounded up into a stronger one: the settlements\n              vet402 bound to its own signature and the ones matched on amount and payee alone are\n              published as separate counts.",
    ),
  );
});

test("DESIGN.md records paste-first home (2026-11-21) instead of the old freeze", () => {
  const design = read("DESIGN.md");
  assert.ok(!design.includes("“Read the methodology” / “Verify a payee now”) are not to be redesigned"));
  assert.match(design, /paste-and-check only/);
  assert.match(design, /2026-11-21/);
});

test("§4 action links render as 44px secondary buttons with their events intact", () => {
  const home = read("src/app/memo/page.tsx");
  const itemRow = home.slice(home.indexOf("function ItemRow("));
  assert.match(itemRow, /buttonClass\(\{\s*variant: "secondary",\s*size: "sm"/);
  assert.ok(itemRow.includes("min-h-11"), "44px hit area on the §4 action");
  assert.ok(home.includes('position: "s4_observatory"'));
  assert.ok(home.includes('position: "s4_payee"'));
});

test("header signup and nav are click-tracked", () => {
  const header = read("src/components/site/SiteHeader.tsx");
  assert.ok(header.includes("TrackedLink"), "header imports TrackedLink");
  assert.ok(header.includes('position: "header_signup"'));
  assert.ok(header.includes('position: "drawer_signup"'));
  assert.match(header, /event="nav_click"/);
  assert.ok(!/<Link href="\/signup"/.test(header), "no untracked signup link remains");
});

test("LP §4 names @vet402 as the canonical npm scope and @vouchscore as the former name", () => {
  const home = read("src/app/memo/page.tsx");
  assert.ok(!home.includes("scope is the only one that"));
  assert.match(home, /@vet402\/\*/);
  assert.match(home, /canonical scope/);
  assert.match(home, /@vouchscore\/\*/);
  assert.match(home, /former name, same publisher/);
});

test("LP §2 uses the methodology's L2 vocabulary", () => {
  const home = read("src/app/memo/page.tsx");
  assert.ok(home.includes('output: "match / mismatch / no_declaration / not_checked"'));
  assert.ok(!home.includes('"conform / mismatch / undeclared"'));
});

test("RFC header points to how the older score relates to L0–L2 (no bare 'trust scores', not Obsoletes)", () => {
  const memoMeta = read("src/components/site/home/MemoPageMeta.tsx");
  // 2026-09-29 ペルソナ監査: 先頭画面の「Updates: trust scores」は score を信頼の保証と読ませた
  assert.ok(memoMeta.includes("How the older score relates to L0–L2"));
  assert.ok(!memoMeta.includes("Updates: trust scores"));
  assert.ok(!memoMeta.includes("Obsoletes: trust scores"));
});
