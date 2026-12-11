import { profileMismatchMessage, servedOtherProfile } from "../../../../../packages/ipc/src/transport/pipe-name.mjs";

/**
 * The pipe answers for another profile. This plugin does not use that daemon: its token and data belong to another profile,
 * and the message tells the user the one fix (`ef stop`, then `ef`).
 */
export class ProfileMismatchError extends Error {
  readonly servedProfile: string;

  constructor(servedProfile: string) {
    super(profileMismatchMessage(servedProfile));
    this.name = "ProfileMismatchError";
    this.servedProfile = servedProfile;
  }
}

/** The profile a hello reply names when it differs from `expected`; null when it matches or the daemon reports none. */
export function otherServedProfile(served: unknown, expected: string): string | null {
  return servedOtherProfile(served, expected);
}
