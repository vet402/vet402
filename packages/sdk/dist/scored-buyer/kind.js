import { fxReference } from "./kinds/fx-reference.js";
import { tempMax } from "./kinds/temp-max.js";
export const kindNamed = (name) => [tempMax, fxReference].find((k) => k.name === name) ?? null;
/** The subject alone says which kind a record belongs to, so no record and no setting names it a second time. */
export const kindOf = (subject) => (typeof subject === "string" && [tempMax, fxReference].find((k) => k.subject.test(subject))) || null;
