// "@vet402/sdk/roles": stage B read API. Not re-exported from the package root. Not a payment path.
export {
  ROLES_FILE_VERSION,
  ROLE_NAME_RE,
  rolesPaths,
  isRoleAllowHostValid,
  normalizeRoleAllowHost,
  parseHumanUsdToAtomic,
  formatUsdFromAtomic,
  parseRolesFileJson,
  parseRoleStopText,
  loadRoles,
  rolePolicyProblem,
  utcDayId,
  assertKeyFileUsable,
} from "./roles-config.js";
export type {
  RolesPaths,
  RolesFileFailure,
  LoadedRole,
  LoadedRolesState,
  LoadRolesResult,
  ParseStopFileResult,
} from "./roles-config.js";