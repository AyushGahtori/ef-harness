// EF: the isolated background service's port. The old fixed port (3084) collided when two isolated profiles ran at
// once. Each profile now gets its own stable port in the ephemeral range, so two profiles never collide, while two
// contenders for the same profile still share one port: the second fails to bind and backs off. A busy port fails
// startup with the server's own EADDRINUSE error.
const PORT_BASE = 49_152
const PORT_SPAN = 16_000

export function isolatedServicePort(profileDir: string): number {
  let hash = 0
  for (const char of profileDir) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PORT_BASE + (hash % PORT_SPAN)
}

/** The serve arguments for an isolated service in profileDir. */
export function isolatedServiceArgs(profileDir: string): string[] {
  return ["--hostname", "0.0.0.0", "--port", String(isolatedServicePort(profileDir))]
}
