"use client";

import { PublicRouteError } from "@/components/site/PublicRouteError";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <PublicRouteError error={error} reset={reset} title="this endpoint's record" />;
}
