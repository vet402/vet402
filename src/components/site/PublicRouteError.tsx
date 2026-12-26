"use client";

import { DocErrorPanel } from "@/components/site/DocRouteFallback";
import { isPublicRecordsUnavailableError } from "@/lib/public/records-read-errors";

/** 公開 app 配下の error.tsx 共通。台帳読み失敗は digest で条件2を出す。 */
export function PublicRouteError({
  error,
  reset,
  title,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  title: string;
}) {
  const recordsUnread = isPublicRecordsUnavailableError(error);
  return (
    <DocErrorPanel error={error} reset={reset} title={title} recordsUnread={recordsUnread} />
  );
}