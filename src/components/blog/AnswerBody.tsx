import { Fragment, type ReactNode } from "react";
import CodeBlock from "@/components/docs/CodeBlock";
import { TableScroll } from "@/components/site/TableScroll";
import { inlineParts, type AnswerBlock } from "@/lib/answers/types";

/** 文の中のコードとリンク。リンクは行の高さを変えずに、押せる範囲だけを 44px に広げる。 */
function Inline({ text }: { text: string }) {
  return inlineParts(text).map((p, i): ReactNode =>
    p.kind === "code" ? (
      <code key={i}>{p.text}</code>
    ) : p.kind === "url" || p.kind === "link" ? (
      <a key={i} href={(p.kind === "link" ? p.href : p.text).replace(/^https:\/\/vet402\.com(?=\/)/, "")} className="doc-link relative py-4">
        {p.kind === "link" ? <Inline text={p.text} /> : p.text}
      </a>
    ) : (
      <Fragment key={i}>{p.text}</Fragment>
    ),
  );
}

function Block({ block: b }: { block: AnswerBlock }) {
  switch (b.kind) {
    case "h2":
      return <h2 className="sec-head">{b.text}</h2>;
    case "p":
      return (
        <p className="doc-p">
          <Inline text={b.text} />
        </p>
      );
    case "ul":
    case "ol": {
      const List = b.kind;
      return (
        <List className={`doc-p space-y-2 pl-5 ${b.kind === "ol" ? "list-decimal" : "list-disc"}`}>
          {b.items.map((i) => (
            <li key={i}>
              <Inline text={i} />
            </li>
          ))}
        </List>
      );
    }
    case "code":
      return <CodeBlock code={b.code} label={b.label} />;
    case "table":
      return (
        <div>
          <TableScroll label={b.label}>
            <table className="fact-table">
              <caption className="sr-only">{b.label}</caption>
              <thead>
                <tr>
                  {b.head.map((h, i) => (
                    <th key={h} scope="col" className={b.numeric && i > 0 ? "num" : undefined}>
                      <Inline text={h} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r) => (
                  <tr key={r.join("|")}>
                    {r.map((c, i) => (
                      <td key={b.head[i]} className={b.numeric && i > 0 ? "num" : undefined}>
                        <Inline text={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      );
  }
}

/** 表とコードの載る記事の本文。文は src/lib/answers/ の配列（.md と同じ物）から出す。 */
export function AnswerBody({ blocks }: { blocks: readonly AnswerBlock[] }) {
  return (
    <div className="mt-8 space-y-4 text-brand [overflow-wrap:anywhere]">
      {blocks.map((b, i) => (
        <Block key={i} block={b} />
      ))}
    </div>
  );
}
