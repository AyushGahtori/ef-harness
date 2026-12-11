// covers: AREA-DESKTOP — quit while building: the tray asks with three choices, keep leaves harnessd building, pause-safely pauses before quitting, cancel changes nothing
// Loads the real F11 tray and harnessd-status templates (the fork kit writes them into the clone) with fake electron and fake harnessd.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// vi.mock is hoisted above plain consts, so the paths it needs are computed in vi.hoisted.
const paths = await vi.hoisted(async () => {
  const nodeFs = await import("node:fs");
  const nodeOs = await import("node:os");
  const nodePath = await import("node:path");
  const { fileURLToPath: toPath } = await import("node:url");
  const here = nodePath.dirname(toPath(import.meta.url));
  const workDir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "ef-quit-while-building-"));
  return {
    workDir,
    templates: nodePath.join(here, "templates"),
    trayFile: nodePath.join(workDir, "system-tray.ts"),
    statusFile: nodePath.join(workDir, "harnessd-status.ts"),
  };
});
const { workDir, trayFile, statusFile } = paths;
fs.copyFileSync(path.join(paths.templates, "system-tray.ts.tmpl"), trayFile);
fs.copyFileSync(path.join(paths.templates, "harnessd-status.ts.tmpl"), statusFile);

const fakes = vi.hoisted(() => {
  class FakeTray {
    constructor() {
      this.on = () => undefined;
    }
    setImage() {}
    setToolTip() {}
    setContextMenu() {}
    destroy() {}
  }
  return {
    app: { quit: vi.fn(), on: vi.fn() },
    dialog: { showMessageBox: vi.fn() },
    Menu: { buildFromTemplate: vi.fn(() => ({})) },
    nativeImage: { createFromPath: vi.fn(() => ({})) },
    Tray: FakeTray,
    monitor: { snapshot: vi.fn(), pauseAll: vi.fn(), stop: vi.fn() },
  };
});

vi.mock("electron", () => ({
  app: fakes.app,
  dialog: fakes.dialog,
  Menu: fakes.Menu,
  nativeImage: fakes.nativeImage,
  Tray: fakes.Tray,
}));
vi.mock(paths.statusFile.replaceAll("\\", "/"), () => ({
  harnessdLocation: () => "test-pipe",
  startHarnessdMonitor: () => fakes.monitor,
}));

afterAll(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

const BUILDING = { state: "online", building: true, activeWorkers: 2, needsYou: 0, projectName: "Demo" };
const IDLE = { state: "online", building: false, activeWorkers: 0, needsYou: 0, projectName: "" };
const QUIT_BUTTONS = ["Keep building in tray", "Pause safely & Quit", "Cancel"];

function fakeWindow() {
  const handlers = {};
  return {
    handlers,
    isMinimized: () => false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    hide: vi.fn(),
    on(name, handler) {
      handlers[name] = handler;
    },
  };
}

async function installTray(snapshot) {
  fakes.monitor.snapshot.mockReturnValue(snapshot);
  const { installSystemTray } = await import(pathToFileURL(trayFile).href);
  const window = fakeWindow();
  const handle = installSystemTray({ window, iconDir: workDir });
  return { handle, window };
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.monitor.pauseAll.mockResolvedValue(undefined);
});

describe("quit while building (F11 tray)", () => {
  it("offers the three choices and keeps harnessd building in the tray", async () => {
    fakes.dialog.showMessageBox.mockResolvedValue({ response: 0 });
    const { handle, window } = await installTray(BUILDING);
    await handle.requestQuit();
    expect(fakes.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    const [, options] = fakes.dialog.showMessageBox.mock.calls[0];
    expect(options.title).toBe("Quit while building?");
    expect(options.buttons).toEqual(QUIT_BUTTONS);
    expect(window.hide).toHaveBeenCalledTimes(1);
    expect(fakes.app.quit).not.toHaveBeenCalled();
    expect(fakes.monitor.pauseAll).not.toHaveBeenCalled();
    handle.dispose();
  });

  it("pauses the builds before it quits when the user picks pause safely", async () => {
    fakes.dialog.showMessageBox.mockResolvedValue({ response: 1 });
    const { handle } = await installTray(BUILDING);
    await handle.requestQuit();
    expect(fakes.monitor.pauseAll).toHaveBeenCalledTimes(1);
    expect(fakes.app.quit).toHaveBeenCalledTimes(1);
    expect(fakes.monitor.pauseAll.mock.invocationCallOrder[0]).toBeLessThan(fakes.app.quit.mock.invocationCallOrder[0]);
    handle.dispose();
  });

  it("keeps the app open when the builds cannot be paused", async () => {
    fakes.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    fakes.monitor.pauseAll.mockRejectedValueOnce(new Error("pipe closed"));
    const { handle } = await installTray(BUILDING);
    await handle.requestQuit();
    expect(fakes.app.quit).not.toHaveBeenCalled();
    expect(fakes.dialog.showMessageBox.mock.calls[1][1].title).toBe("Could not pause the builds");
    handle.dispose();
  });

  it("cancel leaves the app and the builds untouched", async () => {
    fakes.dialog.showMessageBox.mockResolvedValue({ response: 2 });
    const { handle, window } = await installTray(BUILDING);
    await handle.requestQuit();
    expect(fakes.app.quit).not.toHaveBeenCalled();
    expect(fakes.monitor.pauseAll).not.toHaveBeenCalled();
    expect(window.hide).not.toHaveBeenCalled();
    handle.dispose();
  });

  it("quits at once, with no question, when nothing is building", async () => {
    const { handle } = await installTray(IDLE);
    await handle.requestQuit();
    expect(fakes.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(fakes.app.quit).toHaveBeenCalledTimes(1);
    handle.dispose();
  });

  it("hides the window to the tray on close until a quit has been requested", async () => {
    const { handle, window } = await installTray(IDLE);
    const preventDefault = vi.fn();
    window.handlers.close({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(window.hide).toHaveBeenCalledTimes(1);
    handle.dispose();
  });
});
