/**
 * Figures — RFC の紙の世界に置く「データの図」（2026-09-02）。
 *
 * UI/UX 監査の所見: pass / fail は太さの差だけで一覧で目が拾えない、
 * 「10 of 10 settled」は文章でしか無く一目で伝わらない、/observatory は 5 秒で
 * 何をすべきか分からない。ここにある図はすべて**測った数字そのもの**を形にした
 * もので、装飾ではない。RFC にも Figure N はある。
 *
 * 文法（DESIGN.md 公開面）: 紙地・1px 罫・紺の階調。色が意味を運ぶのは fail の
 * block-ink（#9f0712・承認済み色相）だけ。形も同時に変える（塗り／×／破線）ので、
 * 色覚に依らず 3 値が区別できる。アイコン集は使わない——描いているのは判定の記号。
 * すべて SVG の属性で描く（CSS 変更なし。Turbopack のグローバル CSS 事故を避ける）。
 */
import type { ReactNode } from "react";
import { shareSegments, gaugeCells, timelinePositions, funnelWidths, timelineLanes, ratioParts } from "@/lib/figures/share";
import { metricNameById } from "@/lib/observatory/metrics-glossary";

export type L0Verdict = "pass" | "fail" | "unverified";

const INK = "var(--color-brand-deep)";
const INK_MIST = "var(--color-brand-mist)";
const HAIR = "var(--color-hair)";
const BLOCK = "var(--color-block-ink)";

/** 判定の記号。pass = 塗りつぶし、fail = × 入りの枠（block-ink）、unverified = 破線の枠。 */
export function VerdictMark({ verdict, size = 16 }: { verdict: L0Verdict; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": true as const, className: "inline-block shrink-0 align-[-0.5px]" };
  const u = 16;
  const inset = 1;
  const inner = u - inset * 2;
  if (verdict === "pass")
    return (
      <svg {...common}>
        <rect x={inset} y={inset} width={inner} height={inner} fill={INK} stroke={INK} strokeWidth="2" />
      </svg>
    );
  if (verdict === "fail")
    return (
      <svg {...common}>
        <rect x={inset} y={inset} width={inner} height={inner} fill="none" stroke={BLOCK} strokeWidth="2" />
        <path d={`M${inset + 3} ${inset + 3}L${inset + inner - 3} ${inset + inner - 3}M${inset + inner - 3} ${inset + 3}L${inset + 3} ${inset + inner - 3}`} stroke={BLOCK} strokeWidth="2" />
      </svg>
    );
  return (
    <svg {...common}>
      <rect x={inset} y={inset} width={inner} height={inner} fill="none" stroke={INK_MIST} strokeWidth="2" strokeDasharray="3 2" />
    </svg>
  );
}

/** 記号＋判定語。表のセルと doc-head で同じ形にする。 */
export function VerdictWord({ verdict }: { verdict: L0Verdict }) {
  const color = verdict === "pass" ? "text-brand-deep" : verdict === "fail" ? "text-brand-deep" : "text-brand-lift";
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${color}`}>
      <VerdictMark verdict={verdict} />
      {verdict}
    </span>
  );
}

function Figure({ n, caption, children }: { n: number; caption: ReactNode; children: ReactNode }) {
  return (
    <figure className="mt-5 w-full">
      {children}
      <figcaption className="mt-2 max-w-[72ch] text-[0.8125rem] leading-relaxed text-brand-lift">
        <span className="font-[family-name:var(--font-display)] font-semibold text-brand-deep">Figure {n}.</span> {caption}
      </figcaption>
    </figure>
  );
}

/** 帯の4段。L0Verdict に withdrawn を足さない（時間軸の記号は3語のまま）。色は既存の4つ。 */
export type ShareVerdict = L0Verdict | "withdrawn";

const SHARE_FILL: Record<ShareVerdict, string> = { pass: INK, fail: BLOCK, unverified: HAIR, withdrawn: INK_MIST };

function ShareMark({ verdict, size = 10 }: { verdict: ShareVerdict; size?: number }) {
  if (verdict !== "withdrawn") return <VerdictMark verdict={verdict} size={size} />;
  const common = { width: size, height: size, viewBox: "0 0 10 10", "aria-hidden": true as const, className: "inline-block shrink-0 align-[-0.5px]" };
  return (
    <svg {...common}>
      <rect x="0.5" y="0.5" width="9" height="9" fill={INK_MIST} stroke={INK_MIST} />
    </svg>
  );
}

/**
 * 判定の積み上げバー。/observatory の表の直上。凡例は件数チップを兼ね、
 * クリックで ?verdict= に絞る（hrefs）。
 *
 * 2026-09-02 デザイン監査 P2: fail 段は最小幅 1.5% を保証するので、実比 0.24% の
 * ときは 7.5 倍に見える。塗りを斜線ハッチにして「実面積ではない」ことを形で言い、
 * 膨らんだ段があるときだけキャプションに注記する。SVG は viewBox を使わず
 * 幅 % で置く——viewBox を横に伸ばすとハッチが歪む。
 */
export function VerdictShareBar({
  n,
  counts,
  hrefs,
  active,
  caption,
  legendExtra,
}: {
  n: number;
  counts: Record<ShareVerdict, number>;
  hrefs: Record<ShareVerdict, string>;
  active: ShareVerdict | null;
  caption: ReactNode;
  /** 凡例の行の末尾に置く追加のリンク（/observatory の [settled on-chain N]）。 */
  legendExtra?: ReactNode;
}) {
  const order: ShareVerdict[] = ["pass", "fail", "unverified", "withdrawn"];
  const segs = shareSegments(order.map((k) => ({ key: k, n: counts[k] })));
  const offsets = segs.reduce<number[]>((acc, s, i) => [...acc, (acc[i - 1] ?? 0) + (i > 0 ? segs[i - 1].widthPct : 0)], []);
  // 最小幅で膨らんだ段があるか。pct は表示用に丸めた値なので、丸める前の比で比べる（2026-09-29）。
  const total = segs.reduce((a, s) => a + s.n, 0);
  const inflated = segs.some((s) => s.n > 0 && (s.n / total) * 100 < 1.5);
  const hatchId = `fig${n}-fail-hatch`;
  return (
    <Figure
      n={n}
      caption={
        <>
          {caption}
          {inflated && <> Segments under 1.5% are drawn at 1.5%.</>}
        </>
      }
    >
      <svg width="100%" height="10" role="img" aria-label={order.map((k) => `${k} ${counts[k].toLocaleString()}`).join(", ")}>
        <defs>
          <pattern id={hatchId} width="4" height="4" patternUnits="userSpaceOnUse">
            <path d="M-1 1L1 -1M0 4L4 0M3 5L5 3" stroke={BLOCK} strokeWidth="1" />
          </pattern>
        </defs>
        {segs.map((s, i) =>
          s.widthPct > 0 ? (
            <rect
              key={s.key}
              x={`${offsets[i]}%`}
              y="0"
              width={`${s.widthPct}%`}
              height="10"
              fill={s.key === "fail" ? `url(#${hatchId})` : SHARE_FILL[s.key]}
              stroke={s.key === "fail" ? BLOCK : "none"}
              strokeWidth="1"
            />
          ) : null,
        )}
        <rect x="0" y="0.5" width="100%" height="9" fill="none" stroke={INK} strokeWidth="1" />
      </svg>
      <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem]">
        {segs.map((s) => {
          const isActive = active === s.key;
          return (
            <a
              key={s.key}
              href={hrefs[s.key]}
              aria-current={isActive ? "true" : undefined}
              className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap tabular-nums underline decoration-1 hover:decoration-2 ${isActive ? "text-brand-deep decoration-2" : "text-brand hover:text-brand-deep"}`}
            >
              <ShareMark verdict={s.key} />
              {s.key} {s.n.toLocaleString()}
              <span className="text-brand-lift">({s.pct.toFixed(1)}%)</span>
            </a>
          );
        })}
        {legendExtra}
      </p>
    </Figure>
  );
}

/** 決済目盛り。1 試行 = 1 目盛り（20 超は比例）。塗り = 受領証あり、× = 受領証なし。 */
export function SettleGauge({ n, settled, attempts, caption }: { n: number; settled: number; attempts: number; caption: ReactNode }) {
  const g = gaugeCells(settled, attempts);
  const cell = 12;
  const gap = 4;
  const w = g.cells.length * (cell + gap) - gap;
  return (
    <Figure n={n} caption={caption}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <svg width={w} height={cell} viewBox={`0 0 ${w} ${cell}`} role="img" aria-label={`${settled} of ${attempts} paid attempts settled`} className="max-w-full">
          {g.cells.map((c, i) => {
            const x = i * (cell + gap);
            return c === "settled" ? (
              <rect key={i} x={x + 0.5} y="0.5" width={cell - 1} height={cell - 1} fill={INK} stroke={INK} />
            ) : (
              <g key={i}>
                <rect x={x + 0.5} y="0.5" width={cell - 1} height={cell - 1} fill="none" stroke={BLOCK} />
                <path d={`M${x + 3} 3L${x + cell - 3} ${cell - 3}M${x + cell - 3} 3L${x + 3} ${cell - 3}`} stroke={BLOCK} strokeWidth="1.25" />
              </g>
            );
          })}
        </svg>
        <span className="font-[family-name:var(--font-display)] text-[0.9375rem] font-semibold tabular-nums text-brand-deep">
          {settled}/{attempts}
        </span>
        {g.scaled && <span className="text-[0.8125rem] text-brand-lift">(20 cells, proportional)</span>}
      </div>
    </Figure>
  );
}

/**
 * 観測所の L1 セル。settled / attempts に、分かるときだけ delivered を前置する
 * （2026-09-04 監査 E: settled と delivered は別の数。受領証はあるが HTTP 400 の行がある）。
 * 形は `delivered · settled/attempts`。attempts 0 は「—」——0/0 は率ではない。
 */
export function L1Ratio({ settled, attempts, delivered }: { settled: number; attempts: number; delivered?: number }) {
  if (attempts === 0) return <>-</>;
  // Tailwind は文字列リテラルしか拾わない——BLOCK を補間しない。
  const color = settled > 0 ? "text-brand-deep" : "text-brand-deep";
  const settledLabel = metricNameById("l1-settled");
  const attemptsLabel = metricNameById("l1-attempts");
  const deliveredLabel = metricNameById("l1-delivered");
  const title =
    delivered === undefined
      ? `${settled} ${settledLabel} of ${attempts} ${attemptsLabel}`
      : `${delivered} ${deliveredLabel} · ${settled} ${settledLabel} of ${attempts} ${attemptsLabel}`;
  // 2026-09-29 監査 5 周目（WCAG 2.2・1.3.1）: 3 つの数の意味が title にしか無かった。見える数字は
  // 列見出しと同じ順（delivered · settled/attempts）のまま aria-hidden にし、読み上げには意味付きの文を渡す。
  return (
    <span className={`tabular-nums ${color}`} title={title}>
      <span aria-hidden="true">
        {delivered !== undefined && (
          <>
            <span className="text-brand">{delivered}</span>
            <span className="text-brand-lift"> · </span>
          </>
        )}
        {settled}/{attempts}
      </span>
      <span className="sr-only">{title}</span>
    </span>
  );
}

/** プローブの時間軸。最初の点から最後の点まで 1 本の線、各プローブを判定の記号で置く。
 *  記号は SVG を伸縮させず HTML で絶対配置する（390px でも記号の大きさが変わらない）。
 *  2026-09-02 P2: 直前の点と幅の 3%（390px の紙面で記号幅 10px 相当）未満なら 1 段下へ置く。 */
const TIMELINE_MIN_GAP = 0.03;
export function ProbeTimeline({ n, probes, caption }: { n: number; probes: readonly { at: Date; verdict: L0Verdict }[]; caption: ReactNode }) {
  const pts = timelinePositions(probes);
  if (pts.length === 0) return null;
  const lanes = timelineLanes(pts.map((p) => p.x), TIMELINE_MIN_GAP);
  const stepped = lanes.some((l) => l === 1);
  const first = pts[0].at.toISOString().slice(0, 10);
  const last = pts[pts.length - 1].at.toISOString().slice(0, 10);
  return (
    <Figure
      n={n}
      caption={
        <>
          {caption}
          {stepped && <> Marks closer than one mark width are stepped down one lane.</>}
        </>
      }
    >
      <div className={`relative mx-[5px] ${stepped ? "h-[34px]" : "h-[22px]"}`} role="img" aria-label={`${pts.length} probes from ${first} to ${last}`}>
        <div className="absolute inset-x-0 top-[10px] h-px bg-brand-lift" />
        {pts.map((p, i) => (
          <span
            key={i}
            className={`absolute ${lanes[i] === 1 ? "top-[19px]" : "top-[5px]"} -ml-[5px] inline-flex bg-paper leading-none`}
            style={{ left: `${(p.x * 100).toFixed(2)}%` }}
            title={`${p.at.toISOString().slice(0, 16).replace("T", " ")} UTC · ${p.verdict}`}
          >
            <VerdictMark verdict={p.verdict} />
          </span>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[0.8125rem] tabular-nums text-brand-lift">
        <span>{first}</span>
        {first !== last && <span>{last}</span>}
      </div>
    </Figure>
  );
}

/** 漏斗。段ごとに横棒（先頭比）と実数。LP §4 で「登録 → L0 pass → L1 受領証あり」を 1 枚で示す。 */
export function FunnelFigure({ n, stages, caption }: { n: number; stages: readonly { label: string; n: number; href?: string; verdict?: L0Verdict }[]; caption: ReactNode }) {
  const widths = funnelWidths(stages.map((s) => s.n));
  return (
    <Figure n={n} caption={caption}>
      <div className="flex flex-col gap-2">
        {stages.map((s, i) => (
          <div key={s.label} className="flex items-center gap-3 text-[0.8125rem]">
            <span className="w-[15ch] shrink-0 text-brand sm:w-[28ch]">
              {s.href ? <a href={s.href} className="underline">{s.label}</a> : s.label}
            </span>
            <svg viewBox="0 0 100 10" preserveAspectRatio="none" width="100%" height="10" className="min-w-0 flex-1" aria-hidden="true">
              {/* 2026-09-02 P2: 1 段目の hair 塗りは /observatory の unverified と同色で二義だった。1 段目は枠のみ。 */}
              {i > 0 && widths[i] > 0 && <rect x="0" y="0" width={widths[i]} height="10" fill={INK} />}
              {i === 0 && <rect x="0" y="0" width="100" height="10" fill="none" stroke={INK} strokeWidth="0.3" vectorEffect="non-scaling-stroke" />}
            </svg>
            <span className="w-[7ch] shrink-0 text-right font-[family-name:var(--font-display)] font-semibold tabular-nums text-brand-deep">
              {s.n.toLocaleString()}
            </span>
          </div>
        ))}
      </div>
    </Figure>
  );
}

/**
 * Thin ratio. Solid is delivered HTTP 2xx (`part` of `whole`). The rest is a navy hatch.
 * No bar when the ratio is not a number.
 */
export function ShareRule({ id, part, whole, label }: { id: string; part: number; whole: number; label: string }) {
  const parts = ratioParts(part, whole);
  if (!parts) return null;
  const hatch = `${id}-hatch`;
  return (
    <svg viewBox="0 0 100 6" preserveAspectRatio="none" width="100%" height="6" role="img" aria-label={label} className="mt-2 block">
      <defs>
        <pattern id={hatch} width="4" height="4" patternUnits="userSpaceOnUse">
          <path d="M-1 1 L1 -1 M0 4 L4 0 M3 5 L5 3" stroke={INK} strokeWidth="0.7" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="100" height="6" fill={`url(#${hatch})`} />
      <rect x="0" y="0" width={parts.solidPct} height="6" fill={INK} />
    </svg>
  );
}
