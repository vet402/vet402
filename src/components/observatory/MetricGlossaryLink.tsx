import type { ReactNode } from "react";
import Link from "next/link";
import { glossaryHref, metricById } from "@/lib/observatory/metrics-glossary";

/**
 * Links a metric display name to /observatory/glossary#id.
 */
export function MetricGlossaryLink({
  id,
  className,
  children,
}: {
  id: string;
  className?: string;
  children?: ReactNode;
}) {
  const m = metricById(id);
  if (!m) return <span className={className}>{children ?? id}</span>;
  return (
    <Link href={glossaryHref(id)} className={className ?? "underline hover:decoration-2"}>
      {children ?? m.name}
    </Link>
  );
}