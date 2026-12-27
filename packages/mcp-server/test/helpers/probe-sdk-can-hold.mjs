import { sdkCanHold, resetSdkCanHoldForTests } from "../../dist/sdk-can-hold.js";

resetSdkCanHoldForTests();
process.stdout.write(String(await sdkCanHold()));