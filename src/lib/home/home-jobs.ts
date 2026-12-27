// The price limits of the search box, and the jobs it can list. No server code: the browser imports this.
export const HOME_LIMITS = ["0.01", "0.05", "0.25", "1.00"] as const;
export type HomeLimit = (typeof HOME_LIMITS)[number];
/** `from` is the smallest limit at which the search returns a seller for this job. */
export type HomeJob = { name: string; from: HomeLimit };

/** The names of the jobs that find a seller within the chosen limit. */
export function jobsWithin(jobs: readonly HomeJob[], limit: string): string[] {
  return jobs.filter((job) => Number(job.from) <= Number(limit)).map((job) => job.name);
}
