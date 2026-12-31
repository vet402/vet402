// 承認の依頼 2 つが同じ買い物かを決める鍵（src/lib/approve/purchase-key.ts）の性質。
// npx tsx --test tests/approve-purchase-key.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { purchaseKey } from "../src/lib/approve/purchase-key";

const PLACE = "https://api.example.org/weather";
const same = (a: string, b: string) => assert.equal(purchaseKey(a), purchaseKey(b), `${a}\n${b}`);
const different = (a: string, b: string) => assert.notEqual(purchaseKey(a), purchaseKey(b), `${a}\n${b}`);

/** 種から決まる並べ替え（落ちた時に同じ並びで打ち直せる）。 */
function shuffled<T>(xs: T[], seed: number): T[] {
  const out = xs.slice();
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = Math.floor((s / 2147483648) * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
const query = (parts: string[]) => (parts.length ? `${PLACE}?${parts.join("&")}` : PLACE);

test("0 to 12 query parameters: every order gives one key, and a changed, added or removed parameter gives another", () => {
  for (let n = 0; n <= 12; n++) {
    const parts = Array.from({ length: n }, (_, i) => `p${i}=v${i}`);
    const url = query(parts);
    for (let seed = 1; seed <= 60; seed++) same(url, query(shuffled(parts, seed)));
    same(url, query(parts.slice().reverse()));
    different(url, query([...parts, "extra=1"]));
    for (let i = 0; i < n; i++) {
      different(url, query(parts.filter((_, j) => j !== i)));
      different(url, query(parts.map((p, j) => (j === i ? `${p}x` : p))));
    }
  }
});

test("a repeated name: the order of its values does not matter, and how many there are does", () => {
  for (let n = 2; n <= 12; n++) {
    const parts = Array.from({ length: n }, (_, i) => (i % 2 ? `id=${i}` : `tag=${i}`));
    for (let seed = 1; seed <= 40; seed++) same(query(parts), query(shuffled(parts, seed)));
  }
  different(query(["a=1", "a=2"]), query(["a=1", "a=1"]));
  different(query(["a=1", "a=1"]), query(["a=1"]));
  // 値は、自分の名前についたまま。
  different(query(["a=1", "b=2"]), query(["a=2", "b=1"]));
  different(query(["a=1&b=2"]), query(["a=1%26b%3D2"]));
});

test("letter case: the host ignores it, the path and the query keep it", () => {
  same(`${PLACE}?q=Tokyo`, "HTTPS://API.Example.ORG/weather?q=Tokyo");
  different(PLACE, "https://api.example.org/Weather");
  different(`${PLACE}?q=Tokyo`, `${PLACE}?q=tokyo`);
  different(`${PLACE}?q=1`, `${PLACE}?Q=1`);
});

test("percent encoding: one character written two ways is one key, in the path and in the query", () => {
  for (const [a, b] of [
    ["/a%2fb", "/a%2Fb"],
    ["/%7Euser", "/~user"],
    ["/%77eather", "/weather"],
    ["/caf%c3%a9", "/café"],
    ["/a b", "/a%20b"],
    ["/a(b),c:d@e|f;g=h&i", "/a%28b%29%2Cc%3Ad%40e%7Cf%3Bg%3Dh%26i"],
    // UTF-8 でないバイトや、16 進でない % が同じ path にあっても、ほかの文字はそろう。
    ["/%7Euser%FF(b)", "/~user%ff%28b%29"],
    ["/a%zz(b)", "/a%zz%28b%29"],
    ["/w?q=a+b", "/w?q=a%20b"],
    ["/w?q=%7e%2f", "/w?q=~/"],
    ["/w?%71=1", "/w?q=1"],
  ]) same(`https://api.example.org${a}`, `https://api.example.org${b}`);
  different("https://api.example.org/a%2Fb", "https://api.example.org/a/b");
  different("https://api.example.org/a%3Fb=1", "https://api.example.org/a?b=1");
  different("https://api.example.org/a%2541", "https://api.example.org/aA");
});

test("percent encoding, byte by byte: a character and its %XX are one key, and two different bytes never are", () => {
  const at = (x: string) => `https://api.example.org/a${x}b`;
  const hex = (n: number) => `%${n.toString(16).padStart(2, "0")}`;
  // 書かれたままだと URL の区切りになる文字と、区切りに読み替わる \\ は、%XX と別。
  const separators = new Set(["/", "?", "#", "\\"]);
  for (let n = 0x21; n < 0x7f; n++) {
    const char = String.fromCharCode(n);
    (separators.has(char) ? different : same)(at(char), at(hex(n)));
  }
  // path の 256 バイトと、2重に % で書いた 256 個と、区切りの / は、全部が別の鍵。引数の値の ASCII も同じ。
  const bytes = Array.from({ length: 256 }, (_, n) => hex(n));
  const paths = [...bytes, ...bytes.map((x) => x.replace("%", "%25")), "/", "//", ""].map(at);
  assert.equal(new Set(paths.map(purchaseKey)).size, paths.length);
  const values = [...bytes.slice(0, 128), ...bytes.slice(0, 128).map((x) => x.replace("%", "%25")), ""].map((x) => `${PLACE}?q=a${x}b&r=1`);
  assert.equal(new Set(values.map(purchaseKey)).size, values.length);
});

test("an internationalized host: every spelling of one host is one key", () => {
  const hosts = ["bücher.example", "BÜCHER.example", "xn--bcher-kva.example", "XN--BCHER-KVA.EXAMPLE", "b%C3%BCcher.example", "bu\u0308cher.example", "bücher。example", "bücher.example.", "bücher.example:443", "bücher.example:0443"];
  for (const a of hosts) for (const b of hosts) same(`https://${a}/w?a=1&b=2`, `https://${b}/w/?b=2&a=1#x`);
  different("https://bücher.example/w", "https://bucher.example/w");
  different("https://bücher.example/w", "https://bücher.example:8443/w");
});

test("a string that is not an https URL is compared as written", () => {
  assert.equal(purchaseKey("not a url"), "not a url");
  different("not a url", "not a URL");
});
