"use client";

// 失敗の辞典の索引の表。JS が無くても全行が見え、JS があれば貼った文で絞れる。貼った文は送らない（URL にも入れない）。
import { useState } from "react";
import Link from "next/link";
import { ErrorText } from "@/components/errors/ErrorText";
import { INDEX_COLUMN_LABELS } from "@/lib/x402-errors/index-columns";
import { matchesX402Error } from "@/lib/x402-errors/match";

export type ErrorRow = { href: string; text: string; alsoSeenAs: readonly string[]; short: string; raisedBy: string; money: string; next: string };

export function ErrorTable({
  rows,
  label,
  note,
  none,
  noneHref,
}: {
  rows: readonly ErrorRow[];
  label: string;
  note: string;
  none: string;
  noneHref: string;
}) {
  const [query, setQuery] = useState("");
  const shown = rows.filter((r) => matchesX402Error(query, r));
  return (
    <div className="space-y-4">
      <label className="block">
        <span className="doc-caption block">{label}</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="doc-input mt-1"
        />
        <span className="doc-caption mt-1 block">{note}</span>
      </label>
      <p role="status" className="sr-only">
        {shown.length} of {rows.length} errors shown
      </p>
      {shown.length === 0 ? (
        <div>
          <p className="doc-p">{none}</p>
          <Link href={noneHref} className="doc-link inline-flex min-h-11 items-center">
            Open the authorization check
          </Link>
        </div>
      ) : (
        <table className="fact-table w-full table-fixed">
          <caption className="sr-only">x402 error texts</caption>
          <thead>
            <tr>
              <th scope="col" className="w-1/2">
                Error text
              </th>
              <th scope="col">What it means</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.href}>
                <td>
                  <Link href={r.href} className="doc-link inline-flex min-h-11 items-center">
                    <code><ErrorText text={r.text} /></code>
                  </Link>
                  {r.alsoSeenAs.length > 0 ? (
                    <span className="doc-caption block">
                      Also: {r.alsoSeenAs.map((a, i) => (
                        <span key={a}>
                          {i > 0 ? ", " : ""}
                          <code><ErrorText text={a} /></code>
                        </span>
                      ))}
                    </span>
                  ) : null}
                </td>
                <td>
                  {r.short}
                  <span className="mt-2 block">
                    <strong>{INDEX_COLUMN_LABELS.money}</strong> {r.money}
                  </span>
                  <span className="mt-2 block">
                    <strong>{INDEX_COLUMN_LABELS.next}:</strong> {r.next}
                  </span>
                  <span className="doc-caption mt-2 block">{r.raisedBy}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
