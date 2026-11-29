/** Preview-only routes: hidden on Vercel production (D5). */
export function previewRouteBlockedInProduction(): boolean {
  return process.env.VERCEL_ENV === "production";
}