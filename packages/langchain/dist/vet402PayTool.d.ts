import { type ToolRunnableConfig } from "@langchain/core/tools";
import { z } from "zod";
import { type Vet402PayToolOptions } from "./pay-tool-core.js";
export declare function vet402PayTool(options: Vet402PayToolOptions): import("@langchain/core/tools").DynamicStructuredTool<z.ZodObject<{
    url: z.ZodString;
    method: z.ZodOptional<z.ZodString>;
    body: z.ZodOptional<z.ZodString>;
    headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    continueFrom: z.ZodOptional<z.ZodString>;
}, z.core.$strip>, {
    url: string;
    method?: string | undefined;
    body?: string | undefined;
    headers?: Record<string, string> | undefined;
    continueFrom?: string | undefined;
}, {
    url: string;
    method?: string | undefined;
    body?: string | undefined;
    headers?: Record<string, string> | undefined;
    continueFrom?: string | undefined;
}, string, unknown, "vet402_pay"> & {
    invoke(input: unknown, config?: ToolRunnableConfig): Promise<unknown>;
};
