import crypto from "node:crypto";

/** A per-attempt synthetic capability SID. Random so one attempt's ACEs never authorise another. */
export function createSyntheticCapabilitySid(): string {
  const authorities = [crypto.randomInt(1, 0xffff_fffe), crypto.randomInt(1, 0xffff_fffe), crypto.randomInt(1, 0xffff_fffe)];
  const rid = crypto.randomInt(1000, 100_000);
  return `S-1-5-21-${authorities[0]}-${authorities[1]}-${authorities[2]}-${rid}`;
}
