import { Model } from "@opencode/core/model"
import { ServiceUnavailableError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const ModelHandler = HttpApiBuilder.group(Api, "server.model", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "model.list",
        Effect.fnUntraced(function* (ctx) {
          const models = yield* Model.Service
          return yield* response(models.available(ctx.query.types))
        }),
      )
      .handle(
        "model.default",
        Effect.fnUntraced(function* () {
          const models = yield* Model.Service
          // A configured default that is unknown or disabled is refused (F19). It carries the model.configured service code, which the ACP client maps to its message.
          return yield* response(
            models.default().pipe(
              Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "model.configured" })),
            ),
          )
        }),
      )
  }),
)
