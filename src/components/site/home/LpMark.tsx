export type GateTone = "ALLOW" | "WARN" | "BLOCK" | "NONE" | "DELIVERED" | "WAIT";

type Sign = "ok" | "warn" | "stop" | "none";
const SIGN_OF: Record<GateTone, Sign> = { ALLOW: "ok", DELIVERED: "ok", WARN: "warn", BLOCK: "stop", NONE: "none", WAIT: "none" };
const STAMP_SIGN: Record<Sign, string> = {
  ok: "M14.8 17.2L17.1 19.5L21.5 14.8",
  warn: "M18 13.5V17.8M18 20.4H18.01",
  stop: "M15 14L21 20M21 14L15 20",
  none: "M14.8 17H21.2",
};

/** The approved vet402 mark, same shapes as public/brand/mark.svg. It takes the text colour, so it follows light and dark. */
export function BrandMark({ size, className }: { size: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="23 23 466 466" fill="none" className={className}>
      <g stroke="currentColor" strokeWidth="18">
        <path d="M32 64H96M64 32V96M416 64H480M448 32V96M32 448H96M64 416V480M416 448H480M448 416V480" />
        <path d="M118 64H394M118 448H394M64 118V394M448 118V394" strokeDasharray="38 21.5" />
      </g>
      <g fill="currentColor">
        <path transform="translate(109.00 312.00) scale(0.140000 -0.140000)" d="M560 800V361H680V202H560V0H393V202H36V418L270 800ZM185 379V361H393V753H420Z" />
        <path transform="translate(207.00 312.00) scale(0.140000 -0.140000)" d="M350 -19Q195 -19 115.0 87.0Q35 193 35 400Q35 607 115.0 713.0Q195 819 350 819Q505 819 585.0 713.0Q665 607 665 400Q665 193 585.0 87.0Q505 -19 350 -19ZM350 135Q424 135 460.0 200.5Q496 266 496 400Q496 534 460.0 599.5Q424 665 350 665Q276 665 240.0 599.5Q204 534 204 400Q204 266 240.0 200.5Q276 135 350 135ZM153 329 572 646V471L153 154Z" />
        <path transform="translate(305.00 312.00) scale(0.140000 -0.140000)" d="M88 237 383 419Q428 447 449.5 480.0Q471 513 471 554Q471 607 442.0 636.0Q413 665 359 665Q308 665 274.0 633.5Q240 602 228 541H68Q73 629 110.0 691.5Q147 754 210.5 786.5Q274 819 359 819Q446 819 509.0 787.0Q572 755 606.0 695.5Q640 636 640 554Q640 470 595.5 405.0Q551 340 458 287L271 178V160H622V0H88Z" />
      </g>
    </svg>
  );
}

/** The torn receipt with a seal, on the verdict stamp. */
export function StampSeal({ tone, s }: { tone: GateTone; s: Record<string, string> }) {
  return (
    <svg aria-hidden="true" width="36" height="36" viewBox="0 0 36 36" fill="none" className={s.seal} strokeLinecap="round" strokeLinejoin="round" stroke="currentColor">
      <path d="M5 4H31V32L27.75 29.8L24.5 32L21.25 29.8L18 32L14.75 29.8L11.5 32L8.25 29.8L5 32V4Z" className={s.stampPaper} strokeWidth="1.5" />
      <circle cx="18" cy="17" r="8" strokeWidth="1.4" strokeDasharray="3 2" />
      <circle cx="18" cy="17" r="5.5" strokeWidth="1" opacity="0.5" />
      <path d={STAMP_SIGN[SIGN_OF[tone]]} strokeWidth="2" />
    </svg>
  );
}

const GATE_CLASS: Record<GateTone, string> = { ALLOW: "tAllow", WARN: "tWarn", BLOCK: "tBlock", NONE: "tNone", DELIVERED: "tNone", WAIT: "tNone" };
export function toneClass(tone: GateTone, s: Record<string, string>): string {
  return s[GATE_CLASS[tone]]!;
}

/** AI Agent, the vet402 gate, the seller. The dot crosses, slows, or stops at the gate with the verdict. */
export function PaymentGate({ tone, s }: { tone: GateTone; s: Record<string, string> }) {
  const open = tone === "ALLOW" || tone === "DELIVERED";
  const warn = tone === "WARN";
  const block = tone === "BLOCK";
  return (
    <svg className={`${s.gate} ${toneClass(tone, s)}`} viewBox="0 0 520 104" width="100%" role="img" aria-label="AI Agent, vet402 gate, x402 Seller" data-tone={tone}>
      <line x1="104" y1="48" x2="416" y2="48" className={s.wire} strokeDasharray={block ? "3 5" : undefined} />
      {open ? <line x1="104" y1="48" x2="416" y2="48" className={`${s.wireOn} ${s.flowing}`} strokeWidth="3" strokeDasharray="10 8" /> : null}
      {warn ? <line x1="104" y1="48" x2="416" y2="48" className={`${s.wireOn} ${s.flowingSlow}`} strokeWidth="2.5" strokeDasharray="6 7" /> : null}
      {block ? <line x1="104" y1="48" x2="206" y2="48" className={s.wireOn} strokeWidth="3" /> : null}
      {open || warn || block ? <circle cx="104" cy="48" r="5" className={`${s.dot} ${block ? s.packetStop : warn ? s.packetSlow : s.packet}`} /> : null}
      {warn ? (
        <path
          d="M 260 14 C 284 14, 300 20, 308 24 L 308 50 C 308 70, 288 82, 260 88 C 232 82, 212 70, 212 50 L 212 24 C 220 20, 236 14, 260 14 Z"
          className={s.shield}
        />
      ) : null}
      {block ? <rect x="232" y="16" width="8" height="64" rx="3" className={s.dot} /> : null}
      <rect x="6" y="28" width="98" height="40" rx="9" className={s.node} />
      <text x="55" y="53" className={s.nodeText}>AI Agent</text>
      <rect x="206" y="24" width="108" height="48" rx="10" className={s.gateBox} />
      <text x="260" y="45" className={`${s.nodeText} ${s.gateName}`}>vet402</text>
      <text x="260" y="61" className={s.gateText}>GATE</text>
      <g opacity={block ? 0.45 : 1}>
        <rect x="416" y="28" width="98" height="40" rx="9" className={s.node} />
        <text x="465" y="53" className={s.nodeText}>x402 Seller</text>
      </g>
    </svg>
  );
}
