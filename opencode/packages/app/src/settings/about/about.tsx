import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import { brand } from "@opencode/brand"
import { Updater } from "@opencode/plugin/gui/updater"
import { writeClipboard } from "@opencode/session-ui/copy"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Splash } from "@opencode/ui/logo"
import { Tooltip } from "@opencode/ui/tooltip"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { ExternalLink } from "@/runtime/platform/external-link"
import { createIpcClients } from "@/runtime/plugin/ipc"
import { showToast } from "@/shell/notifications/toast"
import {
  INITIAL_ABOUT_COPY_STATE,
  selectAboutCopyView,
  transitionAboutCopy,
  type AboutCopyEffect,
  type AboutCopyEvent,
} from "./machine"

export function SettingsAbout(props: { active: boolean }) {
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()
  const [copyState, setCopyState] = createSignal(INITIAL_ABOUT_COPY_STATE)
  const copy = createMemo(() => selectAboutCopyView(copyState()))
  const version = () => platform.version ?? language.t("settings.about.devVersion")
  const versionLabel = () => language.t("settings.about.version", { version: version() })
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  // The updater's main-process Ipc, the same way the error page reaches it. Missing on the web.
  const ipcs = createIpcClients(platform.plugins)
  const updater = () => ipcs.typed(Updater)
  onCleanup(ipcs.dispose)

  const dispatchCopy = (event: AboutCopyEvent) =>
    untrack(() => {
      const previous = copyState()
      const next = transitionAboutCopy(previous, event)

      if (next.state !== previous) setCopyState(next.state)
      next.effects.forEach(runCopyEffect)
    })

  function runCopyEffect(effect: AboutCopyEffect) {
    if (effect.type === "timer.clear") return clearTimeout(copyTimer)

    if (effect.type === "timer.schedule") {
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => dispatchCopy({ type: effect.event, attempt: effect.attempt }), effect.delayMs)

      return
    }

    if (effect.type === "toast.failed")
      return showToast({ variant: "error", title: language.t("settings.about.copyVersionFailed") })

    const attempt = effect.attempt
    // Plain-HTTP LAN origins have no `navigator.clipboard`; `writeClipboard` falls back to a selected textarea there.
    void Promise.try(() =>
      platform.writeClipboardText ? platform.writeClipboardText(effect.text).then(() => true) : writeClipboard(effect.text),
    ).then(
      (written) => dispatchCopy({ type: written ? "copy.succeeded" : "copy.failed", attempt }),
      () => dispatchCopy({ type: "copy.failed", attempt }),
    )
  }

  createEffect(() => {
    if (!props.active) dispatchCopy({ type: "hidden" })
  })
  onCleanup(() => dispatchCopy({ type: "disposed" }))

  const showNotices = async () => {
    // The license texts load only when someone reads them.
    const loaded = await import("./notices/dialog").catch(() => undefined)

    if (!loaded) {
      showToast({ variant: "error", title: language.t("settings.about.notices.loadFailed") })

      return
    }

    void dialog.show(() => <loaded.default />)
  }

  return (
    <div class="settings-about-content">
      <div class="settings-about-intro items-center">
        <Splash class="w-[92px] h-[122px]" />
        <h2 class="text-[18px] font-[530] text-v2-text-text-base">
          <bdi dir="ltr">{brand.name}</bdi>
        </h2>
        <p>{language.t("settings.about.description")}</p>
      </div>

      <div class="settings-about-version-line">
        <Tooltip
          value={language.t(copy().copied ? "common.copied" : "ui.message.copy")}
          placement="top"
          forceOpen={copy().forceOpen}
        >
          <button
            type="button"
            class="settings-about-version"
            disabled={copy().disabled}
            aria-label={language.t(copy().copied ? "common.copied" : "ui.message.copy")}
            onClick={() => dispatchCopy({ type: "copy.requested", text: versionLabel() })}
          >
            <span>
              {language.rich("settings.about.version", {
                version: <bdi dir="ltr">{version()}</bdi>,
              })}
            </span>
          </button>
        </Tooltip>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-2">
        <Button variant="neutral" onClick={() => platform.openExternal(brand.links.releases)}>
          {language.t("settings.about.whatsNew")}
        </Button>
        <Show when={updater()}>
          <Button variant="neutral" onClick={() => void updater()?.check()}>
            {language.t("settings.about.checkUpdates")}
          </Button>
        </Show>
      </div>

      <div class="settings-about-details">
        <p>{language.t("settings.about.madeBy", { name: brand.maker })}</p>
        <p>{language.t("settings.about.trademark")}</p>
        <p>
          <button type="button" class="settings-about-link" onClick={() => void showNotices()}>
            {language.t("settings.about.notices.title")}
          </button>
        </p>
      </div>

      <p class="settings-about-faint">
        <ExternalLink href={brand.links.home}>
          <bdi dir="ltr">{language.t("settings.about.website")}</bdi>
        </ExternalLink>
      </p>
    </div>
  )
}
