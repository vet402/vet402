import { z } from "zod";
import { PARENT_ORDER_REF_REASON_CODES } from "@/lib/parent-order-ref/reason-codes";

/** Spec §4.6 does not define a caller-adjustable bind window. Default matches the 7-day TTL used by nearby signed artifacts. */
export const DEFAULT_MAX_BIND_AGE_SECONDS = 604_800;
export const MAX_ISSUED_AT_FUTURE_SKEW_SECONDS = 300;
export const PARENT_ORDER_REF_TYPE = "parent_order_ref.v1" as const;

const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hexSig = z.string().regex(/^0x[0-9a-fA-F]+$/);

export const subcontractBindSchema = z
  .object({
    child_payment_info_hash: bytes32,
    parent_commitment: bytes32,
    role: z.literal("subcontract"),
    issued_at: z.number().int().nonnegative(),
    signature: hexSig,
  })
  .strict();

export const parentOrderRefV1Schema = z
  .object({
    type: z.literal(PARENT_ORDER_REF_TYPE),
    parent_commitment: bytes32,
    subcontract_bind: subcontractBindSchema,
    subcontractor_agent: address,
  })
  .strict();

export const verifyParentOrderRefRequestSchema = z
  .object({
    child_payment_info_hash: bytes32,
    parent_order_ref: parentOrderRefV1Schema,
    chain_id: z.number().int().positive(),
    parent_reveal: z
      .object({
        parent_payment_info_hash: bytes32,
        parent_chain_hash: bytes32,
        salt: bytes32,
      })
      .strict()
      .optional(),
    max_bind_age_seconds: z.number().int().positive().max(DEFAULT_MAX_BIND_AGE_SECONDS).optional(),
  })
  .strict();

export const verifyParentOrderRefHttpResponseSchema = z
  .object({
    valid: z.boolean(),
    reason_code: z.enum(PARENT_ORDER_REF_REASON_CODES),
    checked_at: z.string(),
    parent_commitment: bytes32.optional(),
  })
  .strict();

/** Signed with the well-known throwaway test key. issued_at is fixed so tests can freeze the clock. */
export const PARENT_ORDER_REF_V1_EXAMPLES = [
  {
    type: PARENT_ORDER_REF_TYPE,
    parent_commitment: "0x313091fd86ba1fc5ca9b7bbe0c872eb4165e8f2f4cf0dbaa0f8235f9334ba1ab",
    subcontract_bind: {
      child_payment_info_hash: "0x" + "22".repeat(32),
      parent_commitment: "0x313091fd86ba1fc5ca9b7bbe0c872eb4165e8f2f4cf0dbaa0f8235f9334ba1ab",
      role: "subcontract" as const,
      issued_at: 1_700_000_000,
      signature:
        "0x99e0e510175181c4227a3cb2c3358e8acd8786abd5c57c72d7e00c227575ab7b5f84c88c01b87be6108999465df24f441925d44df812257e4cffc1cb4a3050061c",
    },
    subcontractor_agent: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  },
] as const;

type JsonSchema = Record<string, unknown>;

function stripSchemaKeyword(schema: JsonSchema): JsonSchema {
  const { $schema: _ignored, ...rest } = schema;
  return rest;
}

function jsonSchemaOf(schema: z.ZodType): JsonSchema {
  return stripSchemaKeyword(schema.toJSONSchema({ target: "draft-2020-12" }) as JsonSchema);
}

export function parentOrderRefV1JsonSchema(): JsonSchema {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://vet402.com/schemas/parent_order_ref.v1.json",
    ...jsonSchemaOf(parentOrderRefV1Schema),
    examples: PARENT_ORDER_REF_V1_EXAMPLES,
  };
}

export function verifyParentOrderRefIoJsonSchema(): JsonSchema {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://vet402.com/schemas/verify_parent_order_ref_io.v1.json",
    type: "object",
    additionalProperties: false,
    required: ["request", "response"],
    properties: {
      request: jsonSchemaOf(verifyParentOrderRefRequestSchema),
      response: jsonSchemaOf(verifyParentOrderRefHttpResponseSchema),
    },
  };
}
