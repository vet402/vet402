"use client";

import { DocErrorPanel } from "@/components/site/DocRouteFallback";
import { isPublicRecordsUnavailableError } from "@/lib/public/records-read-errors";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const recordsUnread = isPublicRecordsUnavailableError(error);
  return (
    <DocErrorPanel error={error} reset={reset} title="this page" recordsUnread={recordsUnread} />
  );
}