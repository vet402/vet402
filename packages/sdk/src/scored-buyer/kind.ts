import { fxReference } from "./kinds/fx-reference.js";
import { tempMax } from "./kinds/temp-max.js";

export type KindName = "temp_max" | "fx_reference";
export type Window = { start_ms: number; end_ms: number };

/**
 * What one kind of question knows. Everything else of the scored buyer is the same for all of them. `value_dc` holds the
 * value in the kind's own whole unit: a tenth of a degree, or the smallest step of an exchange rate.
 */
export type Kind = {
  name: KindName;
  answer_source: string;
  /** What a subject looks like. The `station` field of every record holds it, and no two kinds share one. */
  subject: RegExp;
  /** The time zone of a subject, or null when it is not known. */
  timeZone(subject: string): string | null;
  /** The time that one date of a subject covers. Null when this date has no answer. */
  window(subject: string, date: string): Window | null;
  /** The date that is bought now. */
  target(nowMs: number): string;
  values: readonly [min: number, max: number];
  hours: readonly [min: number, max: number];
  read(input: { body: unknown; subject: string; date: string }): ({ ok: true; value_dc: number; period_start_ms: number; period_end_ms: number }) | { ok: false; problem: string };
};

export const kindNamed = (name: unknown): Kind | null => [tempMax, fxReference].find((k) => k.name === name) ?? null;
/** The subject alone says which kind a record belongs to, so no record and no setting names it a second time. */
export const kindOf = (subject: unknown): Kind | null => (typeof subject === "string" && [tempMax, fxReference].find((k) => k.subject.test(subject))) || null;
