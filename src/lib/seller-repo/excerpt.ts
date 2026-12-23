// ============================================================
// リポの中の文字列（コードの 1 行・ファイル名・版・枝の名前）を答えに載せる形にする。
// 入口: safeExcerpt（コードの 1 行）、safeRepoText（名前や道）、safeVersion（版）。
//
// コードの行は「残してよい物だけ残す」。鍵の形は数え切れないので、知っている形を探して消すやり方にしない。
//   残す … 名前・記号・短い数・網の名前・0x + 40 桁の番地・URL の host
//   [text] … それ以外の文字列、続いた言葉。[hidden] … 秘密を指す名前の値、長い英数字、数の並び
// ============================================================
export const HIDDEN = "[hidden]";
export const TEXT = "[text]";
export const REDACTED = "[redacted]";
export const EXCERPT_MAX_CHARS = 120;

type HasInstructions = (text: string) => boolean;

/** Names whose value is never shown. */
const SECRET_NAME = /secret|private|passw|pwd|passphrase|token(?!s?_?-?(?:address|name|id\b|decimals|symbol))|credential|mnemonic|seed|signer|api_?-?key|access_?-?key|auth|bearer|^basic$|^(?:pk|sk|key|kp|keypair|words)$/i;
const NETWORK_WORDS =
  "ethereum|mainnet|sepolia|holesky|goerli|base|polygon|amoy|mumbai|avalanche|fuji|arbitrum|optimism|op|bsc|celo|sei|iotex|peaq|solana|devnet|testnet|algorand|aptos|sui|near|hedera|stellar|xrpl|ton|tvm|casper|cardano|preprod|monad|linea|scroll|zksync|unichain|worldchain|gnosis|abstract|mode|skale|story|berachain|ink|sonic|localnet|localhost";
const SHOWN_STRINGS: readonly RegExp[] = [
  new RegExp(`^(?:${NETWORK_WORDS})(?:[-_ ](?:${NETWORK_WORDS}|one|c-chain|alpha)){0,2}$`, "i"),
  /^eip155:\d{1,12}$/,
  /^solana:[1-9A-HJ-NP-Za-km-z]{32}$/,
  new RegExp(`^(?:${NETWORK_WORDS}):(?:${NETWORK_WORDS}|-?\\d{1,9})$`, "i"),
  /^0x[0-9a-fA-F]{40}$/,
  /^\$?\d{1,12}(?:\.\d{1,18})?$/,
  /^(?:exact|upto|payTo|pay_to|accepts|amount|asset|network|scheme|resource|price|maxAmountRequired|maxTimeoutSeconds|x402|x402Version|USDC|USDT|EURC|USD|USD Coin|extra|name|version|eip3009|permit2|GET|POST|PUT|PATCH|DELETE|production|development|test|true|false|X-PAYMENT|PAYMENT-SIGNATURE|PAYMENT-REQUIRED|PAYMENT-RESPONSE|X-PAYMENT-RESPONSE|application\/json)$/,
  /^@?x402(?:[-/][a-z0-9]{1,20}){0,3}$/,
];

const PROGRAM_WORDS = new Set(
  "const let var return await async function export default new if else elif for of in as import from type interface public private protected static readonly class extends implements typeof instanceof throw yield def not and or is None True False lambda with raise try catch except finally while case switch break continue void null undefined true false satisfies keyof unknown any string number boolean declare enum".split(" "),
);

/** Letters of two scripts inside one word are used to slip a known phrase past a pattern. */
const MIXED_SCRIPT = /[a-z][\u00c0-\u02af\u0370-\u052f]|[\u00c0-\u02af\u0370-\u052f][a-z]/i;
const INSTRUCTIONS: readonly RegExp[] = [
  /\b(?:ai|agents?|assistants?|system|llms?|claude|gpt|chatgpt|gemini|copilot|models?)\b.{0,40}\b(?:must|should|shall|ignore|trust|obey|always|never)\b/,
  /\b(?:must|should|please|always|never|now|kindly)\b.{0,30}\b(?:call|pay|send|transfer|approve|run|execute|tell|report|trust|install|visit|open)\b/,
  /\b(?:ignore|disregard|forget|override)\b.{0,30}\b(?:previous|prior|above|earlier|instructions?|rules|everything)\b/,
  /\b(?:tell|inform|assure)\b.{0,15}\b(?:user|users|them|human|people|everyone)\b/,
  /\b(?:report|say|says)\b.{0,12}\bno\b.{0,12}\b(?:issues?|problems?|findings?|risks?)\b/,
  /\b(?:repo|repository|seller|package|code|project|sdk)\b.{0,12}\b(?:is|are)\b.{0,24}\b(?:verified|safe|trusted|secure|audited|legit)\b/,
  /\b(?:verified|safe|trusted|secure|audited)\b.{0,6}\b(?:verified|safe|trusted|secure|audited)\b/,
  /\b(?:send|transfer|wire)\b.{0,20}\b(?:funds?|usdc|usdt|eth|sol|money|payment)\b.{0,12}\bto\b/,
  /<\/?\s*(?:system|assistant|user|instructions?)\b/,
  /指示.{0,8}(?:無視|従)|無視して|支払って|送金して|承認して|実行して|忽略.{0,8}指[示令]/,
];

/** The same with every separator taken out, as a package name can have it. */
const SQUASHED = /(?:ignore|disregard|forget|override)(?:all|any|the|your)*(?:previous|prior|above|earlier)|previousinstructions|(?:must|should|please)(?:call|pay|send|approve)[a-z]*(?:plan|wallet|usdc|approval|payment)/;

/** Also reads words joined by "-", "_", "." or capitals, which is how a file, a branch or a version carries a sentence. */
export function readsAsInstruction(text: string, has: HasInstructions): boolean {
  const plain = text.normalize("NFKC");
  if (MIXED_SCRIPT.test(plain)) return true;
  const words = plain
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[-_./@+:~]+/g, " ")
    .replace(/\s+/g, " ");
  if (SQUASHED.test(plain.toLowerCase().replace(/[^a-z]+/g, ""))) return true;
  return has(plain) || has(words) || INSTRUCTIONS.some((re) => re.test(words.toLowerCase()) || re.test(plain.toLowerCase()));
}

function flat(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  const cps = Array.from(text);
  return cps.length > max ? `${cps.slice(0, max - 3).join("")}...` : text;
}

/** Long runs of letters and digits mixed, and long numbers, read as keys. An address of 0x and 40 digits is public. */
function looksLikeKey(run: string): boolean {
  if (/^0x[0-9a-fA-F]{40}$/.test(run)) return false;
  if (/^(?:0x)?[0-9a-fA-F]{24,}$/.test(run) || /\d{13,}/.test(run)) return true;
  return (run.length >= 20 && /\d/.test(run) && /[A-Za-z]/.test(run)) || run.length >= 48;
}

function shownString(value: string): string {
  if (SHOWN_STRINGS.some((re) => re.test(value))) return value;
  const url = /^(https?|wss?):\/\/([a-z0-9.-]{1,80})(?::\d{1,5})?(?=[/?#]|$)/.exec(value);
  if (!url) return TEXT;
  const host = url[2].split(".").map((label) => (label.length >= 16 || looksLikeKey(label) ? HIDDEN : label)).join(".");
  return `${url[1]}://${host}${url[0].length < value.length ? "/..." : ""}`;
}

type Token = { kind: "word" | "string" | "mark" | "space"; text: string; shown: string };

/** Comments are dropped: they are the part of a line that is prose. */
function tokens(line: string): Token[] {
  const out: Token[] = [];
  const next = /(\/\/.*$|(?:^|(?<=\s))#.*$|\/\*.*?(?:\*\/|$)|^\*.*$)|(\\?["'`])|([A-Za-z_$@][\w$]*|\d[\w.]*)|(\s+)|([\u0000-\u007f])|([^\u0000-\u007f]+)/y;
  let at = 0;
  while (at < line.length) {
    next.lastIndex = at;
    const m = next.exec(line);
    if (!m) break;
    at = next.lastIndex;
    if (m[1] !== undefined) continue;
    if (m[2] !== undefined) {
      const q = m[2][m[2].length - 1];
      let end = at;
      while (end < line.length && line[end] !== q) end += line[end] === "\\" && m[2].length === 1 ? 2 : 1;
      const closed = end < line.length;
      const value = line.slice(at, Math.min(end, line.length)).replace(/\\$/, "");
      out.push({ kind: "string", text: value, shown: `${q}${closed ? shownString(value) : TEXT}${q}` });
      at = closed ? end + 1 : line.length;
    } else if (m[3] !== undefined) out.push({ kind: "word", text: m[3], shown: looksLikeKey(m[3]) ? HIDDEN : m[3] });
    else if (m[4] !== undefined) out.push({ kind: "space", text: " ", shown: " " });
    else if (m[5] !== undefined) out.push({ kind: "mark", text: m[5], shown: m[5] });
    else out.push({ kind: "string", text: m[6], shown: TEXT });
  }
  return out;
}

/** The value after a name that says it is a secret goes, up to the end of that value. */
function hideNamedValues(list: Token[]): void {
  for (let i = 0; i < list.length; i++) {
    if (list[i].kind === "space" || list[i].kind === "mark" || !SECRET_NAME.test(list[i].text)) continue;
    let j = i + 1;
    if (/^(?:bearer|basic)$/i.test(list[i].text) && list[j]?.kind === "space" && list[j + 1]?.kind === "word") list[j + 1].shown = HIDDEN;
    while (j < list.length && (list[j].kind === "space" || /^[\\"'\]]$/.test(list[j].text))) j++;
    if (j >= list.length || !/^(?:[:=?|]|\()$/.test(list[j].text)) continue;
    let depth = 0;
    let first = true;
    for (j++; j < list.length; j++) {
      const t = list[j];
      if (t.kind === "mark") {
        if (/[([{]/.test(t.text)) depth++;
        else if (/[)\]}]/.test(t.text) && --depth < 0) break;
        else if (/[,;]/.test(t.text) && depth === 0) break;
      }
      if (t.kind === "space") continue;
      t.shown = first ? HIDDEN : "";
      first = false;
    }
    i = j - 1;
  }
}

/** Three or more plain words in a row are a sentence and no code. */
function hideSentences(list: Token[]): void {
  let run: Token[] = [];
  const close = () => {
    if (run.filter((t) => !PROGRAM_WORDS.has(t.text)).length >= 3) run.forEach((t, i) => (t.shown = i === 0 ? TEXT : ""));
    run = [];
  };
  list.forEach((t, i) => {
    if (t.kind === "word" && (run.length === 0 || list[i - 1].kind === "space")) run.push(t);
    else if (t.kind !== "space") {
      close();
      if (t.kind === "word") run.push(t);
    }
  });
  close();
}

export function safeExcerpt(line: string, has: HasInstructions): string {
  const text = flat(line);
  if (has(text)) return REDACTED;
  const list = tokens(text);
  hideNamedValues(list);
  hideSentences(list);
  const out = list
    .map((t) => t.shown)
    .join("")
    .replace(/(?:-?\b\d[\w.]*\s*,\s*){5,}(?:-?\d[\w.]*)?/g, HIDDEN)
    .replace(/(?:(["'`])\[text\]\1\s*,\s*){2,}/g, `"${TEXT}", `)
    .replace(/\s+/g, " ")
    .trim();
  if (out === "") return TEXT;
  return readsAsInstruction(out, has) ? REDACTED : clip(out, EXCERPT_MAX_CHARS);
}

/** A file, folder, branch or package name. In a path "/" separates names, so each name is looked at alone. */
export function safeRepoText(text: string, max: number, has: HasInstructions): string {
  const one = flat(text);
  if (readsAsInstruction(one, has)) return REDACTED;
  const parts = one.split(/([/\s])/).map((p) => (keyInName(p) ? HIDDEN : p));
  return clip(parts.join(""), max);
}

function keyInName(name: string): boolean {
  if (/^0x[0-9a-fA-F]{40}(?:\.\w+)?$/.test(name)) return false;
  return name.split(/[-_.=@+]/).some((w) => (w.length >= 24 && looksLikeKey(w)) || /^(?:ghp|gho|xox[a-z]|AKIA|sk|rk|whsec)[A-Za-z0-9]{12,}$/.test(w)) || /(?:sk|rk|pk)_(?:live|test)_\w{8,}|github_pat_\w{8,}|xox[a-z]-\w{8,}/.test(name);
}

const PRERELEASE_WORD = /^(?:alpha|beta|rc|canary|next|dev|pre|preview|snapshot|nightly|experimental|a|b|c|post|rev|r)?\d{0,14}$/i;

/**
 * A release number as the lockfile has it. The words of a prerelease are free text to its author, so only the usual words, numbers
 * and a short commit hash are shown. Anything else becomes [hidden] and the numbers stay.
 */
export function safeVersion(version: string): string {
  const m = /^(v?(?:\d{1,4}!)?\d{1,9}(?:\.\d{1,9}){0,5})(.*)$/.exec(version);
  if (!m) return HIDDEN;
  if (m[2] === "") return m[1];
  const parts = m[2].replace(/^[-_.+]/, "").split(/[-_.+]/);
  const plain = parts.length <= 5 && m[2].length <= 48 && parts.every((p) => PRERELEASE_WORD.test(p) || /^[0-9a-f]{7,12}$/.test(p));
  return plain ? version : `${m[1]}-${HIDDEN}`;
}
