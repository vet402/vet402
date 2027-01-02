// Reserves `count` times on one file and prints how many were accepted.
import { createFileUnboughtLedger } from "../dist/index.js";
const [file, count, amount, maxTotal] = process.argv.slice(2);
const ledger = createFileUnboughtLedger(file);
const got = await Promise.all(Array.from({ length: Number(count) }, () => ledger.reserve(BigInt(amount), BigInt(maxTotal))));
console.log(got.filter((v) => v === true).length);
