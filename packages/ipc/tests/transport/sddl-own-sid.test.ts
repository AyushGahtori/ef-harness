// covers: AREA-IPC — the built-in Administrator is recognised in a security descriptor
import { describe, expect, it } from "vitest";
import { securityTrustees } from "../../src/transport/index.js";
import { withOwnSid } from "../../src/transport/windows-security.js";

describe("a security descriptor that names the built-in Administrator", () => {
  it("reads LA as the current user when the current user is that account", () => {
    const own = "S-1-5-21-1-2-3-500";
    expect(securityTrustees(withOwnSid("D:P(A;;FA;;;SY)(A;;FA;;;LA)", own))).toEqual(["SY", own]);
  });

  it("leaves it as another account for anyone else", () => {
    expect(securityTrustees(withOwnSid("D:P(A;;FA;;;LA)", "S-1-5-21-1-2-3-1001"))).toEqual(["LA"]);
  });
});
