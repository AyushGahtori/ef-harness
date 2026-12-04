// Temporary dev-resume testing module. Delete this folder and its call sites before the final release.
export function isDevResumeEnabled(): boolean {
  return process.env.EF_DISABLE_DEV_RESUME !== "1";
}
