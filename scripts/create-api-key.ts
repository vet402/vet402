import { createApiKey, isOwnerRelation, OWNER_RELATIONS, type OwnerRelation } from "../src/lib/db/api-keys";

// 2026-12-14: アカウントの無い社内の鍵を作る道具。owner_relation を必須にする。試験鍵に印が無く、週の判定で
// 外部の鍵に数えられた（docs/operations/api-key-owner-relation.md）。印が無ければ鍵を作らずに止まる。
const USAGE =
  "Usage: npm run api-key:create -- --owner-relation <" +
  OWNER_RELATIONS.join("|") +
  "> [--plan free|pro|scale] [--name <name>]";

async function main() {
  const args = process.argv.slice(2);
  let plan = "free";
  let name = "CLI generated";
  let ownerRelation: OwnerRelation | null = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--plan" && args[i + 1]) {
      plan = args[++i];
    } else if (args[i] === "--name" && args[i + 1]) {
      name = args[++i];
    } else if (args[i] === "--owner-relation") {
      // 2 回渡されたら止める（黙って最後の値を使うと、打ち間違いの印が付く）。
      if (ownerRelation !== null) {
        console.error("--owner-relation was given more than once. No key was created.");
        console.error(USAGE);
        process.exit(1);
      }
      const value = args[i + 1];
      if (!isOwnerRelation(value)) {
        console.error(`Invalid or missing --owner-relation value. Use: ${OWNER_RELATIONS.join(", ")}`);
        console.error(USAGE);
        process.exit(1);
      }
      ownerRelation = value;
      i++;
    }
  }

  if (!ownerRelation) {
    console.error("--owner-relation is required. No key was created.");
    console.error(USAGE);
    process.exit(1);
  }

  if (!["free", "pro", "scale"].includes(plan)) {
    console.error("Invalid plan. Use: free, pro, or scale");
    process.exit(1);
  }

  const created = await createApiKey({ plan, name, ownerRelation });

  console.log("API key created");
  console.log(`id:   ${created.id}`);
  console.log(`plan: ${created.plan}`);
  console.log(`name: ${name}`);
  console.log(`owner_relation: ${ownerRelation}`);
  console.log("");
  console.log("Store this key securely — it will not be shown again:");
  console.log(created.key);
}

// 終わったら閉じる（postgres-js の接続が残ると、手元の試験 DB でプロセスが終わらない）。
main().then(() => process.exit(0)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
