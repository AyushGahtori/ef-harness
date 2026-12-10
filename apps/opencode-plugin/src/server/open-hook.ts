/**
 * The window's opening work (welcome-back, starter, X-Ray) runs once per plugin instance, when a window shows one of this
 * folder's sessions and the daemon is connected. A session event that arrives while the daemon is still starting does
 * nothing and leaves the hook armed, so the next session event runs it (MUST 6). A hook whose work has run is not run again,
 * even if the work failed: the failure is reported by the work itself.
 */
export class OpenHook {
  private ran = false;

  constructor(
    private readonly connected: () => boolean,
    private readonly work: (sessionID: string) => Promise<void>,
  ) {}

  /** Runs the work now if it has not run and the daemon is connected. Returns whether it ran. */
  async run(sessionID: string): Promise<boolean> {
    if (this.ran || !this.connected()) return false;
    this.ran = true;
    await this.work(sessionID);
    return true;
  }
}
