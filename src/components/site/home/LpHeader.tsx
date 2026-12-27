"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import TrackedLink from "@/components/site/TrackedLink";
import { ReceiptSeal } from "@/components/site/home/LpMark";
import { LP_NAV } from "@/lib/home/lp-copy";
import { HOME_CONNECT_BUTTON } from "@/lib/og/home-copy";

export function LpHeader({ s }: { s: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    document.querySelector<HTMLElement>("#lp-menu a")?.focus();
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest("header")) setOpen(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", outside);
    };
  }, [open]);

  const links = LP_NAV.map((n) => (
    <a key={n.href} href={n.href} onClick={() => setOpen(false)}>
      {n.label}
    </a>
  ));
  return (
    <header className={s.bar}>
      <Link href="/" className={s.brand}>
        <ReceiptSeal tone="ALLOW" size={24} s={s} />
        vet402
      </Link>
      <nav aria-label="Main navigation" className={s.nav}>
        {links}
      </nav>
      <TrackedLink href="#lp-connect" event="home_cta" props={{ target: "connect_agent" }} className={`${s.btn} ${s.barCta}`}>
        {HOME_CONNECT_BUTTON}
      </TrackedLink>
      <button ref={button} type="button" className={s.menuBtn} aria-expanded={open} aria-controls="lp-menu" onClick={() => setOpen(!open)}>
        {open ? "Close" : "Menu"}
      </button>
      {open ? (
        <nav id="lp-menu" aria-label="Mobile navigation" className={s.menu}>
          {links}
        </nav>
      ) : null}
    </header>
  );
}
