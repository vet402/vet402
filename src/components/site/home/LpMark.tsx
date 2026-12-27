export type GateTone = "ALLOW" | "WARN" | "BLOCK" | "NONE" | "DELIVERED" | "WAIT";

type Sign = "ok" | "warn" | "stop" | "none";
const SIGN_OF: Record<GateTone, Sign> = { ALLOW: "ok", DELIVERED: "ok", WARN: "warn", BLOCK: "stop", NONE: "none", WAIT: "none" };
const SEAL_SIGN: Record<Sign, string> = {
  ok: "M11.6 13.1L13.3 14.8L16.7 11.4",
  warn: "M14 10.4V13.6M14 15.6H14.01",
  stop: "M11.8 10.8L16.2 15.2M16.2 10.8L11.8 15.2",
  none: "M11.6 13H16.4",
};
const STAMP_SIGN: Record<Sign, string> = {
  ok: "M14.8 17.2L17.1 19.5L21.5 14.8",
  warn: "M18 13.5V17.8M18 20.4H18.01",
  stop: "M15 14L21 20M21 14L15 20",
  none: "M14.8 17H21.2",
};

/** The brand seal: a torn receipt with a dashed stamp. */
export function ReceiptSeal({ tone, size, s }: { tone: GateTone; size: number; s: Record<string, string> }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 28 28" fill="none" className={s.seal} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 3.5H23V24.5L20 22.5L17 24.5L14 22.5L11 24.5L8 22.5L5 24.5V3.5Z" className={s.sealPaper} strokeWidth="1.4" />
      <circle cx="14" cy="13" r="5.5" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 1.5" />
      <path d={SEAL_SIGN[SIGN_OF[tone]]} stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}

/** The larger seal on the verdict stamp. */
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
