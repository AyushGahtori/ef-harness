import { BACKGROUND_NOTICE_SHOWN_KEY, KEEP_SERVICE_RUNNING_KEY } from "../storage/keys"
import { getStore } from "../storage/store"

/**
 * Whether the background service outlives the app when it quits. EF: off unless the user turned it on, so the window, the
 * service and harnessd close together (the exit guard in lifecycle/ef-exit.ts asks first when a build is running).
 */
export function getKeepServiceRunning() {
  return getStore().get(KEEP_SERVICE_RUNNING_KEY) === true
}

export function setKeepServiceRunning(enabled: boolean) {
  getStore().set(KEEP_SERVICE_RUNNING_KEY, enabled)
}

export function getBackgroundNoticeShown() {
  return getStore().get(BACKGROUND_NOTICE_SHOWN_KEY) === true
}

export function setBackgroundNoticeShown() {
  getStore().set(BACKGROUND_NOTICE_SHOWN_KEY, true)
}
