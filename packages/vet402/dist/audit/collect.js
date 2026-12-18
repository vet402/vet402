import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py"]);
const SKIP_DIR = new Set(["node_modules", "dist", ".git", ".next", "coverage", ".turbo", "build"]);
export function collectSourceFiles(root) {
    const out = [];
    const stack = [root];
    while (stack.length > 0) {
        const dir = stack.pop();
        let entries;
        try {
            entries = readdirSync(dir);
        }
        catch {
            continue;
        }
        for (const name of entries) {
            const full = join(dir, name);
            let st;
            try {
                st = statSync(full);
            }
            catch {
                continue;
            }
            if (st.isDirectory()) {
                if (!SKIP_DIR.has(name))
                    stack.push(full);
                continue;
            }
            const dot = name.lastIndexOf(".");
            if (dot === -1)
                continue;
            const ext = name.slice(dot);
            if (SOURCE_EXT.has(ext))
                out.push(full);
        }
    }
    return out.sort();
}
