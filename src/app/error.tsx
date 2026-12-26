"use client";

import { PublicRouteError } from "@/components/site/PublicRouteError";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <PublicRouteError error={error} reset={reset} title="this page" />;
}