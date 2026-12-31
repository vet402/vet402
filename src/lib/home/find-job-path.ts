/** Plain-word job links on the home page. Spaces become hyphens, matching /find/<job>. */
export function findJobPath(job: string): string {
  const words = job.trim().toLowerCase().replace(/\s+/g, "-");
  return `/find/${words}`;
}
