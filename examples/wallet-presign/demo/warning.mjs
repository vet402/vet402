/** Browser copy of src/presign.ts parsePresignResponse and src/warning.ts. Keep in sync (parity test in test/demo-parity.test.ts). */

function isObj(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const strOrNull = (x) => x === null || typeof x === "string";

function isAcceptRow(v) {
  if (!isObj(v)) return false;
  return (
    Number.isInteger(v.index) &&
    typeof v.readable === "boolean" &&
    (v.terms_match === null || typeof v.terms_match === "boolean") &&
    Array.isArray(v.reason_codes) &&
    v.reason_codes.every((c) => typeof c === "string") &&
    strOrNull(v.scheme) &&
    strOrNull(v.network) &&
    strOrNull(v.asset) &&
    strOrNull(v.amount) &&
    strOrNull(v.pay_to)
  );
}

export function parsePresignResponse(body) {
  if (!isObj(body)) return null;
  if (typeof body.resource_url !== "string") return null;
  if (!("recommendation" in body)) return null;
  const rec = body.recommendation;
  if (rec !== null && typeof rec !== "string") return null;
  if (!Array.isArray(body.reason_codes) || !body.reason_codes.every((c) => typeof c === "string")) return null;
  if (!Array.isArray(body.accepts) || !body.accepts.every(isAcceptRow)) return null;
  if (!Array.isArray(body.matching_accepts) || !body.matching_accepts.every((n) => Number.isInteger(n))) return null;
  return body;
}

function signableAccepts(response) {
  const listed = new Set(response.matching_accepts);
  return response.accepts.filter((a) => listed.has(a.index) && a.terms_match === true).map((a) => a.index);
}

function levelFrom(response) {
  if (response.recommendation === "BLOCK") return "stop";
  if (response.recommendation === "ALLOW") return signableAccepts(response).length > 0 ? "go" : "caution";
  return "caution";
}

function titleFor(level) {
  if (level === "stop") return "vet402 measured BLOCK before sign";
  if (level === "go") return "vet402 measured ALLOW before sign";
  return "vet402 measured caution before sign";
}

function summaryLines(response) {
  const lines = [];
  if (response.recommendation !== null) {
    lines.push(`vet402 recommendation is ${response.recommendation}.`);
  } else {
    lines.push("vet402 recommendation is unavailable.");
  }
  if (response.reason_codes.length > 0) {
    lines.push(`vet402 reason_codes: ${response.reason_codes.join(", ")}.`);
  }
  if (response.not_in_catalog) {
    lines.push("vet402 reports this seller is not in the catalog.");
  }
  if (typeof response.resource_url === "string") {
    lines.push(`vet402 resource_url ${response.resource_url}.`);
  }
  if (response.matching_accepts.length > 0) {
    lines.push(`vet402 matching_accepts: ${response.matching_accepts.join(", ")}.`);
  }
  return lines;
}

function acceptFactsLine(accept) {
  const parts = [`accept ${accept.index}`];
  if (accept.scheme) parts.push(`scheme ${accept.scheme}`);
  if (accept.network) parts.push(`network ${accept.network}`);
  if (accept.asset) parts.push(`asset ${accept.asset}`);
  if (accept.amount) parts.push(`amount ${accept.amount}`);
  if (accept.pay_to) parts.push(`pay_to ${accept.pay_to}`);
  if (!accept.readable) parts.push("readable false");
  if (accept.terms_match === true) {
    parts.push("terms_match true");
  } else if (accept.terms_match === false) {
    const codes = accept.reason_codes.length ? accept.reason_codes.join(", ") : "unknown";
    parts.push(`terms_match false (${codes})`);
  } else {
    const codes = accept.reason_codes.length ? accept.reason_codes.join(", ") : "resource_uncatalogued";
    parts.push(`terms_match unavailable (${codes})`);
  }
  return `vet402 measured ${parts.join(", ")}.`;
}

export function warningFor(response) {
  const parsed = parsePresignResponse(response);
  if (!parsed) {
    return {
      level: "caution",
      signAccepts: [],
      title: "vet402 presign response unreadable",
      lines: ["The presign JSON did not match the shape vet402 documents for POST /api/v1/check/presign."],
      perAccept: [],
    };
  }
  const level = levelFrom(parsed);
  const signAccepts = level === "go" ? signableAccepts(parsed) : [];
  const lines = summaryLines(parsed);
  if (level === "go") {
    lines.push(`Sign only accept ${signAccepts.join(" or ")}.`);
    if (signAccepts.length < parsed.accepts.length) lines.push("Other accept lines did not match the terms vet402 recorded.");
  }
  const perAccept = parsed.accepts.map((accept) => ({
    index: accept.index,
    lines: [acceptFactsLine(accept)],
  }));
  return {
    level,
    signAccepts,
    title: titleFor(level),
    lines,
    perAccept,
  };
}

export function withExtraWarningLines(model, extra) {
  if (extra.length === 0) return model;
  const level = model.level === "go" ? "caution" : model.level;
  if (level === model.level) return { ...model, lines: [...model.lines, ...extra] };
  const lines = model.lines.filter((l) => !l.startsWith("Sign only accept ") && !l.startsWith("Other accept lines did not match"));
  return { ...model, level, signAccepts: [], title: titleFor(level), lines: [...lines, ...extra] };
}
