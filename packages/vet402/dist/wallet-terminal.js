// The terminal of a person: the conditions for using it, hidden input, and a screen that is erased when it closes.
import { constants, openSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { ReadStream, WriteStream } from "node:tty";
/** The streams of this process. */
export function processWalletIo() {
    return {
        stdin: process.stdin,
        stdout: process.stdout,
        stderr: process.stderr,
        env: process.env,
        openTty() {
            try {
                const input = new ReadStream(openSync("/dev/tty", constants.O_RDONLY | constants.O_NOCTTY));
                return { input, output: new WriteStream(openSync("/dev/tty", constants.O_WRONLY | constants.O_NOCTTY)) };
            }
            catch {
                return null;
            }
        },
    };
}
// Set by AI apps in the commands they run. AI_AGENT, CLAUDECODE and CLAUDE_CODE_ENTRYPOINT were read in Claude Code and
// CURSOR_AGENT in the Cursor CLI on 2026-12-29. Other CLAUDE_CODE_* names are settings that people put in their profile.
const AGENT_MARKS = [
    "AI_AGENT",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CURSOR_AGENT",
    "CODEX_CI",
    "CODEX_SANDBOX",
    "CODEX_SANDBOX_NETWORK_DISABLED",
    "CODEX_THREAD_ID",
    "GEMINI_CLI",
];
/** The terminal of a person, or null. This prevents accidents. A program with its own terminal can still pass. */
export function personTerminal(io) {
    const { env } = io;
    if (!io.stdin.isTTY || !io.stdout.isTTY || !io.stderr.isTTY)
        return null;
    if (env["CI"] && !/^(0|false)$/i.test(env["CI"]))
        return null;
    if (AGENT_MARKS.some((name) => env[name]))
        return null;
    if (!env["TERM"] || env["TERM"] === "dumb")
        return null; // no second screen to erase
    const tty = io.openTty();
    if (tty && tty.input.isTTY && tty.output.isTTY && typeof tty.input.setRawMode === "function")
        return tty;
    tty?.input.destroy();
    tty?.output.destroy();
    return null;
}
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
/** Runs `run` with raw input. The settings and the screen come back on return, on an error and on a signal. */
export async function withTerminal(tty, run) {
    const { input, output } = tty;
    const decoder = new StringDecoder("utf8");
    let shown = false;
    let open = true;
    let ended = false;
    let onText = null;
    let onEnd = null;
    const hide = () => {
        if (!shown)
            return;
        shown = false;
        // Erased before the switch back, for terminals that have one screen.
        output.write("\x1b[H\x1b[J\x1b[?1049l");
    };
    const restore = () => {
        if (!open)
            return;
        open = false;
        try {
            hide();
            output.write("\x1b[?2004l");
        }
        catch {
            // The terminal is gone.
        }
        try {
            input.setRawMode(false);
        }
        catch {
            // The terminal is gone.
        }
    };
    const end = () => {
        ended = true;
        onEnd?.();
    };
    const onSignal = (signal) => {
        restore();
        for (const s of SIGNALS)
            process.removeListener(s, onSignal);
        process.kill(process.pid, signal);
    };
    const session = {
        write: (text) => void output.write(text),
        readLine: ({ echo }) => new Promise((resolve) => {
            const line = [];
            let escape = ""; // the start of a control sequence such as an arrow key
            let paste = false;
            const finish = (value) => {
                onText = onEnd = null;
                if (value !== null || !ended)
                    output.write("\r\n");
                resolve(value);
            };
            if (ended)
                return finish(null);
            onEnd = () => finish(null);
            onText = (text) => {
                for (const c of text) {
                    if (escape !== "") {
                        escape += c;
                        if (escape.length === 2 ? c === "[" || c === "O" : !/[@-~]/.test(c))
                            continue;
                        if (escape === "\x1b[200~")
                            paste = true;
                        if (escape === "\x1b[201~")
                            paste = false;
                        escape = "";
                    }
                    else if (c === "\x1b")
                        escape = c;
                    else if (c === "\x03" || c === "\x04")
                        return finish(null);
                    else if (c === "\r" || c === "\n") {
                        if (!paste)
                            return finish(line.join(""));
                        line.push(" ");
                    }
                    else if (c === "\x7f" || c === "\b") {
                        if (line.pop() !== undefined && echo)
                            output.write("\b \b");
                    }
                    else if (c === "\x15") {
                        if (echo)
                            output.write("\b \b".repeat(line.length));
                        line.length = 0;
                    }
                    else if (c === "\t")
                        line.push(" ");
                    else if (c >= " ") {
                        line.push(c);
                        if (echo)
                            output.write(c);
                    }
                }
            };
        }),
        drain: () => new Promise((resolve) => setTimeout(resolve, 200)),
        show(text) {
            shown = true;
            output.write(`\x1b[?1049h\x1b[H\x1b[J${text}`);
        },
        hide,
    };
    output.on("error", end);
    input.on("error", end);
    input.on("end", end);
    input.on("close", end);
    input.on("data", (chunk) => onText?.(decoder.write(chunk)));
    for (const s of SIGNALS)
        process.on(s, onSignal);
    process.on("exit", restore);
    try {
        input.setRawMode(true);
        output.write("\x1b[?2004h"); // a paste is marked, so a line break inside it is not Enter
        return await run(session);
    }
    finally {
        restore();
        process.removeListener("exit", restore);
        for (const s of SIGNALS)
            process.removeListener(s, onSignal);
        input.destroy();
        output.destroy();
    }
}
