/** Loopback, private-range and local names. Shared by vet402 skips and https seller checks. */
export function isLocalHost(hostname) {
    const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal"))
        return true;
    if (h.includes(":"))
        return h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd");
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
    if (!m)
        return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
