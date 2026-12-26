const FORBIDDEN_OG_WORDS = /\b(certified|guaranteed|safe|verified safe)\b/i;

export function ogCopyWithoutHostnames(text: string): string {
  return text.replace(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}\b/gi, " ");
}

export function assertOgCopyAllowed(text: string): void {
  const prose = ogCopyWithoutHostnames(text);
  if (FORBIDDEN_OG_WORDS.test(prose)) {
    throw new Error(`OG copy contains a forbidden word: ${text}`);
  }
  if (/\b(we|our|us)\b/i.test(prose)) {
    throw new Error(`OG copy must not use first-person plural: ${text}`);
  }
  if (/[;—–]/.test(text)) {
    throw new Error(`OG copy must not use em-dash or semicolon: ${text}`);
  }
}