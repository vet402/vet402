// vet402 role: per-role wallets and caps on this computer. Not connected to payments yet (stage B).
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { chmodSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { ROLE_NAME_RE, assertKeyFileUsable, formatUsdFromAtomic, isRoleAllowHostValid, loadRoles, normalizeRoleAllowHost, parseHumanUsdToAtomic, parseRoleStopText, parseRolesFileJson, rolesPaths, ROLES_FILE_VERSION, } from "@vet402/sdk/roles";
import { kindOf, writeWhole } from "./setup-apps.js";
import { printable } from "./init-note.js";
const ROLE = "cd ~ && npx -y vet402@latest role";
export const ROLE_USAGE = `usage: VET402_ROLES=1 ${ROLE} add --name <role> --address <0x..> --key-file <path> --max-day <usd> --allow-host <host> [--machine-max-day <usd>] [--json]\n` +
    `       VET402_ROLES=1 ${ROLE} list [--json]\n` +
    `       VET402_ROLES=1 ${ROLE} set [--machine-max-day <usd>] [--name <role> --max-day <usd> [--allow-host <host>...]] [--json]\n` +
    `       VET402_ROLES=1 ${ROLE} remove --name <role> [--json]\n` +
    `       VET402_ROLES=1 ${ROLE} stop <name|*> [--json]\n` +
    `       VET402_ROLES=1 ${ROLE} start <name|*> [--json]\n` +
    `       VET402_ROLES=1 ${ROLE} --help`;
const STAGE_NOTE = "設定だけ。買う道にはまだつながっていない";
const CLOSED_NOTE = "まだ開いていない";
function rolesEnabled(env) {
    return env["VET402_ROLES"]?.trim() === "1";
}
function assertVet402Root(root) {
    const kind = kindOf(root);
    if (kind === "link")
        throw new Error("~/.vet402 is a link. role needs a folder there.");
    if (kind === "file" || kind === "other")
        throw new Error("~/.vet402 is not a folder.");
    if (kind === "folder" && process.getuid && statSync(root).uid !== process.getuid()) {
        throw new Error("~/.vet402 belongs to another user.");
    }
}
function ensureVet402Root(root) {
    assertVet402Root(root);
    if (kindOf(root) === "none") {
        mkdirSync(root, { recursive: true, mode: 0o700 });
        assertVet402Root(root);
    }
    chmodSync(root, 0o700);
}
function pidAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        return e.code === "EPERM";
    }
}
function readLock(path) {
    try {
        const raw = readFileSync(path, "utf8");
        let parsed = false;
        let row = {};
        try {
            row = JSON.parse(raw);
            parsed = typeof row.pid === "number" && typeof row.host === "string";
        }
        catch {
            parsed = false;
        }
        const deadHere = parsed && row.host === hostname() && !pidAlive(row.pid);
        return { raw, stale: !parsed || deadHere };
    }
    catch (e) {
        if (e.code === "ENOENT")
            return null;
        throw e;
    }
}
async function takeRolesLock(paths) {
    const path = paths.lockFile;
    const mine = JSON.stringify({ pid: process.pid, host: hostname(), token: randomBytes(8).toString("hex") });
    for (let i = 0; i < 40; i++) {
        try {
            writeWhole(path, mine, { replace: false, mode: 0o600 });
            return () => {
                if (readLock(path)?.raw === mine)
                    unlinkSync(path);
            };
        }
        catch (e) {
            if (e.code !== "EEXIST")
                throw e;
        }
        const held = readLock(path);
        if (held === null)
            continue;
        if (!held.stale) {
            await sleep(25);
            continue;
        }
        try {
            unlinkSync(path);
        }
        catch {
            // another winner
        }
    }
    throw new Error("another role command is running. Wait until it ends, then try again.");
}
function readRolesJson(path) {
    if (kindOf(path) === "none")
        return { ok: true, body: null };
    if (kindOf(path) === "link")
        return { ok: false };
    try {
        const data = JSON.parse(readFileSync(path, "utf8"));
        const parsed = parseRolesFileJson(data);
        if (parsed === null)
            return { ok: false };
        return {
            ok: true,
            body: {
                version: ROLES_FILE_VERSION,
                machineMaxPerDayUsd: formatUsdFromAtomic(parsed.machineMaxPerDayAtomic),
                roles: parsed.roles.map((r) => ({
                    name: r.name,
                    address: r.address,
                    keyFile: r.keyFile,
                    allowHosts: [...r.allowHosts],
                    maxPerDayUsd: formatUsdFromAtomic(r.maxPerDayAtomic),
                })),
            },
        };
    }
    catch {
        return { ok: false };
    }
}
function atomicWriteJson(path, body) {
    writeWhole(path, `${JSON.stringify(body, null, 2)}\n`, { replace: true, mode: 0o600 });
}
function sumRolesAtomic(roles) {
    let sum = 0n;
    for (const r of roles) {
        const cap = parseHumanUsdToAtomic(r.maxPerDayUsd);
        if (cap === null)
            return null;
        sum += cap;
    }
    return sum;
}
function validateMachineAgainstRoles(machineUsd, roles) {
    const machine = parseHumanUsdToAtomic(machineUsd);
    const sum = sumRolesAtomic(roles);
    if (machine === null || sum === null)
        return false;
    return sum <= machine;
}
function flagValues(argv, flag) {
    const out = [];
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === flag && i + 1 < argv.length) {
            out.push(argv[i + 1]);
            i++;
        }
    }
    return out;
}
function flagValue(argv, flag) {
    const all = flagValues(argv, flag);
    return all[0];
}
function readStopLines(path) {
    if (kindOf(path) === "none")
        return [];
    const text = readFileSync(path, "utf8");
    const parsed = parseRoleStopText(text);
    if (!parsed.ok)
        throw new Error("the stop file cannot be read cleanly. Fix ~/.vet402/role-stop, then try again.");
    const lines = [];
    if (parsed.stopAll)
        lines.push("*");
    for (const n of [...parsed.stoppedRoles].sort())
        lines.push(n);
    return lines;
}
function writeStopLines(path, lines) {
    if (kindOf(path) === "link") {
        throw new Error("~/.vet402/role-stop is a link.");
    }
    const body = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
    if (kindOf(path) === "none") {
        if (body === "")
            return;
        writeWhole(path, body, { replace: false, mode: 0o600 });
        return;
    }
    writeWhole(path, body, { replace: true, mode: 0o600 });
}
async function cmdAdd(home, argv, json, out, err) {
    const name = flagValue(argv, "--name");
    const address = flagValue(argv, "--address");
    const keyFile = flagValue(argv, "--key-file");
    const maxDay = flagValue(argv, "--max-day");
    const machineMaxDay = flagValue(argv, "--machine-max-day");
    const hosts = flagValues(argv, "--allow-host");
    if (!name || !address || !keyFile || !maxDay || hosts.length === 0) {
        err.write(`${ROLE_USAGE}\n`);
        return 3;
    }
    if (!ROLE_NAME_RE.test(name)) {
        err.write(`vet402: role name must match [a-z0-9-]{1,32}\n`);
        return 3;
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
        err.write(`vet402: address must be 0x followed by 40 hex digits\n`);
        return 3;
    }
    const addressLower = address.toLowerCase();
    if (!isAbsolute(keyFile)) {
        err.write(`vet402: --key-file must be an absolute path\n`);
        return 3;
    }
    const maxAtomic = parseHumanUsdToAtomic(maxDay);
    if (maxAtomic === null) {
        err.write(`vet402: --max-day must be a positive USD amount with up to 6 decimal places\n`);
        return 3;
    }
    const allowHosts = [];
    for (const h of hosts) {
        if (!isRoleAllowHostValid(h)) {
            err.write(`vet402: --allow-host ${JSON.stringify(h)} is not a valid hostname\n`);
            return 3;
        }
        const norm = normalizeRoleAllowHost(h);
        if (!allowHosts.includes(norm))
            allowHosts.push(norm);
    }
    const paths = rolesPaths(home);
    ensureVet402Root(paths.root);
    const uid = process.getuid?.() ?? 0;
    if (!(await assertKeyFileUsable(keyFile, uid))) {
        err.write(`vet402: key file is missing, not a private regular file, or not owned by you\n`);
        return 3;
    }
    const release = await takeRolesLock(paths);
    try {
        if (kindOf(paths.rolesFile) === "link") {
            err.write(`vet402: ~/.vet402/roles.json is a link.\n`);
            return 3;
        }
        const read = readRolesJson(paths.rolesFile);
        if (!read.ok) {
            err.write(`vet402: roles file is unreadable or invalid. Refusing to replace it.\n`);
            return 3;
        }
        const existing = read.body;
        let machineUsd;
        if (existing === null) {
            if (!machineMaxDay) {
                err.write(`vet402: first role needs --machine-max-day\n`);
                return 3;
            }
            const machineAtomic = parseHumanUsdToAtomic(machineMaxDay);
            if (machineAtomic === null) {
                err.write(`vet402: --machine-max-day must be a positive USD amount with up to 6 decimal places\n`);
                return 3;
            }
            machineUsd = formatUsdFromAtomic(machineAtomic);
        }
        else {
            machineUsd = existing.machineMaxPerDayUsd;
            if (machineMaxDay) {
                const machineAtomic = parseHumanUsdToAtomic(machineMaxDay);
                if (machineAtomic === null) {
                    err.write(`vet402: --machine-max-day must be a positive USD amount with up to 6 decimal places\n`);
                    return 3;
                }
                machineUsd = formatUsdFromAtomic(machineAtomic);
            }
        }
        const roles = existing ? [...existing.roles] : [];
        if (roles.some((r) => r.name === name)) {
            err.write(`vet402: role ${name} already exists\n`);
            return 3;
        }
        if (roles.some((r) => r.address === addressLower)) {
            err.write(`vet402: another role already uses this address\n`);
            return 3;
        }
        if (!(await assertKeyFileUsable(keyFile, uid))) {
            err.write(`vet402: key file is missing, not a private regular file, or not owned by you\n`);
            return 3;
        }
        const { stat } = await import("node:fs/promises");
        const mineStat = await stat(await realpath(keyFile));
        for (const r of roles) {
            let otherReal;
            try {
                otherReal = await realpath(r.keyFile);
            }
            catch {
                err.write(`vet402: an existing role key file cannot be identified. Refusing to edit.\n`);
                return 3;
            }
            const otherStat = await stat(otherReal);
            if (otherStat.dev === mineStat.dev && otherStat.ino === mineStat.ino) {
                err.write(`vet402: another role already uses this key file\n`);
                return 3;
            }
        }
        roles.push({
            name,
            address: addressLower,
            keyFile,
            allowHosts,
            maxPerDayUsd: formatUsdFromAtomic(maxAtomic),
        });
        if (!validateMachineAgainstRoles(machineUsd, roles)) {
            err.write(`vet402: role daily caps would exceed the machine daily cap\n`);
            return 3;
        }
        const body = { version: ROLES_FILE_VERSION, machineMaxPerDayUsd: machineUsd, roles };
        if (parseRolesFileJson(body) === null) {
            err.write(`vet402: roles file would be invalid\n`);
            return 3;
        }
        atomicWriteJson(paths.rolesFile, body);
        const payload = { ok: true, role: name };
        out.write(json ? `${JSON.stringify(payload, null, 2)}\n` : `role ${name} added\n`);
        return 0;
    }
    finally {
        release();
    }
}
async function cmdList(home, json, out, err) {
    const paths = rolesPaths(home);
    const loaded = await loadRoles(paths);
    if (!loaded.ok) {
        if (json)
            out.write(`${JSON.stringify({ error: loaded.code })}\n`);
        else
            err.write(`vet402: roles not loaded (${loaded.code})\n`);
        return 3;
    }
    const { state } = loaded;
    const rows = state.roles.map((r) => ({
        name: r.name,
        address: r.address,
        keyFile: r.keyFile,
        allowHosts: r.allowHosts,
        maxPerDayUsd: formatUsdFromAtomic(r.maxPerDayAtomic),
        stopped: state.stopAll || state.stoppedRoles.has(r.name) || !state.stopFileValid || !state.stopFileReadable,
    }));
    if (json) {
        out.write(`${JSON.stringify({
            machineMaxPerDayUsd: formatUsdFromAtomic(state.machineMaxPerDayAtomic),
            stopAll: state.stopAll,
            stopFileOk: state.stopFileReadable && state.stopFileValid,
            roles: rows,
        }, null, 2)}\n`);
        return 0;
    }
    out.write(`machine max per UTC day: ${formatUsdFromAtomic(state.machineMaxPerDayAtomic)} USD\n`);
    for (const r of rows) {
        const stop = r.stopped ? " (stopped)" : "";
        out.write(`${r.name}${stop}: ${r.maxPerDayUsd} USD/day, hosts ${r.allowHosts.join(", ")}, ${r.address}\n`);
    }
    return 0;
}
async function cmdSet(home, argv, json, out, err) {
    const machineMaxDay = flagValue(argv, "--machine-max-day");
    const name = flagValue(argv, "--name");
    const maxDay = flagValue(argv, "--max-day");
    const hosts = flagValues(argv, "--allow-host");
    if (!machineMaxDay && !name) {
        err.write(`${ROLE_USAGE}\n`);
        return 3;
    }
    const paths = rolesPaths(home);
    ensureVet402Root(paths.root);
    const release = await takeRolesLock(paths);
    try {
        if (kindOf(paths.rolesFile) === "link") {
            err.write(`vet402: ~/.vet402/roles.json is a link.\n`);
            return 3;
        }
        const read = readRolesJson(paths.rolesFile);
        if (!read.ok) {
            err.write(`vet402: roles file is unreadable or invalid. Refusing to replace it.\n`);
            return 3;
        }
        if (read.body === null) {
            err.write(`vet402: no roles file yet. Use role add first.\n`);
            return 3;
        }
        let body = read.body;
        if (machineMaxDay) {
            const machineAtomic = parseHumanUsdToAtomic(machineMaxDay);
            if (machineAtomic === null) {
                err.write(`vet402: --machine-max-day must be a positive USD amount with up to 6 decimal places\n`);
                return 3;
            }
            body = { ...body, machineMaxPerDayUsd: formatUsdFromAtomic(machineAtomic) };
        }
        if (name) {
            if (!ROLE_NAME_RE.test(name)) {
                err.write(`vet402: role name must match [a-z0-9-]{1,32}\n`);
                return 3;
            }
            const idx = body.roles.findIndex((r) => r.name === name);
            if (idx === -1) {
                err.write(`vet402: no role ${name}\n`);
                return 3;
            }
            const row = { ...body.roles[idx] };
            if (maxDay) {
                const cap = parseHumanUsdToAtomic(maxDay);
                if (cap === null) {
                    err.write(`vet402: --max-day must be a positive USD amount with up to 6 decimal places\n`);
                    return 3;
                }
                row.maxPerDayUsd = formatUsdFromAtomic(cap);
            }
            if (hosts.length > 0) {
                const allowHosts = [];
                for (const h of hosts) {
                    if (!isRoleAllowHostValid(h)) {
                        err.write(`vet402: --allow-host ${JSON.stringify(h)} is not a valid hostname\n`);
                        return 3;
                    }
                    const norm = normalizeRoleAllowHost(h);
                    if (!allowHosts.includes(norm))
                        allowHosts.push(norm);
                }
                row.allowHosts = allowHosts;
            }
            const roles = [...body.roles];
            roles[idx] = row;
            body = { ...body, roles };
        }
        if (!validateMachineAgainstRoles(body.machineMaxPerDayUsd, body.roles)) {
            err.write(`vet402: role daily caps would exceed the machine daily cap\n`);
            return 3;
        }
        if (parseRolesFileJson(body) === null) {
            err.write(`vet402: roles file would be invalid\n`);
            return 3;
        }
        atomicWriteJson(paths.rolesFile, body);
        out.write(json ? `${JSON.stringify({ ok: true })}\n` : "roles updated\n");
        return 0;
    }
    finally {
        release();
    }
}
async function cmdRemove(home, argv, json, out, err) {
    const name = flagValue(argv, "--name");
    if (!name || !ROLE_NAME_RE.test(name)) {
        err.write(`${ROLE_USAGE}\n`);
        return 3;
    }
    const paths = rolesPaths(home);
    ensureVet402Root(paths.root);
    const release = await takeRolesLock(paths);
    try {
        if (kindOf(paths.rolesFile) === "link") {
            err.write(`vet402: ~/.vet402/roles.json is a link.\n`);
            return 3;
        }
        const read = readRolesJson(paths.rolesFile);
        if (!read.ok) {
            err.write(`vet402: roles file is unreadable or invalid. Refusing to replace it.\n`);
            return 3;
        }
        if (read.body === null) {
            err.write(`vet402: no roles file\n`);
            return 3;
        }
        const existing = read.body;
        const roles = existing.roles.filter((r) => r.name !== name);
        if (roles.length === existing.roles.length) {
            err.write(`vet402: no role ${name}\n`);
            return 3;
        }
        if (kindOf(paths.stopFile) === "link") {
            err.write(`vet402: ~/.vet402/role-stop is a link.\n`);
            return 3;
        }
        let nextStop = null;
        if (kindOf(paths.stopFile) !== "none") {
            try {
                const stopLines = readStopLines(paths.stopFile);
                if (stopLines.includes(name))
                    nextStop = stopLines.filter((l) => l !== name);
            }
            catch (e) {
                err.write(`${e instanceof Error ? e.message : String(e)}\n`);
                return 3;
            }
        }
        const body = { ...existing, roles };
        atomicWriteJson(paths.rolesFile, body);
        if (nextStop !== null) {
            try {
                writeStopLines(paths.stopFile, nextStop);
            }
            catch (e) {
                err.write(`${e instanceof Error ? e.message : String(e)}\n`);
                err.write(`vet402: role ${name} was removed. Its stop line is still there, so other roles stay stopped until you run: role start ${name}\n`);
                return 3;
            }
        }
        out.write(json ? `${JSON.stringify({ ok: true, removed: name })}\n` : `role ${name} removed\n`);
        return 0;
    }
    finally {
        release();
    }
}
async function cmdStopStart(home, argv, stop, json, out, err) {
    const target = argv[0];
    if (!target || (target !== "*" && !ROLE_NAME_RE.test(target))) {
        err.write(`${ROLE_USAGE}\n`);
        return 3;
    }
    const paths = rolesPaths(home);
    ensureVet402Root(paths.root);
    if (kindOf(paths.stopFile) === "link") {
        err.write(`vet402: ~/.vet402/role-stop is a link.\n`);
        return 3;
    }
    if (stop && target !== "*") {
        const loaded = await loadRoles(paths);
        if (!loaded.ok || !loaded.state.rolesByName.has(target)) {
            err.write(`vet402: no role ${target}\n`);
            return 3;
        }
    }
    const release = await takeRolesLock(paths);
    try {
        let lines;
        try {
            lines = readStopLines(paths.stopFile);
        }
        catch (e) {
            err.write(`${e instanceof Error ? e.message : String(e)}\n`);
            return 3;
        }
        if (stop) {
            if (target === "*") {
                if (!lines.includes("*"))
                    lines.push("*");
            }
            else if (!lines.includes(target)) {
                lines.push(target);
            }
        }
        else if (target === "*") {
            lines = lines.filter((l) => l !== "*");
        }
        else {
            lines = lines.filter((l) => l !== target);
        }
        lines.sort((a, b) => (a === "*" ? -1 : b === "*" ? 1 : a.localeCompare(b)));
        writeStopLines(paths.stopFile, lines);
        out.write(json ? `${JSON.stringify({ ok: true })}\n` : stop ? `stopped ${target}\n` : `started ${target}\n`);
        return 0;
    }
    finally {
        release();
    }
}
export async function runRole(argv, out, err, opts = {}) {
    const env = opts.env ?? process.env;
    if (!rolesEnabled(env)) {
        err.write(`${CLOSED_NOTE}\n`);
        return 3;
    }
    const json = argv.includes("--json");
    const args = argv.filter((a) => a !== "--json");
    if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
        out.write(`${ROLE_USAGE}\n${STAGE_NOTE}\n`);
        return 0;
    }
    const home = opts.home ?? homedir();
    const sub = args[0];
    const rest = args.slice(1);
    try {
        if (sub === "add")
            return await cmdAdd(home, rest, json, out, err);
        if (sub === "list")
            return await cmdList(home, json, out, err);
        if (sub === "set")
            return await cmdSet(home, rest, json, out, err);
        if (sub === "remove")
            return await cmdRemove(home, rest, json, out, err);
        if (sub === "stop")
            return await cmdStopStart(home, rest, true, json, out, err);
        if (sub === "start")
            return await cmdStopStart(home, rest, false, json, out, err);
        err.write(`${ROLE_USAGE}\n`);
        return 3;
    }
    catch (e) {
        err.write(`vet402: ${printable(e instanceof Error ? e.message : String(e))}\n`);
        return 3;
    }
}
