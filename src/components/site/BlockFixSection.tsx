// ============================================================
// 記録の頁の「なぜ BLOCK か・直し方・何で外れるか」（2026-12-29）。文は src/lib/sellers/block-fix.ts の物をそのまま出す。
// 売り手が付けた鍵の名は、keyList が形を絞った配列だけを code の中に出す。BLOCK でない頁では何も出さない。
// ============================================================
import type { BlockFix } from "@/lib/sellers/block-fix";

const OWN_URL = /(https:\/\/vet402\.com\/[^\s<>"]*[^\s<>".,])(?=[\s".,]|$)/;

/** 文の中の vet402.com の URL を、押せる形にする。値を埋める形（<...>）の URL は文字のまま。 */
function Linked({ text }: { text: string }) {
  return text.split(OWN_URL).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} className="break-all underline">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

export function BlockFixSection({ fixes }: { fixes: readonly BlockFix[] }) {
  if (fixes.length === 0) return null;
  return (
    <section className="mt-8 max-w-[62ch]" data-testid="block-fix">
      <h2 className="sec-head">If you run this URL: why BLOCK, and how to fix it</h2>
      {fixes.map((f) => (
        <div key={f.code} className="mt-4 [overflow-wrap:anywhere]">
          <p className="doc-p">
            <strong>Why:</strong> <Linked text={f.reason} />
          </p>
          {f.keys.map((k) => (
            <p key={k.label} className="doc-p">
              <strong>{k.label}:</strong> <code>{k.list}</code>
            </p>
          ))}
          <p className="doc-p">
            <strong>Fix:</strong> <Linked text={f.fix} />
          </p>
          <p className="doc-p">
            <strong>When it clears:</strong> <Linked text={f.clears} />
          </p>
        </div>
      ))}
    </section>
  );
}
