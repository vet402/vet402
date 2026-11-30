import { L3_BASE_GAS_ABS_GWEI, L3_BASE_GAS_REL_TOLERANCE } from "./types";

const REL_TOLERANCE = 1e-9;

function decimalsShown(text: string): number | null {
  const m = /^-?\d+(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return null;
  return m[1] ? m[1].length : 0;
}

/** F16-style numeric match: float noise, seller rounding, or exact equality for balances. */
export function numbersMatch(expected: number, got: number, gotText: string): boolean {
  if (!Number.isFinite(expected) || !Number.isFinite(got)) return false;
  const scale = Math.max(1, Math.abs(expected), Math.abs(got));
  if (Math.abs(expected - got) <= REL_TOLERANCE * scale) return true;
  const d = decimalsShown(gotText);
  if (d === null || d > 15) return false;
  // 四捨五入（半単位）でも切り捨て・切り上げ（1 単位未満）でも、表示した桁で正しい値なら一致とする。
  // 1.23459 を 1.2345 と切り捨てて返す売り手を off と言わないため。
  const unit = 10 ** -d;
  return Math.abs(expected - got) < unit + REL_TOLERANCE * scale;
}

export function withinRelativeTolerance(observed: number, reference: number, relTol: number): boolean {
  if (!Number.isFinite(observed) || !Number.isFinite(reference)) return false;
  // 相対の幅は照合値そのものに対して取る（1 未満の為替レートで幅が広がりすぎないように）。
  if (reference === 0) return observed === 0;
  return Math.abs(observed - reference) / Math.abs(reference) <= relTol + REL_TOLERANCE;
}

export function withinBaseGasTolerance(observedGwei: number, referenceGwei: number): boolean {
  if (!Number.isFinite(observedGwei) || !Number.isFinite(referenceGwei)) return false;
  const absLimit = L3_BASE_GAS_ABS_GWEI;
  const relLimit = L3_BASE_GAS_REL_TOLERANCE * Math.abs(referenceGwei);
  const allowed = Math.max(absLimit, relLimit);
  return Math.abs(observedGwei - referenceGwei) <= allowed + REL_TOLERANCE;
}

export function diffOf(observed: number, reference: number): { abs: number; rel: number } {
  const abs = Math.abs(observed - reference);
  const scale = Math.max(1, Math.abs(reference));
  return { abs, rel: abs / scale };
}

export function parseNumericValue(raw: unknown): { value: number; text: string } | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return { value: raw, text: String(raw) };
  if (typeof raw === "string") {
    const t = raw.trim();
    if (t === "" || !Number.isFinite(Number(t))) return null;
    return { value: Number(t), text: t };
  }
  return null;
}