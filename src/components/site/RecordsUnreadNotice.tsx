import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";

/** 台帳を読めなかった区画だけに置く。件数・表・No … と並べない。 */
export function RecordsUnreadNotice({ className }: { className?: string }) {
  return (
    <p className={className ?? "doc-p text-brand-lift"} role="status">
      {PUBLIC_RECORDS_UNREAD_COPY}
    </p>
  );
}