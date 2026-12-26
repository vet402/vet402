// ============================================================
// vet402 — endpoint receipt badge (seller-outreach hook, 2026-08-18).
//
// The moat is the receipt time-series, and a seller vet402 has actually paid
// can embed proof of it. This badge states ONE fact: n of m paid attempts
// settled with an on-chain receipt. It is deliberately NOT the trust badge —
// there is no green/red judgment here, because the observatory's rule is facts
// only, no scores, no evaluative language (see /observatory). Every measured
// state uses the same navy ink; the number is the message. An unmeasured
// endpoint says "not yet measured", never a fabricated 0/0 or 0%.
//
// The honest, full sentence rides in aria-label / <title>; the visible right
// segment is too small for it.
//
// 2026-09-05: **バッジ自身に「誰の・いつの」を焼き込む**。それまでの SVG には
// endpoint ID もホスト名も測定日も 1 文字も入っていなかった——他社のバッジを
// 1 回落として自分のサーバに置けば、その数字を永久に固定できた（実測: Referer を
// 偽装した取得が HTTP 200、保存した SVG に3つとも出現 0 件）。第二行はその対策で、
// 見た目の飾りではない。
// ============================================================
import { pct1 } from "@/lib/util/pct";

export type ReceiptBadgeInput = {
  attemptCount: number;
  settledCount: number;
  /**
   * settled かつ有料リクエストが 2xx を返した件数（2026-09-04 監査 E・P0-3）。
   * settled だけを描いていたので、api.exa.ai/search は「10/10 settled」と出ながら
   * その 10 件すべてが HTTP 400 だった。金が動いたことと品が届いたことは別の事実。
   * 省略時は 0 として描く（黙って settled と同じ数にすると事故が再発する）。
   */
  deliveredCount?: number;
  /**
   * settled かつ有料応答が 4xx だった件数（2026-09-05）。**判定保留**であって
   * 売り手の不履行ではない。我々は POST に `{}` を送り API キーを持たずに買うので、
   * 4xx は我々の要求の形で説明がつく。これを delivered の分母に残したまま
   * `10/10 settled · 0 delivered` を実名の会社に対して配っていた。
   */
  inconclusiveCount?: number;
  /**
   * inconclusiveCount のうち settled のもの（2026-09-17 Issue #29）。保留は settled の外にも
   * ある（決済レシートなしの 4xx・我々の資金切れ期間の 402・5xx）ので、delivered の上限に効く
   * のはこの分だけ。省略時は min(inconclusiveCount, settledCount)（従来の呼び手と同じ）。
   */
  inconclusiveSettledCount?: number;
  /**
   * vet402 の側の失敗（2026-09-29 第4巡・src/lib/sellers の分類）。分母（attempts）から外し、「vet402 side N」と
   * 書き分ける。held（inconclusive に数えていた分）と settled の分もそれぞれから外す。thevaultreport.com は
   * 資金切れの 402 を分母に入れて「2/3 settled · 1 inconclusive」と配られていた。省略時は従来どおり。
   */
  vet402Side?: { count: number; settled?: number; held?: number; heldSettled?: number };
  /** 測った相手のホスト名（バッジの中に焼き込む。無ければ endpoint ID の先頭）。 */
  subject?: string | null;
  /** 最後に測った日（UTC, YYYY-MM-DD）。無ければ第二行は主体だけになる。 */
  measuredOn?: string | null;
};

export type ReceiptBadge = {
  /** Short visible label for the right segment. */
  label: string;
  /** Second visible line — who this is about and when it was measured. */
  sublabel: string;
  /** Fill colour — one ink for every state (facts, not a verdict). */
  color: string;
  /** Full accessible description. */
  aria: string;
};

// Neutral greys only (2026-11-11 host-badge alignment). The number carries meaning, not hue.
const MEASURED = "#555555";
const GREY = "#555555";
export const MEASUREMENT_FOOTER = "measurement, not a guarantee";

/** Parsed URL host, not the endpoint-id prefix fallback burned into badge SVG when the URL has no host. */
export function badgeEmbedSubjectIsHost(subject: string | null | undefined, endpointId: string): boolean {
  const who = (subject ?? "").trim();
  if (!who) return false;
  return who !== endpointId.trim().slice(0, 8);
}

/** Record-page embed copy: only claim host and/or date when the badge actually carries them. */
export function receiptBadgeEmbedStaleClause(input: {
  subject?: string | null;
  measuredOn?: string | null;
  endpointId: string;
}): string {
  const hasHost = badgeEmbedSubjectIsHost(input.subject, input.endpointId);
  const hasDate = Boolean((input.measuredOn ?? "").trim());
  if (hasHost && hasDate) {
    return "It carries the host it is about and the date it was last measured, so a saved copy cannot pass itself off as current. ";
  }
  if (hasHost) {
    return "It carries the host it is about, so a saved copy cannot pass itself off as another host. ";
  }
  if (hasDate) {
    return "It carries the date it was last measured, so a saved copy cannot pass itself off as current. ";
  }
  return "";
}

/** 第二行。**主体と日付が両方欠けたときだけ空**（作らない）。 */
function provenanceLine(subject?: string | null, measuredOn?: string | null): string {
  const who = (subject ?? "").trim();
  const when = (measuredOn ?? "").trim();
  if (who && when) return `${who} · measured ${when}`;
  if (who) return who;
  if (when) return `measured ${when}`;
  return "";
}

/**
 * バッジの「N/M settled」と同じ分母: vet402 の側の失敗を attempts と settled から外した数と率（小数 1 桁・分母 0 は null）。
 * /api/v1/observatory/endpoints/{id}/purchases が同じ値を機械で返す。
 */
export function settleExcludingVet402Side(
  attemptCount: number,
  settledCount: number,
  vet402Side: { count: number; settled?: number },
): { attempts: number; settled: number; ratePct: number | null } {
  const rawAttempts = Math.max(0, Math.trunc(attemptCount));
  const ours = Math.max(0, Math.min(rawAttempts, Math.trunc(vet402Side.count)));
  const oursSettled = Math.max(0, Math.min(ours, Math.trunc(vet402Side.settled ?? 0)));
  const attempts = rawAttempts - ours;
  const settled = Math.max(0, Math.min(attempts, Math.trunc(settledCount) - oursSettled));
  return { attempts, settled, ratePct: pct1(settled, attempts) };
}

/** vet402 could not read purchase records just now. Not "not yet measured". */
export function endpointReceiptBadgeUnread(): ReceiptBadge {
  return {
    label: "record unavailable",
    sublabel: "",
    color: GREY,
    aria: "vet402 could not read this record just now. Reload in a minute.",
  };
}

export const RECEIPT_BADGE_UNREAD_CACHE_CONTROL = "no-store";

export function endpointReceiptBadge(input: ReceiptBadgeInput): ReceiptBadge {
  const rawAttempts = Math.max(0, Math.trunc(input.attemptCount));
  const ours = Math.max(0, Math.min(rawAttempts, Math.trunc(input.vet402Side?.count ?? 0)));
  const oursSettled = Math.max(0, Math.min(ours, Math.trunc(input.vet402Side?.settled ?? 0)));
  const oursHeld = Math.max(0, Math.min(ours, Math.trunc(input.vet402Side?.held ?? 0)));
  const oursHeldSettled = Math.max(0, Math.min(oursHeld, oursSettled, Math.trunc(input.vet402Side?.heldSettled ?? 0)));
  const { attempts, settled } = settleExcludingVet402Side(rawAttempts, input.settledCount, { count: ours, settled: oursSettled });
  const sublabel = provenanceLine(input.subject, input.measuredOn);
  const oursLabel = ours > 0 ? ` · vet402 side ${ours}` : "";
  const oursAria =
    ours > 0
      ? ` ${ours} further paid attempt${ours === 1 ? "" : "s"} failed on vet402's side (for example its wallet was out of USDC, or it did not send the input the listing declares) and ${ours === 1 ? "is" : "are"} left out of these counts.`
      : "";

  if (attempts === 0 && ours > 0) {
    return {
      label: `no result yet${oursLabel}`,
      sublabel,
      color: GREY,
      aria: `vet402: every paid attempt at this endpoint so far failed on vet402's side, so there is no result about the endpoint yet.${oursAria} ${MEASUREMENT_FOOTER}.${sublabel ? ` (${sublabel})` : ""}`,
    };
  }

  if (attempts === 0) {
    return {
      label: "not yet measured",
      sublabel,
      color: GREY,
      aria: `vet402: this endpoint has no recorded paid attempts yet. A fact about vet402 coverage, not about the endpoint. ${MEASUREMENT_FOOTER}.${sublabel ? ` (${sublabel})` : ""}`,
    };
  }

  const inconclusive = Math.max(0, Math.min(attempts, Math.trunc(input.inconclusiveCount ?? 0) - oursHeld));
  const inconclusiveSettled = Math.max(
    0,
    Math.min(
      settled,
      inconclusive,
      Math.trunc(input.inconclusiveSettledCount ?? Math.min(inconclusive + oursHeld, settled + oursSettled)) - oursHeldSettled,
    ),
  );
  const delivered = Math.max(
    0,
    Math.min(settled - inconclusiveSettled, Math.trunc(input.deliveredCount ?? 0)),
  );

  const label =
    (inconclusive > 0
      ? `${settled}/${attempts} settled · ${delivered} delivered · ${inconclusive} inconclusive`
      : `${settled}/${attempts} settled · ${delivered} delivered`) + oursLabel;

  const aria =
    `vet402: ${settled} of ${attempts} paid attempts settled with an on-chain receipt, and ` +
    `${delivered} of those also returned a deliverable HTTP 2xx response. settled is the confirmed transfer; ` +
    `delivered is a 2xx other than 202 with a non-empty body, or a 202 whose result vet402 fetched and found complete with a result beyond status words.` +
    (inconclusive > 0
      ? ` ${inconclusive} paid attempt${inconclusive === 1 ? " is" : "s are"} held as inconclusive ` +
        `rather than counted against the seller: a paid request that answered 4xx, settled or not, ` +
        `can be vet402's own request being malformed, because vet402 buys with no API key and sends a ` +
        `request body only when the seller declares one; and a 402 or 5xx from 2026-09-13 to 2026-09-15 ` +
        `came while vet402's own payer wallet was out of USDC.`
      : "") +
    oursAria +
    ` A measurement of what happened when vet402 paid this endpoint, not a recommendation. ${MEASUREMENT_FOOTER}.` +
    (sublabel ? ` (${sublabel})` : "");

  return { label, sublabel, color: MEASURED, aria };
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 左の区画（vet402 のワードマーク）の幅。 */
const MARK_W = 58;
/** Verdana 10px の 1 文字あたりの実効幅の上限。これで見積もると切れない。 */
const CHAR_W = 6.2;
/** 第二行は 9px。同じ理由で少し狭い。 */
const SUB_CHAR_W = 5.4;
/** 右の区画の左右の余白。 */
const PAD = 16;
/** バッジの高さ（SVG と <img> の intrinsic hint で同じ値を使う）。 */
export const RECEIPT_BADGE_HEIGHT = 38;

/**
 * ラベルから決まるバッジ全体の幅。埋め込む側（endpoint 頁の <img>）が
 * 同じ関数を呼ぶので、幅の見積もりが 2 箇所に散らない。
 */
export function receiptBadgeWidth(label: string, sublabel = ""): number {
  const right = Math.max(
    130,
    Math.ceil(label.length * CHAR_W) + PAD,
    Math.ceil(sublabel.length * SUB_CHAR_W) + PAD,
  );
  return MARK_W + right;
}

/**
 * Render the embeddable SVG. Wider than the trust badge because the label is a
 * short phrase ("3/5 settled · 2 delivered") rather than a single word. The left
 * segment carries the vet402 wordmark; the right carries the fact on the first
 * line and **who it is about and when it was measured** on the second.
 *
 * 2026-09-04 監査 E・P0-3: ラベルが settled と delivered の 2 つの数を持つように
 * なったので、右の区画は固定 130px ではなくラベルの長さから決める。固定のままだと
 * 数字が 4 桁になった endpoint で語が切れて、切れた語が別の意味に読める。
 *
 * 2026-09-05: 第二行（ホスト名・測定日）。これが無いと、落として保存した SVG が
 * 「誰の・いつの数字か」を一切名乗らないまま他所で通用してしまう。
 */
export function renderReceiptBadgeSvg(badge: ReceiptBadge): string {
  const aria = xmlEscape(badge.aria);
  const label = xmlEscape(badge.label);
  const sub = xmlEscape(badge.sublabel);
  const desc = xmlEscape(MEASUREMENT_FOOTER);
  const total = receiptBadgeWidth(badge.label, badge.sublabel);
  const rightW = total - MARK_W;
  const h = RECEIPT_BADGE_HEIGHT;
  const cx = MARK_W + rightW / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${h}" role="img" aria-label="${aria}">
  <title>${aria}</title>
  <desc>${desc}</desc>
  <rect width="${MARK_W}" height="${h}" rx="4" fill="#111111"/>
  <rect x="${MARK_W}" width="${rightW}" height="${h}" rx="4" fill="${badge.color}"/>
  <rect x="${MARK_W}" width="6" height="${h}" fill="${badge.color}"/>
  <text x="29" y="23" text-anchor="middle" font-family="Verdana,sans-serif" font-size="11" fill="#ffffff">vet402</text>
  <text x="${cx}" y="16" text-anchor="middle" font-family="Verdana,sans-serif" font-size="10" fill="#ffffff">${label}</text>
  <text x="${cx}" y="30" text-anchor="middle" font-family="Verdana,sans-serif" font-size="9" fill="#eeeeee">${sub}</text>
</svg>`;
}
