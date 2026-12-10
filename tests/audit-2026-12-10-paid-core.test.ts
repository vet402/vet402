// npm test は tests/*.test.ts だけを回す。tests/audit/ の監査の再現をここから読み込んで回す（判定の glob は変えない）。
import "./audit/2026-12-10-paid-core.test";
