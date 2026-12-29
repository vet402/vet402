export type Terminal = {
    input: NodeJS.ReadStream;
    output: NodeJS.WriteStream;
};
export type WalletIo = {
    stdin: NodeJS.ReadStream;
    stdout: NodeJS.WriteStream;
    stderr: NodeJS.WriteStream;
    env: NodeJS.ProcessEnv;
    /** A new pair of streams on /dev/tty, or null. The wallet commands close them. */
    openTty(): Terminal | null;
};
/** The streams of this process. */
export declare function processWalletIo(): WalletIo;
/** The terminal of a person, or null. This prevents accidents. A program with its own terminal can still pass. */
export declare function personTerminal(io: WalletIo): Terminal | null;
export type Session = {
    write(text: string): void;
    /** One line, or null when the person cancels with Ctrl-C or Ctrl-D or the terminal goes away. */
    readLine(options: {
        echo: boolean;
    }): Promise<string | null>;
    /** Drops what is still arriving, so the rest of a paste does not reach the shell. */
    drain(): Promise<void>;
    /** Shows text on the second screen of the terminal until hide() or the end of the session. */
    show(text: string): void;
    hide(): void;
};
/** Runs `use` with raw input. The settings and the screen come back on return, on an error and on a signal. */
export declare function withTerminal<T>(tty: Terminal, use: (session: Session) => Promise<T>): Promise<T>;
