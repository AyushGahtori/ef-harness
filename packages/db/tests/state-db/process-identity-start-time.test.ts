// covers: AREA-DB — Windows process start time: WMI CreationDate through cscript first, PowerShell fallback, same epoch-ms value
import { describe, expect, it } from "vitest";
import {
  queryWindowsStartTimeWith,
  wmiCreationDateToEpochMs,
  type WindowsCommandRunner,
} from "../../src/state-db/process-identity.js";

// Captured on the same Windows machine from one live process: cscript WMI CreationDate and Get-Process StartTime
// (PowerShell) for the same pid. They must convert to the identical string, because persisted owner rows compare it.
const LIVE_WMI_CREATION_DATE = "20261209115622.408545+060";
const LIVE_POWERSHELL_START_MS = "1796813782408";

interface Call {
  file: string;
  args: readonly string[];
}

function recordingRunner(
  respond: (file: string) => string,
): { run: WindowsCommandRunner; calls: Call[] } {
  const calls: Call[] = [];
  const run: WindowsCommandRunner = (file, args) => {
    calls.push({ file, args });
    return respond(file);
  };
  return { run, calls };
}

describe("wmiCreationDateToEpochMs", () => {
  it("converts a live WMI CreationDate to the PowerShell epoch-ms value", () => {
    expect(wmiCreationDateToEpochMs(LIVE_WMI_CREATION_DATE)).toBe(LIVE_POWERSHELL_START_MS);
  });

  it("applies a negative UTC offset and keeps only whole milliseconds", () => {
    // 19:00:00.000 local at UTC-05:00 is 00:00:00 UTC on 1970-01-01.
    expect(wmiCreationDateToEpochMs("19691231190000.000000-300")).toBe("0");
    // 05:30:00.250 local at UTC+05:30 is 00:00:00.250 UTC on 1970-01-01.
    expect(wmiCreationDateToEpochMs("19700101053000.250999+330")).toBe("250");
  });

  it("returns null for values that are not a WMI CreationDate", () => {
    expect(wmiCreationDateToEpochMs("")).toBeNull();
    expect(wmiCreationDateToEpochMs("2026-12-09T11:56:22")).toBeNull();
    expect(wmiCreationDateToEpochMs("20261209115622.408+060")).toBeNull();
  });
});

describe("queryWindowsStartTimeWith", () => {
  it("answers from WMI without starting PowerShell", () => {
    const { run, calls } = recordingRunner((file) => {
      if (file === "cscript.exe") return `${LIVE_WMI_CREATION_DATE}\r\n`;
      throw new Error("PowerShell must not run when WMI answers");
    });
    expect(queryWindowsStartTimeWith(4242, run)).toBe(LIVE_POWERSHELL_START_MS);
    expect(calls.map((call) => call.file)).toEqual(["cscript.exe"]);
    expect(calls[0].args[0]).toBe("//NoLogo");
    expect(calls[0].args[calls[0].args.length - 1]).toBe("4242");
  });

  it("falls back to PowerShell when cscript cannot run", () => {
    const { run, calls } = recordingRunner((file) => {
      if (file === "cscript.exe") throw new Error("cscript failed");
      return `${LIVE_POWERSHELL_START_MS}\r\n`;
    });
    expect(queryWindowsStartTimeWith(4242, run)).toBe(LIVE_POWERSHELL_START_MS);
    expect(calls.map((call) => call.file)).toEqual(["cscript.exe", "powershell.exe"]);
  });

  it("falls back to PowerShell when WMI returns no row for the pid", () => {
    const { run, calls } = recordingRunner((file) => (file === "cscript.exe" ? "\r\n" : `${LIVE_POWERSHELL_START_MS}\r\n`));
    expect(queryWindowsStartTimeWith(4242, run)).toBe(LIVE_POWERSHELL_START_MS);
    expect(calls.map((call) => call.file)).toEqual(["cscript.exe", "powershell.exe"]);
  });

  it("returns null when neither source can answer", () => {
    const { run } = recordingRunner((file) => {
      if (file === "cscript.exe") return "";
      throw new Error("process not found");
    });
    expect(queryWindowsStartTimeWith(4242, run)).toBeNull();
  });

  it("rejects PowerShell output that is not an integer", () => {
    const { run } = recordingRunner((file) => {
      if (file === "cscript.exe") throw new Error("cscript failed");
      return "not a time\r\n";
    });
    expect(queryWindowsStartTimeWith(4242, run)).toBeNull();
  });

  it("gives the same value through WMI and through PowerShell for the same process", () => {
    const viaWmi = queryWindowsStartTimeWith(
      4242,
      recordingRunner((file) => (file === "cscript.exe" ? LIVE_WMI_CREATION_DATE : "")).run,
    );
    const viaPowerShell = queryWindowsStartTimeWith(
      4242,
      recordingRunner((file) => {
        if (file === "cscript.exe") throw new Error("cscript failed");
        return LIVE_POWERSHELL_START_MS;
      }).run,
    );
    expect(viaWmi).not.toBeNull();
    expect(viaWmi).toBe(viaPowerShell);
  });
});
