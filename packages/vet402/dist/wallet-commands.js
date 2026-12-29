// cd ~ && npx -y vet402@latest wallet backup | restore. Exit code: 0 done or nothing to do, 2 the person stopped, 3 refused or failed.
import { clearDrafts, findWallet, installWallet, readWords, WINDOWS, writeFailed } from "./wallet-store.js";
import { personTerminal, withTerminal } from "./wallet-terminal.js";
import { parseSecret } from "./wallet-words.js";
const SETUP = "cd ~ && npx -y vet402@latest setup";
const BACKUP_REFUSED = "Recovery words are shown only in a terminal used by a person. Nothing was shown. Ask your user to open a terminal window and run: cd ~ && npx -y vet402@latest wallet backup";
const RESTORE_REFUSED = "Recovery words are entered only in a terminal used by a person. Nothing was written. Ask your user to open a terminal window and run: cd ~ && npx -y vet402@latest wallet restore";
const CAUTION = "Use a terminal window that no AI agent can read. Write the words on paper. Anyone who has them can spend the money.";
/** One place that writes the result, so a failure can never print what it was working on. */
async function finish(io, failed, run) {
    let r;
    try {
        r = await run();
    }
    catch {
        r = { code: 3, err: failed };
    }
    if (r.out)
        io.stdout.write(`${r.out}\n`);
    if (r.err)
        io.stderr.write(`${r.err}\n`);
    return r.code;
}
/** Numbered down each of three columns. */
function wordTable(words) {
    const rows = words.length / 3;
    const cell = (i) => `${String(i + 1).padStart(2)}. ${words[i].padEnd(10)}`;
    return Array.from({ length: rows }, (_, r) => `  ${cell(r)}${cell(r + rows)}${cell(r + 2 * rows)}`.trimEnd()).join("\n");
}
const tooSmall = ({ output }, rows) => (output.rows > 0 && output.rows < rows) || (output.columns > 0 && output.columns < 60);
export function walletBackup(home, io) {
    return finish(io, "The recovery words could not be shown.", async () => {
        if (process.platform === "win32")
            return { code: 3, err: WINDOWS };
        const tty = personTerminal(io);
        if (!tty)
            return { code: 3, err: BACKUP_REFUSED };
        return withTerminal(tty, async (session) => {
            const found = await findWallet(home);
            if (found.state === "none")
                return { code: 3, err: `No wallet was found. To create one, run: ${SETUP}` };
            if (found.state === "refused")
                return { code: 3, err: found.message };
            const { address, origin } = found.info;
            if (origin === "imported_key")
                return { code: 0, out: "You imported this key. Keep your original copy." };
            session.write(`${CAUTION}\n\nAddress   ${address}\nType the last 4 characters of the address to see the words: `);
            const typed = await session.readLine({ echo: true });
            if (typed === null)
                return { code: 2, err: "Nothing was shown." };
            if (typed.trim().toLowerCase() !== address.slice(-4).toLowerCase()) {
                return { code: 3, err: "Those are not the last 4 characters of the address. Nothing was shown." };
            }
            const words = await readWords(home, address);
            if (!words)
                return { code: 3, err: "The recovery words of this wallet could not be read. Nothing was shown." };
            const page = `vet402 recovery words\n\n${wordTable(words)}\n\nAddress   ${address}\nPress Enter to clear the screen. `;
            if (tooSmall(tty, page.split("\n").length + 1)) {
                return { code: 3, err: "Make the terminal window larger and run this again. Nothing was shown." };
            }
            session.show(page);
            await session.readLine({ echo: false });
            session.hide();
            return { code: 0, out: "The words were cleared from the screen." };
        });
    });
}
export function walletRestore(home, io) {
    return finish(io, "The wallet could not be restored.", async () => {
        if (process.platform === "win32")
            return { code: 3, err: WINDOWS };
        const tty = personTerminal(io);
        if (!tty)
            return { code: 3, err: RESTORE_REFUSED };
        const typed = await withTerminal(tty, async (session) => {
            const before = await findWallet(home);
            if (before.state === "refused")
                return { code: 3, err: before.message };
            session.write("Use the words of a small wallet only. They are saved on this computer, and programs that run as your user, including AI agents, can read them.\n\nEnter 12 or 24 recovery words, or a key that starts with 0x.\nWhat you type is not shown. Press Enter at the end: ");
            const text = await session.readLine({ echo: false });
            await session.drain();
            return text === null ? { code: 2, err: "Nothing was written." } : { text };
        });
        if (!("text" in typed))
            return typed;
        const parsed = await parseSecret(typed.text);
        if (!parsed.ok)
            return { code: 3, err: `${parsed.message} Nothing was written.` };
        const { secret } = parsed;
        let found = await findWallet(home);
        clearDrafts(home);
        if (found.state === "none") {
            try {
                if ((await installWallet(home, secret, secret.words === null ? "imported_key" : "restored_words")) === "installed") {
                    return {
                        code: 0,
                        out: `Wallet restored.\n  Address   ${secret.address}\n  Network   Base. Send USDC on Base only.\nThe 24-hour total starts again on this computer.\nNext: ${SETUP}`,
                    };
                }
            }
            catch (e) {
                return { code: 3, err: writeFailed(e) };
            }
            found = await findWallet(home);
        }
        if (found.state !== "ready")
            return { code: 3, err: found.state === "refused" ? found.message : writeFailed(null) };
        if (found.info.address === secret.address)
            return { code: 0, out: `Wallet found. Address ${secret.address} was kept.` };
        return {
            code: 3,
            err: `Another wallet is already here. Its address is ${found.info.address}. It was not changed, and nothing was written.\nTo use the other wallet, move the folder ~/.vet402/wallet to another place, keep it, and run this again. Money in the wallet that is here now stays at its address.`,
        };
    });
}
