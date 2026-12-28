import type { Metadata } from "next";
import { notFound } from "next/navigation";

// Same head as src/app/not-found.tsx, which draws the body.
export const metadata: Metadata = {
  title: "404 Not Found",
  robots: { index: false, follow: true },
  alternates: { canonical: null },
};

/** 無い道の答え（ブラウザ）。頁の関数が 404 を決めるので、Authorization ヘッダが付いても 200 にならない（src/lib/front-door/paths.ts）。 */
export default function MissingPage(): never {
  notFound();
}
