export type RoleDecisionJsonNumber = {
    kind: "number";
    raw: string;
};
export type RoleDecisionJsonValue = {
    kind: "null";
} | {
    kind: "boolean";
    value: boolean;
} | RoleDecisionJsonNumber | {
    kind: "string";
    value: string;
} | {
    kind: "array";
    items: RoleDecisionJsonValue[];
} | {
    kind: "object";
    entries: Map<string, RoleDecisionJsonValue>;
};
export type ParseRoleDecisionJsonResult = {
    ok: true;
    value: RoleDecisionJsonValue;
} | {
    ok: false;
    error: "duplicate_key" | "invalid" | "depth_exceeded";
};
export declare function decodeJsonString(text: string, start: number): {
    end: number;
    value: string;
} | null;
export declare function parseRoleDecisionJson(text: string): ParseRoleDecisionJsonResult;
export declare function roleDecisionJsonToJs(value: RoleDecisionJsonValue): unknown;
export declare function jsonNumberLiteralUnsafe(literal: string): boolean;
export declare function resolveJsonPointer(doc: unknown, pointer: string): {
    ok: true;
    value: unknown;
} | {
    ok: false;
};
export declare function pointerValueUnsafeInSource(root: RoleDecisionJsonValue, pointer: string): boolean;
/** @internal */
export declare function __testOnlyJsonValuesEqual(a: unknown, b: unknown): boolean;
/** @internal */
export declare function __testOnlyTreeToComparable(tree: RoleDecisionJsonValue): unknown;
