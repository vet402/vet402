/**
 * Preload entry: `node --import @vet402/sdk/register app.mjs`. The package is ESM-only, so `node -r` does not load it.
 * Does nothing unless `VET402_GUARD=true`.
 */
import { installVet402Guard } from "./vet402-guard.js";
installVet402Guard();
