/**
 * Mark402 — the vet402 mark, drawn as vectors.
 *
 * Grammar (brand sheet, output/0813/brand_vet402/assets/README.md rule 3):
 * corner plus glyphs + dashed rules + 402. The rules are drawn as vectors, not
 * typed as box-drawing characters, so they hold their weight at any size.
 *
 * Geometry is copied from the approved 512 master (mark.svg / the hero mark in
 * vet402_rfc_plaintext.html) rather than re-derived, so the on-page mark and the
 * shipped favicon/OG assets are the same object.
 *
 * The "402" is set in Martian Mono 700 as live text — not outlined — because
 * this file is rendered by the same document that self-hosts the face. The
 * standalone SVG assets in public/brand/ keep their outlined copies for use
 * where the face is not loaded.
 */

export function Mark402({
  size = 160,
  animate = false,
  className = "",
}: {
  size?: number;
  animate?: boolean;
  className?: string;
}) {
  const edge = animate ? "mark-edge" : undefined;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      role="img"
      aria-label="vet402"
      className={className}
    >
      <g stroke="#000000" strokeWidth={18}>
        {/* corner plus glyphs */}
        <path d="M32 64H96M64 32V96" />
        <path d="M416 64H480M448 32V96" />
        <path d="M32 448H96M64 416V480" />
        <path d="M416 448H480M448 416V480" />
        {/* dashed edges — hyphen / pipe grammar. The dash period is 59.5 units, and
            the settle animation travels exactly 3 periods, so the resting frame
            is identical to the first frame: nothing appears, it only comes to
            rest. */}
        <path className={edge} d="M118 64H394" strokeDasharray="38 21.5" />
        <path className={edge} d="M118 448H394" strokeDasharray="38 21.5" />
        <path className={edge} d="M64 118V394" strokeDasharray="38 21.5" />
        <path className={edge} d="M448 118V394" strokeDasharray="38 21.5" />
      </g>
      <text
        x={256}
        y={256}
        textAnchor="middle"
        dominantBaseline="central"
        fontFamily="var(--font-martian)"
        fontWeight={700}
        fontSize={140}
        fill="#000000"
      >
        402
      </text>
    </svg>
  );
}
