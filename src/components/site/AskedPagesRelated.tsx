import Link from "next/link";
import { askedPagesRelated } from "@/lib/x402/asked-pages-head";

export function AskedPagesRelated({ self }: { self: string }) {
  const links = askedPagesRelated(self);
  return (
    <p className="doc-p">
      Related:{" "}
      {links.map((l, i) => (
        <span key={l.path}>
          {i > 0 ? " · " : null}
          <Link href={l.path} className="doc-link">
            {l.label}
          </Link>
        </span>
      ))}
    </p>
  );
}