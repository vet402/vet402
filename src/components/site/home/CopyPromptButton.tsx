"use client";

import { useEffect, useRef, useState } from "react";
import { track } from "@/lib/analytics";

/** Copies `text`. When the browser refuses the clipboard, the text opens in a box to select by hand. */
export function CopyPromptButton({
  text,
  label,
  copiedLabel = "Copied",
  className,
  fallbackClassName,
}: {
  text: string;
  label: string;
  copiedLabel?: string;
  className: string;
  fallbackClassName?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const manualRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (state !== "copied") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);

  async function copy() {
    track("snippet_copy");
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("manual");
      queueMicrotask(() => manualRef.current?.focus());
    }
  }

  return (
    <>
      <button type="button" className={className} onClick={() => void copy()}>
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
          {state === "copied" ? (
            <path d="M3 8.5 6.5 12 13 4.5" />
          ) : (
            <>
              <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
              <path d="M10.5 3H4a1.5 1.5 0 0 0-1.5 1.5V11" />
            </>
          )}
        </svg>
        <span aria-live="polite">{state === "copied" ? copiedLabel : label}</span>
      </button>
      {state === "manual" ? (
        <textarea
          ref={manualRef}
          className={fallbackClassName}
          readOnly
          rows={6}
          value={text}
          aria-label="Select and copy this text"
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : null}
    </>
  );
}
