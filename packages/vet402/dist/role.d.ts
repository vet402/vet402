export declare const ROLE_USAGE: string;
export declare function runRole(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, opts?: {
    home?: string;
    env?: NodeJS.ProcessEnv;
}): Promise<number>;
