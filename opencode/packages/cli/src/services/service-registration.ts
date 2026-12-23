export * as ServiceRegistration from "./service-registration"

import { Service, type Info } from "@opencode/client/effect/service"
import path from "node:path"
import { Effect, FileSystem, Schedule, Schema } from "effect"
import { HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import { OPENCODE_VERSION } from "../version"

const infoJson = Schema.fromJsonString(Service.Info)
const encodeInfo = Schema.encodeEffect(infoJson)
const decodeInfo = Schema.decodeUnknownEffect(infoJson)

/**
 * F24: moves the encoded registration into place. Windows rename returns EPERM while a reader holds the file (the
 * desktop probe polls it), so the rename gets 50 tries 20 ms apart. When it still fails, the file is written in place:
 * a reader treats a partial file as not registered (F23). The temp file never outlives the attempt.
 */
export const place = Effect.fnUntraced(function* (temp: string, file: string, encoded: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFileString(temp, encoded, { mode: 0o600 }).pipe(
    Effect.andThen(
      fs.rename(temp, file).pipe(
        Effect.retry({ times: 50, schedule: Schedule.spaced("20 millis") }),
        Effect.catch(() => fs.writeFileString(file, encoded, { mode: 0o600 })),
      ),
    ),
    Effect.ensuring(fs.remove(temp).pipe(Effect.ignore)),
  )
})

export const register = Effect.fnUntraced(function* (options: {
  readonly address: NetAddress.SocketAddress
  readonly password: string
  readonly id: string
  readonly file: string
  readonly shutdown: Effect.Effect<void>
}) {
  const fs = yield* FileSystem.FileSystem
  const temp = options.file + "." + options.id + ".tmp"
  yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
  const info = {
    id: options.id,
    version: OPENCODE_VERSION,
    // A wildcard bind is listened on, not a client address: the registration names loopback on the same port.
    url: HttpServer.formatAddress(options.address).replace("://0.0.0.0", "://127.0.0.1").replace("://[::]", "://[::1]"),
    pid: process.pid,
    password: options.password,
  }
  const encoded = yield* encodeInfo(info)
  const current = fs.readFileString(options.file).pipe(Effect.flatMap(decodeInfo))
  const owns = (found: Info) =>
    found.id === info.id &&
    found.version === info.version &&
    found.url === info.url &&
    found.pid === info.pid &&
    found.password === info.password
  // F24: a bounded rename that survives Windows EPERM, then an in-place write (see place).
  yield* place(temp, options.file, encoded)
  yield* current.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("managed service registration check failed; shutting down", {
        cause,
        serviceID: options.id,
        servicePID: process.pid,
        registration: options.file,
      }).pipe(Effect.andThen(Effect.failCause(cause))),
    ),
    Effect.tap((found) =>
      owns(found)
        ? Effect.void
        : Effect.logWarning("managed service registration replaced; shutting down", {
            serviceID: options.id,
            servicePID: process.pid,
            registration: options.file,
            observedServiceID: found.id,
            observedServicePID: found.pid,
            observedVersion: found.version,
            observedURL: found.url,
          }),
    ),
    Effect.filterOrFail(owns),
    Effect.repeat(Schedule.spaced("5 seconds")),
    Effect.ignore,
    Effect.andThen(options.shutdown),
    Effect.forkScoped,
  )
  return current.pipe(
    Effect.flatMap((found) => (owns(found) ? fs.remove(options.file) : Effect.void)),
    Effect.ignore,
  )
})
