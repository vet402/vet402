// ============================================================
// リポの中の文字列（コードの 1 行・ファイル名・助言の要約）を答えに載せる形にする。
// 入口: safeExcerpt、safeRepoText。
//
// 秘密らしい値は [hidden] にする。0x + 40 桁（受取先やトークンの番地）は公開の値なので残す。
// ============================================================
export const HIDDEN = "[hidden]";
export const EXCERPT_MAX_CHARS = 120;

const SECRET_VALUES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----.*/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
  /\b(?:sk|pk|rk|whsec|ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|xox[a-z]|hf|AKIA|ASIA|AIza)[-_]?[A-Za-z0-9_-]{12,}/g,
  /\bbearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /:\/\/[^/\s:@"'`]*:[^/\s@"'`]+@/g,
  /(?:0x)?[0-9a-fA-F]{64,}/g,
];

/** name = "value" where the name says it is a secret. The value goes, the name stays. */
const SECRET_ASSIGNMENT =
  /((?:secret|private|passw|pwd|token|credential|mnemonic|seed|signer|api_?-?key|access_?-?key|auth)[A-Za-z0-9_-]{0,40}["'`]?\s*(?:[:=]|\?\?|\|\|)+\s*)(["'`])(?!\2)(?:(?!\2).)+\2?/gi;
/** The same name, then a call or fallback, then a literal: env.PRIVATE_KEY || "0xabc". */
const SECRET_FALLBACK =
  /((?:secret|private|passw|credential|mnemonic|seed|api_?-?key|access_?-?key)[A-Za-z0-9_-]{0,40}[^"'`]{0,60})(["'`])((?:(?!\2).){8,})\2?/gi;
/** Twelve or more plain lowercase words in a row read as a wallet recovery phrase. */
const PHRASE = /\b(?:[a-z]{3,8} ){11,}[a-z]{3,8}\b/g;
/** Long unbroken runs of letters and digits mixed, such as base58 and base64 keys. */
const LONG_RUN = /[A-Za-z0-9+/_=-]{40,}/g;
/** In a file name "/" separates folders, so a long path is no key. */
const LONG_RUN_IN_PATH = /[A-Za-z0-9+_=-]{40,}/g;

export function hideSecrets(text: string, longRun = LONG_RUN): string {
  let out = text;
  for (const re of SECRET_VALUES) out = out.replace(re, HIDDEN);
  out = out.replace(SECRET_ASSIGNMENT, (_m, head: string, q: string) => `${head}${q}${HIDDEN}${q}`);
  out = out.replace(SECRET_FALLBACK, (_m, head: string, q: string) => `${head}${q}${HIDDEN}${q}`);
  out = out.replace(PHRASE, HIDDEN);
  return out.replace(longRun, (run) => (/^0x[0-9a-fA-F]{40}$/.test(run) || !(/\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run)) ? run : HIDDEN));
}

function flat(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  const cps = Array.from(text);
  return cps.length > max ? `${cps.slice(0, max - 3).join("")}...` : text;
}

/** hasInstructions: the same pattern check the MCP uses on seller descriptions. A line that matches is left out. */
export function safeExcerpt(line: string, hasInstructions: (text: string) => boolean): string {
  const text = flat(line);
  if (hasInstructions(text)) return "[redacted]";
  return clip(hideSecrets(text), EXCERPT_MAX_CHARS);
}

export function safeRepoText(text: string, max: number, hasInstructions: (text: string) => boolean): string {
  const one = flat(text);
  return hasInstructions(one.replace(/[-_./]+/g, " ")) ? "[redacted]" : clip(hideSecrets(one, LONG_RUN_IN_PATH), max);
}
