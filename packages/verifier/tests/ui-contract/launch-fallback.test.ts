// covers: a build on a computer without Playwright's own browser checks screens with its Edge or Chrome
import { describe, expect, it } from "vitest";
import { HumanStepRequired } from "../../src/ui-contract/errors.js";
import type { PlaywrightModule } from "../../src/ui-contract/ports.js";
import { launchChromium } from "../../src/ui-contract/playwright-runtime.js";

const NO_OWN_BROWSER = "browserType.launch: Executable doesn't exist at /x/chrome\nPlease run the following command: npx playwright install";
const noChannel = (name: string): string => `browserType.launch: Chromium distribution '${name}' is not found at /x/${name}`;

function fake(fails: (channel: string | undefined) => string | null): { load: () => PlaywrightModule; tried: (string | undefined)[] } {
  const tried: (string | undefined)[] = [];
  const launch = async (options: { channel?: string }): Promise<unknown> => {
    tried.push(options.channel);
    const message = fails(options.channel);
    if (message !== null) throw new Error(message);
    return { channel: options.channel };
  };
  return { load: () => ({ chromium: { launch } }) as unknown as PlaywrightModule, tried };
}

describe("launching the browser screens are checked with", () => {
  it("uses Edge when Playwright's own browser is not there", async () => {
    const playwright = fake((channel) => (channel === undefined ? NO_OWN_BROWSER : null));
    await expect(launchChromium(playwright.load)).resolves.toEqual({ channel: "msedge" });
    expect(playwright.tried).toEqual([undefined, "msedge"]);
  });

  it("asks for Edge or Chrome only when the computer has none of the three", async () => {
    const playwright = fake((channel) => (channel === undefined ? NO_OWN_BROWSER : noChannel(channel)));
    await expect(launchChromium(playwright.load)).rejects.toThrow(HumanStepRequired);
    await expect(launchChromium(playwright.load)).rejects.toThrow(/Install Microsoft Edge or Google Chrome/);
    expect(playwright.tried.slice(0, 3)).toEqual([undefined, "msedge", "chrome"]);
  });

  it("passes on a launch that failed for another reason, without trying another browser", async () => {
    const playwright = fake(() => "browserType.launch: Target crashed");
    await expect(launchChromium(playwright.load)).rejects.toThrow("Target crashed");
    expect(playwright.tried).toEqual([undefined]);
  });
});
