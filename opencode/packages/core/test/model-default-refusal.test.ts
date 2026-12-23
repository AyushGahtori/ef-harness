import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Location } from "@opencode/core/location"
import { ConfiguredModelUnavailableError, Model } from "@opencode/core/model"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Money } from "@opencode/schema/money"
import { withEnv } from "./fixture/env"
import { location } from "./fixture/location"
import { it } from "./lib/effect"

// F19: a configured default model that is unknown or disabled is refused, never replaced by another model.
// The fallback (last session's model, then the first available text model) applies only when none is configured.

const ref = location({ directory: AbsolutePath.make("test") })
const layer = AppNodeBuilder.build(
  LayerNode.group([Provider.node, Model.node, ModelResolver.node, SessionRunnerModel.node]),
  [Location.node.replace(Layer.succeed(Location.Service, Location.Service.of(ref)))],
)
const providerID = Provider.ID.opencode
const free = Model.ID.make("big-pickle")
const paid = Model.ID.make("paid")

const seed = Effect.gen(function* () {
  const providers = yield* Provider.Service
  yield* providers.transform((editor) => {
    editor.update(providerID, () => {})
    editor.models.update(providerID, free, (model) => {
      model.time.released = 3000
      model.family = Model.Family.make("gpt-luna")
      model.capabilities = { ...model.capabilities, input: ["text"], output: ["text"] }
    })
    editor.models.update(providerID, paid, (model) => {
      model.time.released = 2000
      model.cost = [
        {
          input: Money.USDPerMillionTokens.make(1),
          output: Money.USDPerMillionTokens.zero,
          cache: { read: Money.USDPerMillionTokens.zero, write: Money.USDPerMillionTokens.zero },
        },
      ]
    })
  })
})

it.effect("refuses a configured default model that the catalog does not have", () =>
  Effect.gen(function* () {
    yield* seed
    const models = yield* Model.Service
    yield* models.transform((editor) => editor.default.set(providerID, Model.ID.make("not-a-model")))
    const refused = yield* models.default().pipe(Effect.flip)
    expect(refused).toBeInstanceOf(ConfiguredModelUnavailableError)
    expect(refused._tag).toBe("Model.ConfiguredModelUnavailableError")
    expect(refused.message).toContain(`${providerID}/not-a-model`)
  }).pipe(Effect.provide(layer)),
)

it.effect("refuses a configured default model that is disabled, instead of falling back to a paid model", () =>
  withEnv({ OPENCODE_DISABLE_FREE_MODELS: "1" }, () =>
    Effect.gen(function* () {
      yield* seed
      const models = yield* Model.Service
      yield* models.transform((editor) => editor.default.set(providerID, free))
      const refused = yield* models.default().pipe(Effect.flip)
      expect(refused._tag).toBe("Model.ConfiguredModelUnavailableError")
    }).pipe(Effect.provide(layer)),
  ),
)

it.effect("returns the configured default model when it is enabled", () =>
  Effect.gen(function* () {
    yield* seed
    const models = yield* Model.Service
    yield* models.transform((editor) => editor.default.set(providerID, free))
    expect((yield* models.default())?.id).toBe(free)
  }).pipe(Effect.provide(layer)),
)

it.effect("keeps the fallback when no model is configured", () =>
  Effect.gen(function* () {
    yield* seed
    const models = yield* Model.Service
    const fallback = yield* models.default()
    expect(fallback).toBeDefined()
  }).pipe(Effect.provide(layer)),
)
