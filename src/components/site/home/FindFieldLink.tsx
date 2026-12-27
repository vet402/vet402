"use client";

import type { MouseEvent, ReactNode } from "react";

const FIELD_ID = "lp-paste-url";

export function FindFieldLink({ className, children }: { className: string; children: ReactNode }) {
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    const field = document.getElementById(FIELD_ID);
    if (!(field instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (window.location.hash !== `#${FIELD_ID}`) {
      history.pushState(null, "", `#${FIELD_ID}`);
    }
    field.scrollIntoView({ block: "center", inline: "nearest" });
    field.focus({ preventScroll: true });
  }

  return (
    <a href={`#${FIELD_ID}`} className={className} onClick={onClick}>
      {children}
    </a>
  );
}
