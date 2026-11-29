// Node tests that render components importing *.module.css (e.g. CodeBlock) load this first.
// Each class name maps to itself, the same shape the home tests build from home.module.css.
import Module from "node:module";

type Loader = (m: { exports: unknown }, filename: string) => void;
const exts = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
{
  exts[".css"] = (m) => {
    const classes: Record<string, unknown> = new Proxy(
      {},
      {
        get: (_t, key) => {
          if (key === "__esModule") return false;
          if (key === "default") return classes;
          return typeof key === "string" ? key : undefined;
        },
      },
    );
    m.exports = classes;
  };
}
