// TODO(pre-release): Remove temporary dev-resume testing module before final release.
export function isDevResumeEnabled(): boolean {
  return process.env.EF_DISABLE_DEV_RESUME !== "1";
}
