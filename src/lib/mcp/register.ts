// ============================================================
// 道具の登録を通す包み（2026-12-28 F01・F04・F17・F21）。
// 入口: withToolContract。registerVet402Tools は、素の server の代わりにこれへ登録する。することは 4 つ:
//   1. 使わなかった引数を、答え（誤りの答えも）の先頭の ignored_arguments と ignored_note に出す。
//   2. お金の口（request_payment_approval）は、知らない引数があれば何も作らずに断る。
//   3. tools/list に出す outputSchema を、最上位の欄の名前だけにする。答えの検査は今までどおり全部の欄で行う。
//   4. text を短くする（answer-text.ts）。
// 絞った入口（entries.ts の PAY_ENTRY）では、表に無い道具を登録せず、structuredContent も短い形にする。
// ============================================================
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { answerText, compactAnswer, COMPACT_FIELDS } from "./answer-text";
import { FULL_ENTRY, type McpEntry } from "./entries";
import { IGNORED_MAX, ignoredArguments, ignoredNote, limitsPayment, type IgnoredArgument } from "./ignored-args";
import { ignoredFields } from "./schemas";
import { ERROR_TEXT } from "./text";

type Result = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
type Handler = (args: never, unused: IgnoredArgument[]) => Promise<Result>;
type Listed = (io: { target: string }) => Record<string, unknown>;

/** 知らない引数があれば断る道具。上限の名前の間違いが、既定の上限のまま通らないようにする。 */
const REFUSES_UNKNOWN: ReadonlySet<string> = new Set(["request_payment_approval"]);

function withListing<T extends z.ZodType>(schema: T, listing: { input?: Listed; output?: Listed }): T {
  const standard = schema["~standard"] as unknown as { jsonSchema: { input: Listed; output: Listed } };
  Object.defineProperty(schema, "~standard", {
    configurable: true,
    value: { ...standard, jsonSchema: { input: listing.input ?? standard.jsonSchema.input, output: listing.output ?? standard.jsonSchema.output } },
  });
  return schema;
}

const listedOutputs = new WeakMap<z.ZodObject, z.ZodObject>();
const listedInputs = new WeakMap<z.ZodObject, z.ZodObject>();

/** 検査は全部の欄、一覧に載せるのは最上位の欄の名前だけ。欄の意味は /docs/mcp と openapi にある。 */
export function listedOutput(schema: z.ZodObject): z.ZodObject {
  const hit = listedOutputs.get(schema);
  if (hit) return hit;
  const full = schema.extend(ignoredFields);
  const names = Object.keys(full.shape);
  const made = withListing(full, {
    output: () => ({ type: "object", properties: Object.fromEntries(names.map((n) => [n, {}])), additionalProperties: false }),
  });
  listedOutputs.set(schema, made);
  return made;
}

/** SDK（@modelcontextprotocol/server の formatIssue）と同じ書き方。SDK は外に出していない。両方の入口で文が同じかは試験が見る。 */
const issueLine = (i: z.core.$ZodIssue): string => (i.path.length ? `${i.path.map(String).join(".")}: ${i.message}` : i.message);

const compactOutputs = new Map<string, z.ZodObject>();

/** 短い形の outputSchema。答えに出うる最上位の欄だけを載せ、ほかの欄があれば断る。中の値は、短くする前に全部の schema で検査してある。 */
function compactOutput(name: string): z.ZodObject {
  const hit = compactOutputs.get(name);
  if (hit) return hit;
  const names = [...Object.keys(ignoredFields), ...COMPACT_FIELDS[name]!];
  const made = withListing(z.strictObject(Object.fromEntries(names.map((n) => [n, z.unknown().optional()]))), {
    output: () => ({ type: "object", properties: Object.fromEntries(names.map((n) => [n, {}])), additionalProperties: false }),
  });
  compactOutputs.set(name, made);
  return made;
}

/**
 * JSON Schema の版の印（$schema）を落とす。MCP の既定と同じ版なので、道具の数だけ繰り返さない。
 * hidden は、今の設定では送ると必ず断られる引数。一覧に載せない（送られた時の扱いは変えない）。
 */
export function listedInput(schema: z.ZodObject, hidden: readonly string[] = []): z.ZodObject {
  const hit = hidden.length === 0 ? listedInputs.get(schema) : undefined;
  if (hit) return hit;
  const meta = schema.meta();
  const json = (schema["~standard"] as unknown as { jsonSchema: { input: Listed } }).jsonSchema.input;
  const copy = schema.clone();
  const made = withListing(meta ? copy.meta(meta) : copy, {
    input: (io) => {
      const { $schema: _version, ...rest } = json(io);
      void _version;
      if (hidden.length === 0) return rest;
      const properties = Object.fromEntries(Object.entries(rest.properties as Record<string, unknown>).filter(([k]) => !hidden.includes(k)));
      return { ...rest, properties };
    },
  });
  if (hidden.length === 0) listedInputs.set(schema, made);
  return made;
}

function refusal(tool: string, unused: readonly IgnoredArgument[], allowed: readonly string[]): Result {
  const meant = Object.fromEntries(unused.flatMap((a) => (a.did_you_mean ? [[a.name, a.did_you_mean]] : [])));
  const names = unused.slice(0, IGNORED_MAX).map((a) => a.name);
  const body = {
    error: "invalid_arguments",
    message: `${ERROR_TEXT.invalid_arguments} Not known: ${names.join(", ")}.`,
    unknown: names,
    did_you_mean: meant,
    allowed: [...allowed],
  };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
}

function withNote(result: Result, unused: readonly IgnoredArgument[]): Result {
  const mark = { ignored_arguments: unused.slice(0, IGNORED_MAX), ignored_note: ignoredNote(unused) };
  if (result.structuredContent) return { ...result, structuredContent: { ...mark, ...result.structuredContent } };
  const first = result.content[0];
  if (!result.isError || !first) return result;
  try {
    const body = JSON.parse(first.text) as Record<string, unknown>;
    return { ...result, content: [{ type: "text", text: JSON.stringify({ ...body, ...mark }) }] };
  } catch {
    return result;
  }
}

/** この答えが使わなかった引数に、お金の上限・網・受取先のつもりの物があるか。 */
export const unusedLimit = (unused: readonly IgnoredArgument[]): boolean => unused.some(limitsPayment);

export type ToolRegistrar = {
  registerTool<I extends z.ZodObject>(
    name: string,
    config: { title: string; description: string; inputSchema: I; outputSchema: z.ZodObject; annotations: Record<string, unknown>; hiddenInputs?: readonly string[] },
    handler: (args: z.output<I>, unused: IgnoredArgument[]) => Promise<Result>,
  ): void;
};

/** state.sentArguments は、route が JSON-RPC の本文から写した、検査の前の引数。 */
export function withToolContract(server: McpServer, state: { sentArguments?: unknown }, entry: McpEntry = FULL_ENTRY): ToolRegistrar {
  return {
    registerTool(name, { hiddenInputs, ...config }, handler) {
      if (entry.tools && !entry.tools.has(name)) return;
      const allowed = Object.keys(config.inputSchema.shape);
      const run = async (args: unknown): Promise<Result> => {
        const unused = ignoredArguments(state.sentArguments, allowed);
        if (unused.length > 0 && REFUSES_UNKNOWN.has(name)) return refusal(name, unused, allowed);
        const raw = await (handler as unknown as Handler)(args as never, unused);
        const result = unused.length > 0 ? withNote(raw, unused) : raw;
        if (result.isError || !result.structuredContent) return result;
        if (entry.compact) {
          // 短くする前に、/mcp で SDK が行うのと同じ検査を通す（短い形は中の値を見ないため）。
          const checked = listedOutput(config.outputSchema).safeParse(result.structuredContent);
          if (!checked.success) throw new Error(`Output validation error: Invalid structured content for tool ${name}: ${checked.error.issues.map(issueLine).join(", ")}`);
          const short = compactAnswer(name, result.structuredContent, (args ?? {}) as Record<string, unknown>);
          return { structuredContent: short, content: [{ type: "text", text: JSON.stringify(short) }] };
        }
        return { ...result, content: [{ type: "text", text: answerText(name, result.structuredContent, (args ?? {}) as Record<string, unknown>) }] };
      };
      server.registerTool(
        name,
        { ...config, inputSchema: listedInput(config.inputSchema, hiddenInputs), outputSchema: entry.compact ? compactOutput(name) : listedOutput(config.outputSchema) } as never,
        run as never,
      );
    },
  };
}
