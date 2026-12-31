## 2027-01-01 S16 stage B: role wallets, stops, and machine daily cap (CLI config only)

- `~/.vet402/roles.json` and `role-stop` follow spend-rules style (version field, 0600, atomic replace, unknown JSON fields rejected).
- `vet402 role` subcommands sit behind `VET402_ROLES=1` and are omitted from the default CLI usage banner.
- `@vet402/sdk/roles` が外に出すのは loadRoles、rolePolicyProblem、parseHumanUsdToAtomic、formatUsdFromAtomic、parseRolesFileJson、parseRoleStopText、isRoleAllowHostValid、normalizeRoleAllowHost、utcDayId、rolesPaths、ROLES_FILE_VERSION、ROLE_NAME_RE、assertKeyFileUsable（鍵の中身は読まず真偽だけ）、とそれらの型。package の根の index には出さない。支払いにはつながっていない。