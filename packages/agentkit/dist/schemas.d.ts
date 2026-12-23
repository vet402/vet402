import { z } from "zod";
export declare const Vet402PayInputSchema: z.ZodObject<{
    url: z.ZodString;
    method: z.ZodOptional<z.ZodString>;
    body: z.ZodOptional<z.ZodString>;
    headers: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    continueFrom: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
