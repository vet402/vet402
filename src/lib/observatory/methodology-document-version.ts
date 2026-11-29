/** Shown on /observatory/methodology and /trust (Neutrality). */
export const METHODOLOGY_DOCUMENT_VERSION = 3;
export const METHODOLOGY_LAST_CHANGED = "2026-11-02";

export function methodologyVersionLine(): string {
  return `Version ${METHODOLOGY_DOCUMENT_VERSION} · last changed ${METHODOLOGY_LAST_CHANGED}`;
}