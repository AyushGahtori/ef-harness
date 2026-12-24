# EF brand plan: make the app look and feel fully yours

> ## The rule for this plan
>
> **Someone who uses EF Harness should never think they are using OpenCode.** Not on a screen, in Windows, in a message, in a colour, or in what the AI says about itself.
>
> - The only places where OpenCode is still named are listed in section 6: the licence text that must stay, one honest credit line, and places that really mean their product.
> - Nothing is ticked without a picture of the screen or a passing test.
> - This is a change of look and words. It must not break sign-ins, projects, settings or updates.

Written 2026-12-22. This is a plan only. No app code was changed and nothing was committed.

**Where paths start**

| Written as | Starts from |
|---|---|
| `packages/...` | `C:\Users\me\Desktop\ef harness\ef-harness-app\` (the desktop app, which began as OpenCode) |
| `EF:...` | `C:\Users\me\Desktop\ef harness\ef-harness\` (EF's own backend, plugin and EF Center) |

How sure each finding is: **Seen** means I looked at the real installed app's files or icons. **In the code** means the code clearly does this. **Suspected** means it still needs a test.

---

## Contents

1. Short version
2. What people see today
3. The new look: name, logo, colours, voice
4. One place for the brand
5. Everything to change (R1 to R34)
6. What must stay, and why
7. Every English text, sorted
8. Screen by screen: what to look at
9. Order of work
10. How it stays clean
11. Tests and going back
12. Decisions for you
13. What I did not check
14. Checklist

---

## 1. Short version

EF already has its own window title, install folder, app ID, link type (`ef-harness:`) and update address. That was done earlier. **But the face of the app is still OpenCode:**

- The app icon, the uninstaller, the startup screen, the home screen and the error page show the **OpenCode logo**.
- In Task Manager, EF's background program is called **"Bun"**, made by **"Oven"**, with a small bun as its icon.
- 92 English texts say OpenCode. With all languages it is about **4,600 lines**.
- The About page says "OpenCode, the open source coding agent" and lists the OpenCode team.
- Help, feedback and bug report links go to OpenCode's website, Discord and GitHub.
- OpenCode's paid plans are at the top of the list of AI providers.
- The AI is told that it runs "in OpenCode".
- The app introduces itself to AI companies and websites as "opencode".
- Adding a Linux (WSL) or SSH server installs the **original OpenCode** there, not EF.
- The default colour theme is called "OpenCode". EF Center uses other colours, so the two halves look like two different apps.

**Why the existing check did not catch this:** `EF:scripts/packaging/branding-scan.mjs` exists, but for the desktop app it only looks at lines that EF itself added (`EF:scripts/opencode-fork/verify-patches.mjs`). Text that was already there is never checked.

**The plan in one line:** put the brand in one place, then change the look (Build A), the words (Build B), the behaviour (Build C) and the rest (Build D). After that, a check on every build keeps it clean.

---

## 2. What people see today

| Where | Today | Status |
|---|---|---|
| Desktop and Start menu shortcut | Name is right, icon is the OpenCode logo | Seen |
| Uninstaller | OpenCode logo | Seen |
| Task Manager, `ef-cli.exe` | "Bun", company "Oven", bun icon | Seen |
| Startup screen | OpenCode mark | In the code |
| Home and new session | Large OpenCode wordmark. The letters can be dragged, and there is a hidden brick game | In the code |
| Error page | OpenCode wordmark, "report this error to the OpenCode team" | In the code |
| Settings → About | "OpenCode, the open source coding agent", their website, their team | In the code |
| Help menu | Name is right in English, but all links go to OpenCode | In the code |
| Menus in other languages | Still "OpenCode", for example "OpenCode-Menü" in German | In the code |
| Notifications | Icon is downloaded from `opencode.ai` | In the code |
| AI provider list | "OpenCode Go" and "OpenCode Zen" first | In the code |
| Tips | One tip advertises "Hex", a product of OpenCode's company | In the code |
| Colours | Grey theme named "OpenCode" | In the code |
| EF Center | Dark blue with cyan, different from the rest of the app | In the code |
| Terminal version (`ef`) | "OpenCode" in the title, updates and crash screen | In the code |

**Already yours, keep as it is:** the name in Windows, the publisher, `com.efharness.desktop`, the `ef-harness:` links, the installer name `EF-Harness-Setup.exe`, the window title, the English menu names, "What's new", and updates from your own GitHub.

---

## 3. The new look

### 3.1 Names

| Thing | Name | Never |
|---|---|---|
| The app | **EF Harness** | OpenCode, opencode |
| Short form, for small places | **EF** | |
| The mascot | **Inko** | |
| The workers | **Octlings** | |
| The screen beside the chat | **EF Center** | Dashboard |
| The assistant | **EF Company** | Agent, build agent |
| The built-in model | **EF Brain** | |
| The command | `ef` | `opencode` |

### 3.2 Logo: Inko

You already have your own character. Inko, the octopus with the gold hat, is in `inko-octopus.png`, in the Reef, and in the Reef design document (`EF:docs/plans/REEF-SWARM-SPEC.md`). No other coding tool that I know of has it. One head with many arms also explains what EF does: one leader, many workers.

| Version | Drawing | Used for |
|---|---|---|
| **App icon** | Inko's head with the hat, on a deep-sea square with round corners | 32 px and larger |
| **Tiny icon** | Only head and eyes, no hat, redrawn on a 16 × 16 grid | 16 to 24 px: taskbar, tray, browser tab |
| **Mark** | Inko's head in one colour | Inside the app, light and dark |
| **Wordmark** | Mark plus "EF Harness" | Home, About, website |
| **Faces** | Happy, working, sleeping, worried | Startup, paused, error, finished |

Rules:
1. The tiny icon is drawn separately. A large picture made small becomes a blur.
2. Pixel art is only scaled by whole numbers (2×, 3×, 4×), so that the edges stay sharp.
3. One person can recognise it at 16 px, on a light and on a dark taskbar. If not, it is redrawn.
4. The worried face is only for real errors. The sleeping face is only for paused.
5. Movement is slow and small, and stops when "reduce motion" is on in Windows.

The faces already exist as data in `EF:apps/renderer/src/swarm/reef/atlas/faces.ts`. Use them, so that the logo and the Reef always match.

### 3.3 Colours: "EF Deep Sea"

A **slight** change, as you asked: still calm and mostly neutral, with a touch of deep blue instead of plain grey, and Inko's teal as the one brand colour. The colours come from the Reef palette (`EF:apps/renderer/src/swarm/reef/palette.ts`).

| Role | Dark | Light | Used for |
|---|---|---|---|
| Background | `#0b1420` | `#f6f9fa` | Window |
| Panel | `#101c2b` | `#ffffff` | Cards, sidebar |
| Raised | `#16263a` | `#eaf1f3` | Hover, menus |
| Text | `#e8f1f5` | `#0f2238` | Main text |
| Quiet text | `#9fb3c4` | `#46596b` | Descriptions |
| Faint text | `#7a90a3` | `#596c7e` | Times, hints |
| **Brand** | `#2ec4b6` | `#0f766e` | Main button, selected item, links |
| Text on the brand colour | `#05201d` | `#ffffff` | Main button |
| Working | `#6ac8ff` | `#1f6fa8` | Running |
| Good | `#7cc36b` | `#2f7a3d` | Finished and checked |
| Needs you | `#ffb62e` | `#8a5a00` | Waiting for you |
| Problem | `#ff6b6b` | `#c02626` | Failed |

Rules:
1. One brand colour only. Gold and coral belong to the drawings, not to buttons, because they look like "needs you" and "problem".
2. The four status colours are the same in chat and in EF Center, and match the status list in `EF_BACKEND_PLAN.md`, section 20.
3. All text colours above have a contrast of at least 4.5 to 1 on all three backgrounds. A test keeps it that way.
4. The other themes stay. People like to choose. Only the default changes.

### 3.4 Letters, shapes and sound

- Keep the system fonts. They are quick and sharp. Use the pixel style only for Inko and the wordmark, never for normal text.
- EF Center asks for "Inter" and "JetBrains Mono" first. Use the same font settings as the app, so both halves look the same.
- Corners: 8 px for small parts, 12 px for cards, in both halves.
- Sounds: keep the current ones for now. A short own "finished" sound can come later.

### 3.5 How EF speaks

- Short, friendly and clear. EF says what it is doing and what it needs from you.
- "EF" does things: "EF is reading your project." Not "the agent" or "the server".
- No jokes in errors. Say what happened, what is safe, and what to do.
- Inko is a picture and does not talk as a character. That gets old quickly in a work tool.

---

## 4. One place for the brand

If names and colours are typed into hundreds of files, some will always be missed. So they go in one file, and everything else is made from it.

**New file:** `packages/brand/brand.json`

```json
{
  "name": "EF Harness",
  "short": "EF",
  "command": "ef",
  "company": "EF Harness",
  "links": {
    "home": "(decision 6)",
    "help": "(decision 6)",
    "feedback": "(decision 6)",
    "bugs": "(decision 6)"
  },
  "theme": "ef",
  "artwork": "packages/brand/art"
}
```

| New file | What it does |
|---|---|
| `packages/brand/art/*.svg` | The drawings from section 3.2, made once |
| `packages/brand/script/make-icons.ts` | Makes every size of icon from the drawings |
| `packages/brand/src/rename.ts` | Changes the name in all texts and languages (R9) |
| `packages/ui/src/theme/themes/ef.json` | The EF Deep Sea theme |

**Rules**
1. A changed name later means one line, not a search through the whole app.
2. **The app ID, the data folder and the link type never change,** even if the name does. Otherwise people lose their projects and settings.
3. OpenCode's own files are changed as little as possible. That keeps it easy to take over their improvements later.
4. Every change to the desktop app is also written into the patch list (`EF:scripts/opencode-fork/patches.mjs` and `EF:docs/opencode-fork-patches/README.md`), as was done for F1 to F30.

---

## 5. Everything to change

Priority: **Must** = people see it in the first five minutes. **Should** = people see it sooner or later. **Later** = few people see it.

### Group 1: Windows and the installer

#### R1. The app icon is the OpenCode logo
**Must. Seen.**

Shows on the desktop, Start menu, taskbar, tray, Alt+Tab, and in the installer.

**Fix:**
1. Make Inko in all sizes for the three channels: `packages/desktop/icons/prod`, `beta`, `dev`. Dev gets a small orange corner, so you can tell a test version from the real one.
2. Every size inside `icon.ico` (16, 20, 24, 32, 40, 48, 64, 256) is checked by eye. 16 to 24 use the tiny icon.
3. Also replace `icon.icns`, `dock.png`, the `Square…Logo.png` files and the `ios` and `android` folders. Windows and Mac pick from these.
4. Windows remembers old icons. The installer must tell Windows to refresh them, or the old logo stays for days.

**Files:** `packages/desktop/icons/**`, `packages/desktop/script/copy-icons.ts`, `packages/desktop/resources/windows/installer.nsh`

**Done when:** after an update on a laptop that had the old version, no OpenCode logo is left on the desktop, taskbar, Start menu or in the uninstall list.

#### R2. The uninstaller and installer
**Must. Seen.** Same icon as R1. `installerIcon` and `installerHeaderIcon` in `packages/desktop/electron-builder.config.ts` use `icon.ico`, so R1 fixes the picture. Also check the uninstaller, and set the "More information" link in the Windows app list.

#### R3. EF's background program is called "Bun"
**Must. Seen.** `ef-cli.exe` says: product "Bun", description "Bun", company "Oven". People look in Task Manager when a laptop is slow, and see something they never installed. Some virus scanners also trust such a program less.

**Fix:** set icon, product name, description ("EF Harness background service"), company, version and copyright when it is built.

**Files:** `packages/cli/script/build.ts:239` (the `windows: {}` setting is empty today)

**Done when:** Task Manager shows "EF Harness background service" with Inko, and the program still starts. Changing a finished `.exe` can damage it, so the check starts it.

#### R4. Notifications download their icon from opencode.ai
**Must. In the code.** It shows their logo, fails without internet, and tells their server when you get a notification.

**Fix:** use the icon inside the app.

**Files:** `packages/desktop/src/renderer/platform/notifications.ts:49`, `packages/app/src/runtime/platform/web.ts:43`

#### R5. File names people see
**Should. In the code.**

| Today | New | File |
|---|---|---|
| `opencode-debug-….zip` in Downloads | `ef-harness-debug-….zip` | `packages/desktop/src/main/native/logging.ts:269` |
| `opencode-desktop-….exe` for other builds | `ef-harness-….exe` | `packages/desktop/electron-builder.config.ts` (`artifactName`) |
| Update address `opencode.ai/update/…` in the base setting | Remove. The installer build already uses your GitHub, but a build made another way would get OpenCode's updates | `packages/desktop/electron-builder.config.ts` (`updateFeed`) |
| `ai.opencode.desktop.dev.metainfo.xml` | Your own, only needed for Linux | `packages/desktop/resources/` |

### Group 2: Startup and home

#### R6. Startup screen
**Must. In the code.** It draws the OpenCode mark.

**Fix:** Inko's happy face on the deep-sea background, with one line about what is happening ("Opening your projects"). Use the start steps from S2 in `EF_BACKEND_PLAN.md`. No white flash: the window colour is the theme's background from the first moment.

**Files:** `packages/desktop/src/renderer/startup/splash.tsx`, `splash.css`, `packages/desktop/src/main/windows/defaults.ts:6`

#### R7. Home screen wordmark and the hidden game
**Must. In the code.** The large "opencode" is made of separate letters that can be dragged, thrown and used in a brick game. All of it is built around the shapes of their eight letters, so the letters cannot simply be swapped.

**Fix:**
1. Show the EF wordmark with Inko as one simple picture.
2. Take the draggable letters, the game and the pin board off this screen (decision 8).
3. Below it, show what helps: "What do you want to build?", your last project with its true state, and the "Continue" button (U10 in `EF_BACKEND_PLAN.md`).

**Files:** `packages/app/src/new-session/view.tsx:105-154`, `wordmark.tsx`, `wordmark.css`, `wordmark-machine.ts`, `brick-breaker.tsx`, `pin-board.tsx`

#### R8. The three shared logo drawings
**Must. In the code.** `Mark`, `Splash` and `Logo` in one file, plus an animated wordmark. Many screens use them, so replacing the drawings changes all of them at once.

**Files:** `packages/ui/src/components/logo.tsx`, `packages/ui/src/typography/wordmark/wordmark.tsx`, `packages/app/src/settings/about/animated-wordmark.tsx`, `packages/ui/src/icons/registry.ts` (their logo as a small icon; keep that one only for their provider), `packages/app/public/` (browser tab icons, `social-share.png`), `packages/ui/src/assets/favicon/`, `packages/identity/`

### Group 3: Words

#### R9. The name in all texts and languages
**Must. In the code.** 92 English texts, about 4,600 lines with all languages. Changing each line by hand would take long, and every update from OpenCode would conflict.

**Fix:** change the name at the three places where the app loads its texts:

| Place | Covers |
|---|---|
| `packages/app/src/runtime/i18n/language.tsx:108-114` | The app, shared parts, and the native menus and dialogs, which are filled from here |
| `packages/app/src/runtime/plugin/host.tsx:1089` | Browser, terminal, details, SSH, WSL, pairing |
| `packages/desktop/src/main/plugin/host.ts:879` | Texts of these parts that Windows shows itself |

```ts
// packages/brand/src/rename.ts, simplified
export const rename = (key: string, text: string) =>
  KEEP.has(key) ? text : (REWRITE[key] ?? text.replaceAll("OpenCode", brand.name))
```

1. **Rename:** most texts. Safe, because "EF Harness" fits wherever "OpenCode" is the app itself.
2. **Keep:** texts about OpenCode's own services. "Free models provided by EF Harness" would be **untrue**.
3. **Rewrite:** texts that need a new sentence, in every language that has one. Until a translation exists, English is shown.
4. Commands inside texts change too: `opencode pair` becomes `ef pair`.

Section 7 has every English text sorted into these three.

**Done when:** a test loads all languages and finds "OpenCode" only under the keys in "Keep".

#### R10. Fixed words in the code
**Should. In the code.** A few names are not in the language files: the fallback title "OpenCode" for requests (`packages/core/src/plugin/host.ts:372`), the built-in skill named "OpenCode" (`packages/core/src/plugin/skill.ts:41`), and the project picture for their own repository (`packages/ui/src/data-display/project-avatar/project-avatar.tsx:83`).

#### R11. The About page
**Must. In the code.** Today: their slogan, website, trademark line, artwork, and names of their team, with a number loaded from GitHub.

**New page:**

```text
┌──────────────────────────────────────────────┐
│                 (Inko)  EF Harness           │
│   Your AI company that plans, builds and     │
│   checks your app                            │
│                                              │
│   Version 0.2.0 · 22 Dec 2026     [Copy]     │
│   [What's new]  [Check for updates]          │
│                                              │
│   Made by Ayush                              │
│   Built with open source software,           │
│   including OpenCode.   [Licences]           │
└──────────────────────────────────────────────┘
```

How your name appears here is your choice (decision 5). The "Licences" list stays complete.

**Files:** `packages/app/src/settings/about/about.tsx`, `contributors.ts`, `anomaly-brush.svg`, `legal.svg`

#### R12. The error page and bug reports
**Must. In the code.** It asks people to report EF's errors to the OpenCode team. They cannot help, and it is not fair to them.

**Fix:**
1. "Something went wrong in EF Harness. Your projects are safe." Only say that if it was checked.
2. Buttons: Restart, Copy details, Report to EF.
3. The report shows what will be sent before it is sent. No keys, no project text.

**Files:** `packages/app/src/shell/errors/error.tsx:408, 496-503`

#### R13. Help, docs and feedback links
**Must. In the code.** All of these open OpenCode's pages:

| Place | File |
|---|---|
| Help menu: documentation, forum, feature request, bug report | `packages/app/src/shell/commands/desktop-menu.ts:277-289` |
| Help button on the home screen | `packages/app/src/home/projects/controller.tsx:56` |
| Feedback in the title bar | `packages/app/src/shell/titlebar/titlebar.tsx:979` |
| Feedback in Settings | `packages/app/src/settings/general/general.tsx:413` |
| Themes help | `packages/app/src/settings/appearance/appearance.tsx:117` |
| Skills help, two places | `packages/app/src/settings/providers/extensions.tsx:387`, `packages/app/src/settings/workspaces/project-extensions.tsx:512` |

**Fix:** all links come from `brand.json`. A link without its own page yet is **hidden**, not sent to OpenCode. Short help pages can be written from `EF_PANELS_GUIDE.md`.

#### R14. Tips
**Should. In the code.** Remove the "Hex" advert (`packages/app/src/tips/model.ts:76-84`). Add tips about EF: "Type pause any time", "Drop a screenshot of a bug", "Undo works for every finished feature". Only add a tip when that feature really works.

### Group 4: Providers and paid plans

#### R15. OpenCode's plans are promoted first
**Must. In the code.** "OpenCode Go" and "OpenCode Zen" are number 1 and 2 in every provider list. A free-limit panel, a "Go" tray and two dialogs offer their subscription.

**Fix:**
1. Take them out of the "Popular" list. New order: the providers EF works best with. Take the order from EF's own Connections page.
2. Remove all adverts for "Go".
3. Keep them under "All providers" with their real name, like any other company (decision 4). Some people have an account there.
4. The old "limit reached" panels become EF's own card: which provider, why, and other connected models (U12 in `EF_BACKEND_PLAN.md`).

**Files:** `packages/app/src/providers/catalog/order.ts`, `packages/app/src/providers/models/unpaid.tsx:19`, `picker-sections.ts`, `packages/app/src/session/composer/free-limit-panel.tsx`, `go-limit-tray.tsx`, `packages/app/src/session/usage-exceeded-dialogs.tsx`, `packages/tui/src/component/dialog-go-upsell.tsx`

**Careful:** their free models may be what works for a new user without any account. Check this first. If so, keep one honest line: "Free models from OpenCode Zen".

#### R16. The sign-in and usage pages
**Must. In the code.** "Connect OpenCode" is the first sign-in, and the usage page is about "OpenCode Console" and "Go".

**Fix:** the first screen becomes "Connect your AI", with EF's connections. The usage page shows EF's own numbers: spending per project and the limits you set. "OpenCode Console" only appears for people who connected it.

**Files:** `packages/app/src/providers/connect/dialog.tsx:268, 1000`, `packages/app/src/settings/providers/console-extensions.ts`

### Group 5: Colours

#### R17. EF Deep Sea becomes the default theme
**Must. In the code.** The default is `oc-2`, shown as "OpenCode". It is set in five places, and all five must change together, or the window flashes in the old colour at the start.

| Place | File |
|---|---|
| New theme | `packages/ui/src/theme/themes/ef.json` |
| Default | `packages/ui/src/theme/machine.ts:7` |
| Loaded with the app, and its name | `packages/ui/src/theme/context.tsx:6, 77` |
| Before the page loads | `packages/app/public/oc-theme-preload.js:3, 17` |
| Window colour | `packages/desktop/src/main/windows/defaults.ts:6` |

Start `ef.json` as a copy of `oc-2.json`, because that file has about 200 extra colour values. Then change the greys, the brand colour and the status colours.

**People who already use EF:** if they never chose a theme, or have the old default, they move to the new one. If they chose another theme, it stays. The old one stays in the list as "Classic grey".

#### R18. EF Center uses the same colours
**Must. In the code.** EF Center has its own fixed colours and only knows "light" or "dark".

**Fix:** the app sends its colours to EF Center when it opens and when the theme changes. EF Center uses them for its `--efd-…` values. Then it matches with **every** theme, not only the new one.

**Files:** `EF:apps/renderer/src/dashboard/dashboard.css:9-30`, `EF:apps/renderer/src/app/embed.ts`, `EF:apps/opencode-plugin/src/gui/embed-request.ts`, `EF:apps/renderer/src/shell/theme.ts`

**Wait for:** the branch `feat/ef-center`, which changed these colours and added a light version.

#### R19. Reef and Canvas in light mode
**Should.** The report of the EF Center work says that the panel next to the Reef stays dark in light mode. Fix it together with R18. The Reef picture itself may stay dark, like an aquarium.

### Group 6: What the AI says about itself

#### R20. The AI thinks it runs in OpenCode
**Must. In the code.** Ask it "what are you?", and it may say OpenCode. Five instruction files say "an AI agent running in OpenCode" or "You are opencode".

**Fix:** "You are an AI agent running in EF Harness." The name comes from `brand.json`. Change only the name, because these texts are tuned and other changes can make the AI work worse.

**Files:** `packages/core/src/session/runner/prompt/system.txt`, and `gpt.txt`, `gpt-6.2.txt`, `gpt-astra.txt`, `trinity.txt` in `packages/core/src/plugin/system-prompt/`

**Done when:** "What app is this?" gives EF Harness, with each kind of model.

#### R21. Built-in skills about OpenCode
**Should. In the code.** One skill helps to report a bug and searches and posts in **OpenCode's GitHub**. Another explains how to set up OpenCode, from their website.

**Fix:** the bug skill reports to EF (decision 6). The setup skill describes EF. Until they are rewritten, turn both off.

**Files:** `packages/core/src/plugin/skill/report.md`, `opencode.md`, `opencode-api.md`, the folder `opencode/`, `packages/core/src/plugin/command/initialize.txt`

### Group 7: What the app tells other companies

People do not see this on a screen, but it is part of "fully mine". It is also the most delicate part, so it gets its own build.

#### R22. The app introduces itself as "opencode"
**Should. In the code.** Every request carries a name. Today your use counts as OpenCode's use, for example in OpenRouter's public list of apps.

| What | File |
|---|---|
| General name in all requests | `packages/core/src/app.ts:16, 23` |
| Website and title for several providers | `packages/core/src/plugin/provider/attribution.ts:6`, `openrouter.ts:18` |
| Name for ChatGPT sign-in | `packages/core/src/plugin/provider/openai.ts:285, 333, 433` |
| Name for Google sign-in | `packages/core/src/plugin/provider/google-ai-plan.ts:169` |
| Update check | `packages/gui-plugins/src/updater/platform.ts:38` |

**Fix:** use `ef-harness/<version>`. Change **one provider at a time**, and test it with a real message before the next one.

**Risk:** some providers may only accept app names they know. If one refuses the EF name, that is decision 7. EF should not pretend to be another app to get in.

#### R23. Sign-ins use IDs from OpenCode's code
**Should. In the code.** When you connect GitHub Copilot, ChatGPT, Google, xAI, Poe or DigitalOcean by signing in, the app uses a sign-in ID that came with OpenCode's code. The sign-in page of that company may then show another app's name. If the owner of such an ID turns it off, the sign-in stops working for all your users.

**Fix:**
1. Make a list: which company, whose ID, and what the page shows.
2. Register EF Harness as its own app where the company allows it. Only you can do this, with your accounts.
3. Where it is not possible: offer sign-in with an API key, or ask the company.
4. Keep the old sign-in working until the new one is tested. Existing users must sign in again once. Tell them.

**Files:** `clientID` in `github-copilot.ts:22`, `openai.ts:19`, `google-ai-plan.ts:29`, `xai.ts:9`, `poe.ts:13`, `digitalocean.ts:22` in `packages/core/src/plugin/provider/`

#### R24. Connected tools (MCP) see "opencode"
**Should. In the code.** When you connect a tool such as Notion or Linear, its permission page shows "opencode" with their logo and website.

**Fix:** EF's name, website and logo. The logo must be on a public web address (decision 6).

**Files:** `packages/core/src/mcp/oauth.ts:196-198`

### Group 8: Servers and downloads

#### R25. WSL and SSH install the original OpenCode
**Must. In the code.** The app downloads the installer from OpenCode's GitHub and puts OpenCode on that machine. EF's features are then missing there, and the versions do not match.

**Fix:** hide "Add WSL server" and "Add SSH server" until EF has its own Linux version (decision 9). After that, install from your GitHub.

**Files:** `packages/gui-plugins/src/wsl/remote-cli.ts:46`, `packages/gui-plugins/src/ssh/remote-cli.ts:91`, `install`

#### R26. The `ef` command has OpenCode's update address
**Should. Suspected.** Inside the app, updates are already yours. The separate command still contains `opencode.ai` download addresses. If they were ever used, EF would be replaced by OpenCode.

**Fix:** remove these addresses, and add a test that `ef upgrade` never contacts `opencode.ai`.

**Files:** `packages/cli/src/services/updater.ts:324, 542`

#### R27. The list of AI models comes from their server
**Should. In the code.** `models.opencode.ai` provides names, prices and limits. If it is down or changes, EF's model list suffers.

**Fix:** use the copy inside the app first, and keep your own copy on your GitHub, updated by a script. Look at the licence of that data before publishing it.

**Files:** `packages/core/src/models-dev.ts:762`

### Group 9: The terminal version

#### R28. `ef` in a terminal still looks like OpenCode
**Later. In the code.** Title, update window, crash screen, the plan advert, and the logo.

**Fix:** the same `brand.json`. Small Inko made of text blocks. The crash screen must not open a report at OpenCode.

**Files:** `packages/tui/src/app.tsx:663, 670, 1107`, `attention.ts:35`, `component/dialog-update.tsx`, `component/error-component.tsx`, `routes/home.tsx`, `packages/tui/src/mini/splash.ts`, `packages/theme/`

### Group 10: Files on the disk

#### R29. Settings and data still have OpenCode names
**Later. In the code and seen.** `opencode.json`, a `.opencode` folder in your user folder, `opencode.db`, `opencode.log`.

These are the most dangerous to rename, because people's settings, chats and projects are in them. So this comes last, and in this order:

1. EF reads the **new and the old** name. New wins.
2. New files get the new name: `ef-harness.json`, `.ef-harness/`, `ef-harness.log`.
3. Old files are **copied**, never moved or deleted.
4. The database keeps its name. Nobody sees it, and there is nothing to gain.
5. A `.opencode` folder inside a project may belong to someone who also uses the real OpenCode. EF reads it and never changes it.

**Files:** `packages/core/src/config/discovery.ts:99`, `packages/core/src/config/ef-defaults.ts`, `packages/core/src/plugin/plan.ts:26`, `packages/util/src/observability/logging.ts:61`

### Group 11: EF's own parts, and outside the app

#### R30. EF's own texts
**Should.** EF Center uses "OpenCode" in two meanings. As the name of a **separate coding tool** that EF can use, that is right. As a name for the app itself, it is wrong.

**Fix:** always write "OpenCode (coding tool)" next to its version, so nobody thinks it is the app. The plugin's description "EF Harness plugin for OpenCode v2" becomes "EF Company for EF Harness".

**Files:** `apps/renderer/src/dashboard/runtime-status.ts:13, 49` (new, in the folder `ef-harness-center` until that branch is merged), `EF:apps/opencode-plugin/package.json:6`

#### R31. Your GitHub page
**Should.** Your repository contains a copy of the app with OpenCode's own README in 22 languages, their contributing guide, security contact and screenshots.

**Fix:** a front page with Inko, three pictures and a download button. In the `opencode/` folder keep `LICENSE`, and leave out the READMEs, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `screenshot-uk.png` and `services/`, after checking that the build does not need them. The folder can be renamed to `app/`.

**Files:** `EF:README.md`, `EF:scripts/packaging/sync-app.mjs`

#### R32. The next update shows what is new
**Should.** After this change, the first start says: "EF Harness has a new look. Your projects and settings are the same." Otherwise people may think it is a different app.

**Files:** `EF:changelog.json`, `packages/gui-plugins/src/updater/whats-new.tsx`

#### R33. The Windows warning when installing
**Later. Suspected.** An installer without a paid certificate shows "Unknown publisher" in blue. That looks less like a real product than any logo problem.

**Fix:** a code signing certificate. It costs money each year, so it is your choice, and it is not needed for this plan.

#### R34. Pairing and the phone app
**Should. In the code.** A text says "Scan the code with the OpenCode app on another device". EF has no phone app.

**Fix:** hide pairing until it is tested with EF.

**Files:** `packages/gui-plugins/src/pairing/i18n/en.ts:10`

---

## 6. What must stay, and why

| Stays | Why |
|---|---|
| `LICENSE` text with "Copyright (c) 2025 opencode", in the app and on GitHub | The MIT licence allows you to change, rename and sell the app. Its one condition is that this text comes with every copy. |
| The list of other open source software | Same reason, for each of those projects |
| One credit line in About (decision 5) | Not required by the licence, but honest. It also answers people who recognise the design. |
| "OpenCode Zen", "Go" and "Console" as names of **their** services | It is their product. Calling it yours would be untrue. |
| "OpenCode" as the name of the separate coding tool | The same |
| Names inside the code: `@opencode/…`, `OPENCODE_…`, `opencode.settings` | Nobody sees them. There are thousands, and renaming them would make every update from OpenCode very hard and add new bugs. |
| `com.efharness.desktop`, the data folder, `ef-harness:` | Changing these loses people's data |

**Their logo and name are a different matter from the code.** The licence covers the code. OpenCode's text in the app says that the name is a registered trademark. So removing their logo and name is not only nicer, it is also the safer choice before you publish. This is a practical note, not legal advice.

---

## 7. Every English text, sorted

Line numbers are in `packages/app/src/runtime/i18n/en.ts`, unless another file is named.

| Group | Texts |
|---|---|
| **Rename** | 82, 212, 302, 356, 373, 488, 675, 722, 1362, 1375, 1377, 1379, 1449, 1455, 1457, 1487, 1490, 1680, 1731. All of `browser`, `details`, `terminal` and `ssh` in `packages/gui-plugins/src/*/i18n/en.ts` |
| **Keep, only shown to people who use that service** | 132, 224, 225, 226, 254, 270, 271, 273, 275, 276, 279, 280, 320, 327, 1347, 1752, 1753, 1764, 1821, 1822. In `packages/ui/src/i18n/en.ts`: 103, 104, 110 |
| **Rewrite** | See below |

| Line | Today | New |
|---|---|---|
| 123 | Sign in to OpenCode or connect another model provider | Connect an AI provider |
| 317 | A message to a ChatGPT admin that names OpenCode | The same with EF Harness |
| 541, 544, 552, 553, 555 | `opencode pair`, `opencode service get password` | `ef pair`, `ef service get password` (or hidden, R34) |
| 559, 582, 750 | Upgrade the server to OpenCode V2 | This server has a different version of EF Harness. Update it to {{version}}. |
| 651 | Please report this error to the OpenCode team | You can send this error to the EF Harness team |
| 674, 1260, 1341 | `opencode.json` | "your EF settings file", with an Open button |
| 1272 | www.opencode.ai | Your website, or hidden |
| 1273 | OpenCode, the open source coding agent | Your AI company that plans, builds and checks your app |
| 1274 | OpenCode is a registered trademark of … | Built with open source software, including OpenCode |
| 1277 | OpenCode includes the following open source software | EF Harness includes the following open source software |
| `wsl`: 10 to 46 | Install OpenCode, and others | Hidden until R25 is done, then renamed |
| `pairing`: 4, 10, 13, 20 | OpenCode server, OpenCode app | Hidden until R34 is done, then renamed |

---

## 8. Screen by screen: what to look at

Go through this list with the finished app, once in dark, once in light, and once in another language.

| Screen | Look for |
|---|---|
| Installer, desktop, Start menu, taskbar, tray, Alt+Tab | Inko, sharp at every size |
| Task Manager, Windows app list | EF names, publisher and icon |
| Startup | Inko, no white or grey flash |
| First start | "Connect your AI", no OpenCode plan first |
| Home and new session | EF wordmark, your projects, no game |
| Chat | EF Company, EF Brain, colours |
| Model picker | No advert, good order |
| Settings: General, Appearance, Providers, Extensions, Workspaces, Usage, Pairing, About | Texts, links, theme name |
| Browser tab, terminal, file view, review | Permission texts, theme colours |
| Notifications | EF icon, also without internet |
| Error page | EF text, EF report. Cause an error on purpose. |
| Limit reached, no credit, not signed in | EF's own card |
| Help menu | Each link opens the right page or is hidden |
| EF Center, all tabs | Same colours as the app, with 3 different themes |
| Links (`ef-harness:`) | "A link asked EF Harness to open this folder" |
| `ef` and `ef --help` in a terminal | Name and logo |
| Ask the AI "What app is this?" | EF Harness |
| Connect a tool (MCP) | Its permission page shows EF Harness |

---

## 9. Order of work

| Step | What | Waits for | You |
|---|---|---|---|
| 0 | Decisions 1, 2 and 3. Commit the desktop app's current changes on your computer only. **Never push `ef-harness-app`:** its address is OpenCode's repository. | | **OK** |
| 1 | Draw Inko in all versions. You see them before anything is built in. | 0 | **Choose** |
| 2 | `brand.json`, the rename function, the icon maker, and the stricter check (section 10). It writes the starting list. | 0 | |
| 3 | **Build A, it looks like yours:** R1, R2, R3, R4, R6, R7, R8, R17 | 1, 2 | **Test** |
| 4 | **Build B, it reads like yours:** R5, R9, R10, R11, R12, R13, R14, R30, R32, R34 | 3 | **Test** |
| 5 | **Build C, it acts like yours:** R15, R16, R20, R21, R22, R24, R25, R26 | 4 | **Test** |
| 6 | EF Center in the same colours: R18, R19 | 3, and `feat/ef-center` is merged | **Test** |
| 7 | **Build D, the rest:** R23, R27, R28, R29, R31 | 5 | **Test** |
| 8 | **Brand gate:** section 8 is done in dark, light and one other language, and the check finds nothing outside section 6 | 3 to 7 | **OK** |
| Any time | R33, if you want it | | Your choice |

**With the other two plans**
- Almost all of this is in the desktop app (`ef-harness-app`). The backend and EF Center work are in `ef-harness`. So Builds A to D can run **at the same time** as the bug fixes.
- Only R18, R19 and R30 touch EF Center. They wait until that branch is merged.
- Bug fixes still come first. If time is short, do step 3 only. It gives the biggest visible change for the least work.
- New screens from `EF_BACKEND_PLAN.md` (U1 to U16) use the colours and words of this plan from the start.

**One agent at a time** for: `language.tsx`, `context.tsx` (theme), `electron-builder.config.ts`, `logo.tsx`, and `EF:scripts/opencode-fork/patches.mjs`.

---

## 10. How it stays clean

Without this, OpenCode's name comes back with the next update from them.

1. **Check the whole app, not only EF's lines.** Extend `EF:scripts/packaging/branding-scan.mjs` to read what the user really gets: the finished pages, all language texts after renaming, the menus, and the AI instructions.
2. **A short list of exceptions,** each with a reason. It is section 6 of this plan. Anything else stops the build.
3. **A check on links:** no address of `opencode.ai`, `anoma.ly`, `github.com/anomalyco` or their Discord, except in the exceptions.
4. **A check on the logo:** the shapes of their logo are searched for in the finished files.
5. **A check on Windows details:** name, company and icon of every `.exe`.
6. **When taking over an update from OpenCode:** run the check, look at new texts, and look at the screens in section 8 again.

---

## 11. Tests and going back

| Test | Covers |
|---|---|
| All languages loaded, "OpenCode" only under "Keep" | R9, R15, R16 |
| Every text under "Rewrite" exists | R9 |
| All colours have enough contrast, in dark and light | R17, R18 |
| Old theme setting moves to the new one, a chosen theme stays | R17 |
| Icon file has all sizes, `.exe` details are right | R1, R3 |
| App starts without internet and shows its own notification icon | R4 |
| Update from the current version keeps projects, chats, settings and sign-ins | All |
| Each provider answers one real message after its name changed | R22, R23 |
| Old settings file is still read | R29 |

**How to look at it:** build a throwaway copy, start it from the terminal panel, and go through section 8 in the browser with pictures. Your own profile and projects are not used. Run tests gently, one part at a time, because of the laptop crashes.

**Going back:** the installer of the version before is kept. Nothing in Builds A to C changes projects or chats, so going back is only installing the older version. Only R29 (settings files) needs its own way back, and it copies instead of moving for that reason.

---

## 12. Decisions for you

| # | Question | My recommendation |
|---|---|---|
| 1 | Keep the name "EF Harness"? | **Yes, for now.** Everything already uses it. Before a big public launch, do a name search: there is already a software company called Harness, and "EF" is known from a language school company. I have not searched. The name will be in one file, so it can change later. |
| 2 | Is Inko the logo? | **Yes.** It is yours already, and nobody confuses it with OpenCode. Please confirm that the drawing is really your own or made for you. |
| 3 | Is "EF Deep Sea" the default look? | **Yes.** A slight change, and it fits the Reef. |
| 4 | What about OpenCode's paid plans? | **No adverts, not in "Popular", but still in the full list.** |
| 5 | What does the About page say? | **"Made by" with the name you choose, and one credit line for OpenCode.** |
| 6 | Where do help, feedback and bug reports go? | **Your GitHub,** if the repository is public. Otherwise hide them until there is a page. |
| 7 | What if a provider does not accept EF's own name? | **Use an API key there, and ask the provider.** Do not pretend to be another app. |
| 8 | Keep the draggable letters and the brick game? | **Remove.** They are OpenCode's joke. An own one with Inko can come later. |
| 9 | Hide WSL and SSH servers until EF has a Linux version? | **Yes.** Today they install a different app. |

Only decisions 1, 2 and 3 are needed to begin.

---

## 13. What I did not check

- I did not start the app. Icons and program details are from your installed version. The rest is from the code.
- Which name each company really shows during sign-in (R23), and who owns each ID.
- If a provider refuses a different app name (R22).
- If the free OpenCode models are what a new user without an account gets (R15).
- If the separate `ef` command can reach the old update address (R26).
- If your GitHub repository is public.
- Name and trademark searches.
- Mac and Linux. The icons are included, but not tested.
- Languages other than English and German were only counted, not read.

---

## 14. Checklist

☐ becomes ☑ only with a picture or a passing test. Last filled in 2026-12-22, on the branch `ef-brand` (nothing committed).

| Done | Nr | What | Priority | Step | Proof |
|---|---|---|---|---|---|
| ☐ | R1 | The app icon is the OpenCode logo | Must | 3 | Built. Needs a new installer to see |
| ☐ | R2 | The uninstaller and installer | Must | 3 | Built. Needs a new installer to see |
| ☐ | R3 | EF's background program is called "Bun" | Must | 3 | Built. Needs a new installer to see |
| ☐ | R4 | Notifications download their icon from opencode.ai | Must | 3 | Changed in code, not seen offline |
| ☑ | R5 | File names people see | Should | 4 | Test: `desktop/electron-builder.config.test.ts` |
| ☐ | R6 | Startup screen | Must | 3 | Changed in code, not seen |
| ☑ | R7 | Home screen wordmark and the hidden game | Must | 3 | Screen: new session, dark and light (`ef-harness/docs/brand/screen-new-session-*.png`) |
| ☑ | R8 | The three shared logo drawings | Must | 3 | Screen, and test `brand/test/gate.test.ts` (their logo) |
| ☑ | R9 | The name in all texts and languages | Must | 4 | Test: `brand/test/rename.test.ts`; screen in German |
| ☐ | R10 | Fixed words in the code | Should | 4 | Changed; screens seen, no full test |
| ☑ | R11 | The About page | Must | 4 | Screen: About page, English and German |
| ☑ | R12 | The error page and bug reports | Must | 4 | Screen: error page reads "EF Harness team", "on GitHub" |
| ☑ | R13 | Help, docs and feedback links | Must | 4 | Screen: Help opens github.com |
| ☑ | R14 | Tips | Should | 4 | Screen: new session shows no tip |
| ☑ | R15 | OpenCode's plans are promoted first | Must | 5 | Screen: Providers and "Connect your AI" |
| ☑ | R16 | The sign-in and usage pages | Must | 5 | Screen: "Connect your AI"; app unit tests |
| ☑ | R17 | EF Deep Sea becomes the default theme | Must | 3 | Screen: Appearance shows EF Deep Sea; `ui` theme tests |
| ☐ | R18 | EF Center uses the same colours | Must | 6 | Waits for `feat/ef-center` |
| ☐ | R19 | Reef and Canvas in light mode | Should | 6 | Waits for `feat/ef-center` |
| ☑ | R20 | The AI thinks it runs in OpenCode | Must | 5 | Test: `core/test/brand-prompts.test.ts` |
| ☐ | R21 | Built-in skills about OpenCode | Should | 5 | Rewritten, no test |
| ☑ | R22 | The app introduces itself as "opencode" | Should | 5 | Tests: provider header tests. **No real message sent yet** |
| ☐ | R23 | Sign-ins use IDs from OpenCode's code | Should | 7 | Written up in `ef-harness/docs/brand/sign-in-ids.md`; needs your own IDs |
| ☑ | R24 | Connected tools (MCP) see "opencode" | Should | 5 | Test: `core/test/mcp/oauth.test.ts` |
| ☐ | R25 | WSL and SSH install the original OpenCode | Must | 5 | Hidden in code, not seen |
| ☑ | R26 | The `ef` command has OpenCode's update address | Should | 5 | Test: `cli/test/upgrade.test.ts` |
| ☐ | R27 | The list of AI models comes from their server | Should | 7 | Needs your own copy of the model list online |
| ☑ | R28 | `ef` in a terminal still looks like OpenCode | Later | 7 | Tests: `tui` splash and util, `cli/test/stats.test.ts` |
| ☑ | R29 | Settings and data still have OpenCode names | Later | 7 | Test: `core/test/config/discovery.test.ts` |
| ☐ | R30 | EF's own texts | Should | 4 | Done except EF Center, which waits |
| ☐ | R31 | Your GitHub page | Should | 7 | README changed here; shows after a push |
| ☐ | R32 | The next update shows what is new | Should | 4 | Written, not seen |
| ☐ | R33 | The Windows warning when installing | Later | any time | Not done: needs a signing certificate |
| ☐ | R34 | Pairing and the phone app | Should | 4 | Hidden in code, not seen |
| ☐ | | **Brand gate:** section 8 in dark, light and one other language | Must | 8 | Automatic checks pass. Main screens seen in dark, light and German. Installer, taskbar, tray, terminal and EF Center rows not seen |
