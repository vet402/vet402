"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Collapsible docs section: h2 stays visible in the summary; body loads layout only when open.
 * Hash links from DocsToc open the matching section (#id on <details>).
 */
export default function DocBodySection({
  id,
  title,
  className = "space-y-3 pt-4",
  defaultOpen = false,
  children,
}: {
  id: string;
  title: ReactNode;
  className?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const openFromHash = () => {
      const hash = window.location.hash.slice(1);
      if (hash === id && ref.current) ref.current.open = true;
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [id]);

  return (
    <details
      id={id}
      ref={ref}
      className="group mt-10 scroll-mt-32 border-0 first:mt-0"
      {...(defaultOpen ? { open: true } : {})}
    >
      {/* 2026-12-09: closed sections read as one even list (40px apart, a + on the right)
          instead of a section-gap and an "Expand this section" line under every heading. */}
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <h2 className="sec-head !mt-0 items-baseline">
          <span className="min-w-0 flex-1">{title}</span>
          <span aria-hidden="true" className="flex-none font-mono font-normal group-open:hidden">
            +
          </span>
          <span aria-hidden="true" className="hidden flex-none font-mono font-normal group-open:inline">
            −
          </span>
        </h2>
      </summary>
      <div className={className}>{children}</div>
    </details>
  );
}