import type { ReactNode } from "react";
import type { LayerVerdict } from "@/lib/verdict/layers";

/** L0/L1/L2 lane marks in greyscale only (fill / cross / dashed), matching Figures geometry. */
export function MonochromeLayerMark({ verdict, size = 14, label }: { verdict: LayerVerdict; size?: number; label: string }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    "aria-hidden": true as const,
    className: "inline-block shrink-0 text-brand-deep",
  };
  const inset = 1;
  const inner = 16 - inset * 2;
  let mark: ReactNode;
  if (verdict === "pass") {
    mark = (
      <svg {...common}>
        <rect x={inset} y={inset} width={inner} height={inner} fill="currentColor" stroke="currentColor" strokeWidth="2" />
      </svg>
    );
  } else if (verdict === "stale") {
    // 2026-12-10（D2 S4・D13）: 古い証拠は失敗の × ではなく、点線の枠に点（測った記録はあるが古い）。
    mark = (
      <svg {...common}>
        <rect
          x={inset}
          y={inset}
          width={inner}
          height={inner}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray="3 2"
          opacity={0.75}
        />
        <circle cx={8} cy={8} r={2} fill="currentColor" opacity={0.55} />
      </svg>
    );
  } else if (verdict === "fail") {
    mark = (
      <svg {...common}>
        <rect x={inset} y={inset} width={inner} height={inner} fill="none" stroke="currentColor" strokeWidth="2" />
        <path
          d={`M${inset + 3} ${inset + 3}L${inset + inner - 3} ${inset + inner - 3}M${inset + inner - 3} ${inset + 3}L${inset + 3} ${inset + inner - 3}`}
          stroke="currentColor"
          strokeWidth="2"
        />
      </svg>
    );
  } else {
    mark = (
      <svg {...common}>
        <rect
          x={inset}
          y={inset}
          width={inner}
          height={inner}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeDasharray="3 2"
          opacity={0.55}
        />
      </svg>
    );
  }
  return (
    <span className="inline-flex flex-col items-center gap-0.5 text-[0.65rem] uppercase tracking-wide text-brand-lift">
      {mark}
      <span aria-hidden>{label}</span>
      <span className="sr-only">
        {label} {verdict}
      </span>
    </span>
  );
}