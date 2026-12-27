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
    // Turning a phone sideways hides the Menu button, so the open menu goes with it.
    const wide = () => {
      if (window.innerWidth > 768) setOpen(false);
    };
    window.addEventListener("resize", wide);
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("resize", wide);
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
    <header
      className={s.bar}
      onBlur={(e) => {
        // Tabbing past the last link leaves the menu, so it does not stay open over the page.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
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
