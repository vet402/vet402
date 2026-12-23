import { readFileSync, statSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { compareWithAdvisories } from "./advisories.js";
import { collectSourceFiles } from "./collect.js";
import { compareFindings, findingsInFile } from "./findings.js";
import { lockfileKind, parseLockfile } from "./lockfiles.js";
import { MAX_LINE_CHARS } from "./scan-file.js";
export const MAX_LOCKFILE_BYTES = 8 * 1024 * 1024;
export function auditExitCode(findings, sdk) {
    return findings.some((f) => f.severity === "high") || sdk?.packages.some((p) => p.status === "advisory_found") ? 1 : 0;
}
export function renderAuditTable(result) {
    const lines = [];
    lines.push(`vet402 audit  ${result.path}`);
    lines.push(`files scanned: ${result.filesScanned}`);
    if (result.skipped.length > 0) {
        lines.push(`skipped paths: ${result.skipped.length}`);
        lines.push("");
        lines.push("path | reason");
        for (const s of result.skipped) {
            lines.push(`${s.rel} | ${s.reason}`);
        }
    }
    if (result.filesWithLongLines.length > 0) {
        lines.push(`files with lines over ${MAX_LINE_CHARS} characters, read up to there: ${result.filesWithLongLines.length}`);
    }
    if (result.findings.length === 0) {
        lines.push("no static findings");
    }
    else {
        lines.push("");
        lines.push("id | severity | file:line | fix");
        for (const f of result.findings) {
            const tail = f.purchaseEvidence ? `${f.fix} (${f.purchaseEvidence})` : f.fix;
            lines.push(`${f.id} | ${f.severity} | ${f.file}:${f.line} | ${tail}`);
        }
    }
    if (result.sdk)
        lines.push("", ...sdkLines(result.sdk));
    if (result.live && result.liveUrl) {
        lines.push("");
        lines.push(`live lint  ${result.liveUrl}`);
        lines.push(`verdict: ${result.live.verdict}`);
        if (result.live.reasonCodes.length > 0)
            lines.push(`reasons: ${result.live.reasonCodes.join(", ")}`);
        if (result.live.failReason)
            lines.push(`detail: ${result.live.failReason}`);
    }
    return lines.join("\n");
}
function sdkLines(sdk) {
    const lines = [`x402 packages in ${sdk.lockfiles.length} lockfile(s), compared with OSV advisories`];
    for (const p of sdk.packages) {
        const detail = p.advisories.map((a) => `${a.id} ${a.url} ${a.fixedIn.length > 0 ? `fixed in ${a.fixedIn.join(", ")}` : "no fixed version named"}`);
        lines.push([`${p.name}@${p.version}`, p.status, ...detail].join(" | "));
    }
    if (sdk.packages.length === 0)
        lines.push("no published x402 package version found, nothing compared");
    for (const name of sdk.notPublished)
        lines.push(`${name} | no release number to compare (workspace, git or file source)`);
    for (const file of sdk.lockfilesCut)
        lines.push(`${file} | too many x402 versions, some not compared`);
    for (const file of sdk.lockfilesNotRead)
        lines.push(`${file} | lockfile not read`);
    return lines;
}
async function readSdk(root, lockfiles) {
    const read = [];
    const notRead = [];
    const cut = [];
    const packages = new Map();
    const notPublished = new Set();
    for (const abs of lockfiles) {
        const rel = relative(root, abs);
        try {
            if (lockfileKind(basename(abs)) !== "readable" || statSync(abs).size > MAX_LOCKFILE_BYTES)
                throw new Error("not read");
            const got = parseLockfile(basename(abs), readFileSync(abs, "utf8"));
            for (const p of got.packages)
                packages.set(`${p.ecosystem}:${p.name}@${p.version}`, p);
            for (const p of got.notPublished)
                notPublished.add(p.name);
            read.push(rel);
            if (got.leftOut > 0)
                cut.push(rel);
        }
        catch {
            notRead.push(rel);
        }
    }
    return {
        lockfiles: read,
        lockfilesNotRead: notRead,
        packages: await compareWithAdvisories([...packages.values()]),
        notPublished: [...notPublished],
        lockfilesCut: cut,
    };
}
export async function audit(opts) {
    const root = resolve(opts.path);
    const { files, skipped, lockfiles } = collectSourceFiles(root);
    const findings = [];
    const filesWithLongLines = [];
    for (const abs of files) {
        let text;
        try {
            text = readFileSync(abs, "utf8");
        }
        catch {
            continue;
        }
        const rel = relative(root, abs) || abs;
        const read = findingsInFile(rel, text);
        for (const f of read.findings)
            findings.push(f);
        if (read.longLines)
            filesWithLongLines.push(rel);
    }
    findings.sort(compareFindings);
    let live = null;
    const liveUrl = opts.liveUrl ?? null;
    if (liveUrl && opts.lint) {
        live = await opts.lint({ url: liveUrl });
    }
    return {
        path: root,
        filesScanned: files.length,
        skipped,
        findings,
        filesWithLongLines,
        live,
        liveUrl,
        ...(opts.advisories ? { sdk: await readSdk(root, lockfiles) } : {}),
    };
}
