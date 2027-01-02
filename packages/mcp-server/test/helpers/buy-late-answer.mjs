// For buy-host.mjs: writes the file "late-answer" when `buy` has taken in a `protect_pay` answer that came after its time
// limit. Nothing outside the process shows that moment, and a fixed wait is too short on a busy computer. It adds one line
// to the built file as it is loaded, and stops the test when that place is gone.
import { registerHooks } from "node:module";

const PLACE = "mine.final = true;";

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith("/dist/buy-tool-state.js")) return loaded;
    const source = String(loaded.source);
    if (source.split(PLACE).length !== 2) throw new Error(`${PLACE} is not in buy-tool-state.js one time`);
    return { ...loaded, source: `import { writeFileSync as lateMark } from "node:fs";\n${source.replace(PLACE, `${PLACE} lateMark(${JSON.stringify(process.env["LATE_ANSWER_FILE"])}, "");`)}` };
  },
});
