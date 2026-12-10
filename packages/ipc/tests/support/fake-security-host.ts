// Fast tests must not start the PowerShell security host (windows-security.ts). This fake answers the same calls with a
// fixed current-user SID and an owner-only descriptor. The real ACL checks live in *.system.test.ts files.
import { setWindowsSecurityHostForTests } from "../../src/transport/windows-security.js";

export const FAKE_USER_SID = "S-1-5-21-1000-2000-3000-1001";

export function useFakeWindowsSecurity(sid: string = FAKE_USER_SID): void {
  const descriptor = `O:${sid}G:SYD:(A;;GA;;;${sid})(A;;GA;;;SY)`;
  setWindowsSecurityHostForTests({
    sid,
    fixPipe: async () => 0,
    readPipeSddl: async () => [descriptor],
    lockFile: async () => undefined,
    readFileSddl: async () => descriptor,
  });
}

export function resetWindowsSecurity(): void {
  setWindowsSecurityHostForTests(undefined);
}
