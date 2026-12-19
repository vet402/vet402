// ============================================================
// OG_IMAGE_SIZE、OG_CONTENT_TYPE、ogImageFonts を export する。
// 入口: OG_IMAGE_SIZE、OG_CONTENT_TYPE、ogImageFonts。
// ============================================================
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(process.cwd(), "src/fonts");

const inter400 = await readFile(join(ROOT, "inter-400.ttf"));
const inter600 = await readFile(join(ROOT, "inter-600.ttf"));
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;
export const OG_CONTENT_TYPE = "image/png";

export const ogImageFonts = [
  { name: "Inter", data: inter400, weight: 400 as const, style: "normal" as const },
  { name: "Inter", data: inter600, weight: 600 as const, style: "normal" as const },
];