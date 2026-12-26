/**
 * Did the paid answer arrive? (safePay B1)
 *
 * "Delivered" means: an HTTP 2xx status, a body with at least one byte, and a Content-Type that
 * matches the type the seller declared in its 402. When the 402 also declares the shape of the
 * output (a JSON Schema), the body is checked against that shape and the answer goes in
 * `shapeMatches`. A shape that does not match does not change `delivered`.
 *
 * Pure functions. No network, no clock.
 */
import { canonicalListingNetwork, sameAddress } from "./terms-match.js";
function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
const SCHEMA_KEYS = ["type", "properties", "items", "required", "enum"];
function looksLikeJsonSchema(v) {
    return isObject(v) && SCHEMA_KEYS.some((k) => Object.hasOwn(v, k));
}
const ENVELOPE_PROPERTY_NAMES = new Set(["type", "example", "format"]);
function isTypeDescriptionField(v) {
    if (typeof v === "string")
        return true;
    if (!isObject(v))
        return false;
    if (typeof v.type === "string" && !Object.hasOwn(v, "properties"))
        return true;
    if (Object.hasOwn(v, "const"))
        return true;
    if (Array.isArray(v.enum) && v.enum.length === 1)
        return true;
    return false;
}
/**
 * JSON Schema wrappers ({type, example, …}) describe an example shape, not the paid answer shape.
 * When this cannot be told apart from a one-field real declaration, returns true (do not verify).
 */
export function isSchemaEnvelopeOnly(schema) {
    if (!looksLikeJsonSchema(schema))
        return false;
    const props = schema.properties;
    if (!isObject(props))
        return false;
    const names = Object.keys(props);
    if (!names.every((n) => ENVELOPE_PROPERTY_NAMES.has(n)))
        return false;
    if (!Object.hasOwn(props, "type") || !isTypeDescriptionField(props.type))
        return false;
    if (Array.isArray(schema.required)) {
        for (const key of schema.required) {
            if (typeof key !== "string")
                return false;
            if (key !== "type" && key !== "example")
                return false;
        }
    }
    return true;
}
function outputSchemaForDelivery(schema) {
    if (schema === null)
        return null;
    return isSchemaEnvelopeOnly(schema) ? null : schema;
}
/** Decode the base64 JSON of a `payment-required` header. Null when it does not parse. */
export function decodePaymentRequired(raw) {
    if (!raw)
        return null;
    try {
        const text = new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)));
        const parsed = JSON.parse(text);
        return isObject(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
function samePayee(a, b) {
    if (typeof a !== "string")
        return false;
    return /^0x/i.test(a) && /^0x/i.test(b) ? sameAddress(a, b) : a === b;
}
function rowNetwork(a) {
    return typeof a.network === "string" ? canonicalListingNetwork(a.network) : null;
}
function paidAccept(accepts, payTo, network) {
    const netCanon = network === null ? null : canonicalListingNetwork(network);
    let fits;
    if (payTo === null) {
        fits = accepts;
        if (netCanon !== null)
            fits = accepts.filter((a) => rowNetwork(a) === netCanon);
    }
    else {
        const samePayTo = accepts.filter((a) => samePayee(a.payTo, payTo));
        if (netCanon !== null) {
            const onNetwork = samePayTo.filter((a) => rowNetwork(a) === netCanon);
            fits = onNetwork.length > 0 ? onNetwork : samePayTo;
        }
        else {
            fits = samePayTo.length > 0 ? samePayTo : accepts;
        }
    }
    if (fits.length === 0)
        return undefined;
    const declared = (a) => JSON.stringify([a.mimeType ?? null, a.outputSchema ?? null]);
    return fits.every((a) => declared(a) === declared(fits[0])) ? fits[0] : undefined;
}
/**
 * Read the declared media type and output shape from a decoded 402.
 * x402 v2 puts the type on `resource.mimeType`. v1 puts it on each accept as `mimeType` and the
 * shape on `outputSchema.output`. The Bazaar extension can carry the shape on
 * `extensions.bazaar.schema.properties.output` or `extensions.bazaar.info.output.schema`.
 * `payTo` picks the accept that was paid when there is more than one, and `network` picks it among
 * accepts that share that payTo. When several still fit and they declare different outputs, none is used.
 */
export function readDeclaredOutput(challenge, payTo = null, network = null) {
    if (challenge === null)
        return { mimeType: null, outputSchema: null };
    const accepts = Array.isArray(challenge.accepts) ? challenge.accepts.filter(isObject) : [];
    const paid = paidAccept(accepts, payTo, network);
    let mimeType = null;
    const resource = challenge.resource;
    if (isObject(resource) && typeof resource.mimeType === "string" && resource.mimeType.trim() !== "")
        mimeType = resource.mimeType.trim();
    else if (paid && typeof paid.mimeType === "string" && paid.mimeType.trim() !== "")
        mimeType = paid.mimeType.trim();
    let outputSchema = null;
    const v1 = paid && isObject(paid.outputSchema) ? paid.outputSchema.output : undefined;
    if (looksLikeJsonSchema(v1))
        outputSchema = outputSchemaForDelivery(v1);
    const ext = isObject(challenge.extensions) ? challenge.extensions : null;
    const bazaar = ext && isObject(ext.bazaar) ? ext.bazaar : null;
    if (outputSchema === null && bazaar) {
        const schema = isObject(bazaar.schema) ? bazaar.schema : null;
        const fromSchema = schema && isObject(schema.properties) ? schema.properties.output : undefined;
        if (looksLikeJsonSchema(fromSchema))
            outputSchema = outputSchemaForDelivery(fromSchema);
        const info = isObject(bazaar.info) ? bazaar.info : null;
        const out = info && isObject(info.output) ? info.output : null;
        if (outputSchema === null && out && looksLikeJsonSchema(out.schema))
            outputSchema = outputSchemaForDelivery(out.schema);
    }
    return { mimeType, outputSchema };
}
function mediaType(v) {
    return v.split(";")[0].trim().toLowerCase();
}
/** True when the answer's Content-Type matches the declared type. `*` wildcards are honoured. */
export function contentTypeMatches(declared, actual) {
    if (declared === null)
        return true;
    if (actual === null || actual.trim() === "")
        return false;
    const d = mediaType(declared);
    const a = mediaType(actual);
    if (d === "*/*" || d === a)
        return true;
    const [dt, ds] = d.split("/");
    const [at, as] = a.split("/");
    if (ds === "*")
        return dt === at;
    // "application/json" declared, "application/problem+json" answered: the same syntax, so it matches.
    if (dt === at && ds === "json" && typeof as === "string" && as.endsWith("+json"))
        return true;
    return false;
}
function typeOf(v) {
    if (v === null)
        return "null";
    if (Array.isArray(v))
        return "array";
    if (typeof v === "number")
        return Number.isInteger(v) ? "integer" : "number";
    return typeof v;
}
function typeAllowed(declared, value) {
    const actual = typeOf(value);
    const list = Array.isArray(declared) ? declared : [declared];
    return list.some((t) => t === actual || (t === "number" && actual === "integer"));
}
/**
 * Check `value` against the subset of JSON Schema that x402 sellers use: `type`, `properties`,
 * `required`, `items` and `enum`. Other keywords are ignored. Returns null when it matches, or
 * the JSON path of the first mismatch.
 */
export function shapeMismatch(schema, value, path = "$") {
    if (Object.hasOwn(schema, "type") && !typeAllowed(schema.type, value))
        return path;
    if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value)))
        return path;
    if (isObject(value)) {
        if (Array.isArray(schema.required)) {
            for (const key of schema.required) {
                if (typeof key === "string" && !Object.hasOwn(value, key))
                    return `${path}.${key}`;
            }
        }
        if (isObject(schema.properties)) {
            for (const [key, sub] of Object.entries(schema.properties)) {
                if (!Object.hasOwn(value, key) || !isObject(sub))
                    continue;
                const miss = shapeMismatch(sub, value[key], `${path}.${key}`);
                if (miss !== null)
                    return miss;
            }
        }
    }
    if (Array.isArray(value) && isObject(schema.items)) {
        for (let i = 0; i < value.length; i += 1) {
            const miss = shapeMismatch(schema.items, value[i], `${path}[${i}]`);
            if (miss !== null)
                return miss;
        }
    }
    return null;
}
/** The B1 verdict for one answer. `body` is the full body as bytes. */
export function judgeDelivery(answer, declared) {
    if (answer === null)
        return { delivered: false, shapeMatches: null, reason: "no_response" };
    if (answer.status < 200 || answer.status > 299)
        return { delivered: false, shapeMatches: null, reason: "status_not_2xx" };
    // The body broke off, never ended, or went past the size limit.
    if (answer.broken === true)
        return { delivered: false, shapeMatches: null, reason: "incomplete_body" };
    if (answer.body.byteLength === 0)
        return { delivered: false, shapeMatches: null, reason: "empty_body" };
    if (!contentTypeMatches(declared.mimeType, answer.contentType)) {
        return { delivered: false, shapeMatches: null, reason: "content_type_mismatch" };
    }
    if (declared.outputSchema === null)
        return { delivered: true, shapeMatches: null, reason: "ok" };
    let parsed;
    try {
        parsed = JSON.parse(new TextDecoder().decode(answer.body));
    }
    catch {
        return { delivered: true, shapeMatches: false, reason: "body_not_json" };
    }
    const miss = shapeMismatch(declared.outputSchema, parsed);
    return miss === null
        ? { delivered: true, shapeMatches: true, reason: "ok" }
        : { delivered: true, shapeMatches: false, reason: `shape_mismatch:${miss}` };
}
