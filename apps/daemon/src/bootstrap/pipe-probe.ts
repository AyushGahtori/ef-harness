import net from "node:net";

/** How long the daemon's own local pipe takes to accept a connection, or null when it does not. */
export function pipeRoundTrip(pipePath: string): Promise<number | null> {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.connect(pipePath);
    const done = (value: number | null) => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => done(Math.round(performance.now() - started)));
    socket.once("error", () => done(null));
  });
}
