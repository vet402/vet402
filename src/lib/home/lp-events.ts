/** The sample rows and the workbench sit in different parts of the page. They talk through one window event. */
export type WorkbenchAsk = { path: string; subject: string };
export const WORKBENCH_ASK = "lp-workbench-ask";

export function askWorkbench(detail: WorkbenchAsk): void {
  window.dispatchEvent(new CustomEvent<WorkbenchAsk>(WORKBENCH_ASK, { detail }));
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const box = document.getElementById("lp-check");
  box?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  // The answer appears up there, so the keyboard goes there too.
  box?.focus({ preventScroll: true });
}
