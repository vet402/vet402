// Back-compat CLI name. Forwards to package-period.ts.
import { pathToFileURL } from "node:url";
import { runResearchPackageCli } from "./package-period";

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  runResearchPackageCli().catch((error) => {
    console.error("package-period: fatal", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}