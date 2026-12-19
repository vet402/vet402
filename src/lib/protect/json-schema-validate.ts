/** Minimal JSON Schema draft 2020-12 subset for Protect declaration acceptance (P2-1). */

export type JsonSchemaDoc = Record<string, unknown>;

const ROOT_ONLY_KEYS = new Set(["$schema", "$id"]);
const SUPPORTED_KEYWORDS = new Set([
  ...ROOT_ONLY_KEYS,
  "type",
  "enum",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "items",
  "additionalProperties",
  "required",
  "properties",
]);
const UNSUPPORTED_KEYWORDS = new Set([
  "$ref",
  "$defs",
  "definitions",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "dependentRequired",
  "dependentSchemas",
  "prefixItems",
  "unevaluatedProperties",
  "unevaluatedItems",
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Registration-time guard: reject schemas the runtime evaluator cannot apply (spec §4.1). */
export function registrationJsonSchemaSubsetError(
  schema: JsonSchemaDoc,
  atRoot = true,
): string | null {
  for (const key of Object.keys(schema)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) {
      return `Unsupported JSON Schema keyword: ${key}.`;
    }
    if (!atRoot && ROOT_ONLY_KEYS.has(key)) {
      return `JSON Schema meta keyword ${key} is only allowed at the document root.`;
    }
    if (!SUPPORTED_KEYWORDS.has(key)) {
      return `Unsupported JSON Schema keyword: ${key}.`;
    }
  }

  const properties = schema.properties;
  if (isObject(properties)) {
    for (const sub of Object.values(properties)) {
      if (!isObject(sub)) continue;
      const err = registrationJsonSchemaSubsetError(sub, false);
      if (err) return err;
    }
  }

  const items = schema.items;
  if (isObject(items)) {
    const err = registrationJsonSchemaSubsetError(items, false);
    if (err) return err;
  }

  return null;
}

function typeMatches(value: unknown, typeName: string): boolean {
  switch (typeName) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "object":
      return isObject(value) && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    default:
      return false;
  }
}

function typesOf(schema: JsonSchemaDoc): string[] {
  const t = schema.type;
  if (typeof t === "string") return [t];
  if (Array.isArray(t)) return t.filter((x) => typeof x === "string") as string[];
  return [];
}

export function validateAgainstJsonSchema(value: unknown, schema: JsonSchemaDoc): boolean {
  const types = typesOf(schema);
  if (types.length > 0 && !types.some((t) => typeMatches(value, t))) return false;

  if (typeof schema.enum === "object" && Array.isArray(schema.enum)) {
    if (!schema.enum.some((e) => Object.is(e, value))) return false;
  }

  if (typeof value === "string") {
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) return false;
      } catch {
        return false;
      }
    }
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
    if (typeof schema.maximum === "number" && value > schema.maximum) return false;
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return false;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return false;
    const itemSchema = schema.items;
    if (isObject(itemSchema)) {
      for (const item of value) {
        if (!validateAgainstJsonSchema(item, itemSchema)) return false;
      }
    }
  }

  if (isObject(value)) {
    if (schema.additionalProperties === false) {
      const props = isObject(schema.properties) ? Object.keys(schema.properties) : [];
      for (const key of Object.keys(value)) {
        if (!props.includes(key)) return false;
      }
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key !== "string" || !(key in value)) return false;
      }
    }
    const properties = schema.properties;
    if (isObject(properties)) {
      for (const [key, sub] of Object.entries(properties)) {
        if (key in value && isObject(sub)) {
          if (!validateAgainstJsonSchema(value[key], sub)) return false;
        }
      }
    }
  }

  return true;
}