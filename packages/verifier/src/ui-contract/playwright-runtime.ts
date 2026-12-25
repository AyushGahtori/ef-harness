import { HumanStepRequired } from "./errors.js";
import { requireFromRepository } from "./module-root.js";
import type { PlaywrightModule, PwBrowser } from "./ports.js";

const HOST_RESOLVER_RULE = "--host-resolver-rules=MAP *.localhost 127.0.0.1";

export function loadPlaywright(): PlaywrightModule {
  return requireFromRepository<PlaywrightModule>("playwright");
}

export function isMissingChromiumError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}\n${error.message}` : String(error);
  return (
    /Executable doesn't exist/i.test(message) ||
    /npx playwright install/i.test(message) ||
    /Please run the following command/i.test(message) ||
    // What Playwright says of an Edge or Chrome that is not there.
    /distribution '[^']+' is not found/i.test(message)
  );
}

/**
 * Launches a Chromium with loopback resolution for `env-<id>.localhost`. A person's computer does not have Playwright's
 * own browser and the installer does not carry one, so without it the Edge or Chrome already there is used, as the final
 * check does. Only with none of the three is the person asked to install something.
 */
export async function launchChromium(load: () => PlaywrightModule = loadPlaywright): Promise<PwBrowser> {
  for (const channel of [undefined, "msedge", "chrome"]) {
    try {
      return await load().chromium.launch({
        headless: true,
        args: [HOST_RESOLVER_RULE],
        ...(channel === undefined ? {} : { channel }),
      });
    } catch (error) {
      if (!isMissingChromiumError(error)) throw error;
    }
  }
  throw new HumanStepRequired("install_playwright_chromium");
}
