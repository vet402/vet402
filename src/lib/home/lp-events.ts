/** The sample rows and the workbench sit in different parts of the page. They talk through one window event. */
export type WorkbenchAsk = { path: string; subject: string };
export const WORKBENCH_ASK = "lp-workbench-ask";

export function askWorkbench(detail: WorkbenchAsk): void {
  window.dispatchEvent(new CustomEvent<WorkbenchAsk>(WORKBENCH_ASK, { detail }));
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById("lp-check")?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
}
