export class FrameTooLargeError extends Error {
  readonly declared: number;
  readonly limit: number;

  constructor(declared: number, limit: number) {
    super(`frame payload ${declared} exceeds ${limit}`);
    this.name = "FrameTooLargeError";
    this.declared = declared;
    this.limit = limit;
  }
}

export class FrameChannelError extends Error {
  readonly channel: number;

  constructor(channel: number) {
    super(`unknown frame channel ${channel}`);
    this.name = "FrameChannelError";
    this.channel = channel;
  }
}

export class PipeInUseError extends Error {
  constructor(pipePath: string) {
    super(`named pipe is already in use: ${pipePath}`);
    this.name = "PipeInUseError";
  }
}

/**
 * A second harnessd for a profile that already has a live one. It exits before any database is opened, and the message
 * names the holder so the person can see which process to stop.
 */
export class DaemonAlreadyRunningError extends Error {
  readonly holderPid: number | null;
  constructor(holderPid: number | null, profileDir: string, pipePath: string) {
    super(
      `harnessd already running, pid ${holderPid === null ? "unknown" : String(holderPid)} (profile ${profileDir}, pipe ${pipePath}). This process exits before opening any database.`,
    );
    this.name = "DaemonAlreadyRunningError";
    this.holderPid = holderPid;
  }
}
