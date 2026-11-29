"use client";

/**
 * SiteHeader — the running head of the document.
 *
 * 2026-08-13 vet402: rebuilt in the RFC plaintext world. The bar sits on the
 * ground colour (not on paper) so the sheet below reads as a separate object,
 * and it closes with the single navy rule that opens every RFC page.
 *
 * Vouch is Web3/stealth (pseudonymous), English-only, so no product name
 * localization or language switcher is needed here.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { Wordmark } from "@/components/site/Wordmark";
import TrackedLink from "@/components/site/TrackedLink";

export type SiteHeaderNavItem = { label: string; href: string };

/** Fixed nav order on every marketing page (2026-11-29 owner D2). */
export const SITE_HEADER_NAV_ITEMS: readonly SiteHeaderNavItem[] = [
  { label: "Check", href: "/#lp-paste-url" },
  { label: "Records", href: "/observatory" },
  { label: "Docs", href: "/docs/api" },
  { label: "Pricing", href: "/pricing" },
  { label: "Dashboard", href: "/dashboard/login" },
  { label: "Get API key", href: "/signup" },
];

function currentNav(pathname: string, href: string): "page" | undefined {
  if (href.includes("#")) return undefined;
  if (pathname === href || (href !== "/" && pathname.startsWith(`${href}/`))) return "page";
  return undefined;
}

function SiteHeaderMobileMenu({ pathname, items }: { pathname: string; items: readonly SiteHeaderNavItem[] }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const closeMenu = useCallback(() => setMobileOpen(false), []);

  const onEscape = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMobileOpen(false);
        menuButtonRef.current?.focus();
      }
    },
    [],
  );

  useEffect(() => {
    if (!mobileOpen) return;
    const firstLink = menuRef.current?.querySelector("a");
    firstLink?.focus();
  }, [mobileOpen]);

  return (
    <>
      <button
        ref={menuButtonRef}
        type="button"
        className="site-header-menu-trigger md:hidden -mr-2 flex h-11 w-16 items-center justify-end text-[0.84375rem] text-brand-deep"
        aria-expanded={mobileOpen}
        aria-controls={menuId}
        aria-label="Site menu"
        onClick={() => setMobileOpen((open) => !open)}
        onKeyDown={onEscape}
      >
        {mobileOpen ? (
          <span aria-hidden="true">Close</span>
        ) : (
          "Menu"
        )}
      </button>
      {mobileOpen ? (
        <nav
          ref={menuRef}
          id={menuId}
          aria-label="Mobile navigation"
          onKeyDown={onEscape}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("a")) closeMenu();
          }}
          className="site-header-mobile-nav absolute left-0 right-0 top-full z-40 flex max-h-[calc(100dvh-3.5rem)] flex-col overflow-y-auto overscroll-contain border-b border-brand-deep bg-paper px-5 py-3 md:hidden"
        >
          {items.map((item) =>
            item.href === "/signup" ? (
              <TrackedLink
                key={item.href}
                href={item.href}
                event="lp_cta_click"
                props={{ position: "drawer_signup" }}
                ariaCurrent={currentNav(pathname, item.href)}
                className={`site-header-signup-cta ${buttonClass({ className: "mt-4 w-full" })}`}
              >
                {item.label}
              </TrackedLink>
            ) : (
              <TrackedLink
                key={item.href}
                href={item.href}
                event={item.label === "Check" ? "nav_check_click" : "nav_click"}
                props={
                  item.label === "Check"
                    ? { href: item.href, label: item.label, position: "header" }
                    : { label: item.label }
                }
                ariaCurrent={currentNav(pathname, item.href)}
                className="site-header-mobile-link min-h-11 border-b border-hair py-3 text-[0.84375rem] text-brand hover:text-brand-deep"
              >
                {item.label}
              </TrackedLink>
            ),
          )}
        </nav>
      ) : null}
    </>
  );
}

export function SiteHeader() {
  const pathname = usePathname() ?? "";
  const items = SITE_HEADER_NAV_ITEMS;

  const mainNav = items.filter((item) => item.href !== "/signup" && item.href !== "/dashboard/login");
  const dashboard = items.find((item) => item.href === "/dashboard/login")!;
  const signup = items.find((item) => item.href === "/signup")!;

  return (
    <header
      className="site-header sticky top-0 z-40 border-b border-brand-deep bg-ground"
    >
      <div className="relative px-4 sm:px-6 md:px-8">
        <div className="mx-auto flex h-14 w-full max-w-[var(--column)] items-center justify-between gap-6 px-[var(--sheet-pad)] lg:max-w-[1200px]">
          <Link href="/" className="inline-flex h-11 shrink-0 items-center" aria-label="vet402 home">
            <Wordmark className="text-[1.0625rem] leading-none" />
          </Link>

          <nav
            aria-label="Main navigation"
            className="hidden items-center gap-4 text-[0.84375rem] text-brand-lift md:flex lg:gap-6"
          >
            {mainNav.map((item) => (
              <TrackedLink
                key={item.href}
                href={item.href}
                event={item.label === "Check" ? "nav_check_click" : "nav_click"}
                props={
                  item.label === "Check"
                    ? { href: item.href, label: item.label, position: "header" }
                    : { label: item.label }
                }
                ariaCurrent={currentNav(pathname, item.href)}
                className="inline-flex h-11 items-center hover:text-brand-deep"
              >
                {item.label}
              </TrackedLink>
            ))}
          </nav>

          <div className="hidden shrink-0 items-center gap-4 md:flex">
            <TrackedLink
              href={dashboard.href}
              event="nav_click"
              props={{ label: dashboard.label }}
              ariaCurrent={currentNav(pathname, dashboard.href)}
              className="inline-flex h-11 items-center text-[0.84375rem] text-brand-lift hover:text-brand-deep"
            >
              {dashboard.label}
            </TrackedLink>
            <TrackedLink
              href={signup.href}
              event="lp_cta_click"
              props={{ position: "header_signup" }}
              ariaCurrent={currentNav(pathname, signup.href)}
              className={`site-header-signup-cta ${buttonClass()}`}
            >
              {signup.label}
            </TrackedLink>
          </div>

          <SiteHeaderMobileMenu key={pathname} pathname={pathname} items={items} />
        </div>
      </div>
    </header>
  );
}