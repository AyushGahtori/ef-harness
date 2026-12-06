/* eslint-disable @typescript-eslint/no-require-imports -- Electron main/preload run as CommonJS */
// S4 probe: can an Electron shell embed the stock OpenCode web UI in a WebContentsView next to its own renderer?
// Runs under the repo's pinned Electron (apps/desktop devDependency). Config comes from env, results are written
// as JSON to EF_S4_OUT. Isolated: a throwaway userData dir, never the real app's profile.
const { app, BrowserWindow, WebContentsView, MessageChannelMain, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const out = process.env.EF_S4_OUT;
const url = process.env.EF_S4_URL;
const user = "opencode";
const password = process.env.EF_S4_PASSWORD;
const shotDir = process.env.EF_S4_SHOTS;
app.setPath("userData", process.env.EF_S4_USERDATA);

const result = { electron: process.versions.electron, chrome: process.versions.chrome, steps: {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const progress = (m) => {
  try {
    fs.appendFileSync(out + ".progress", `${m}\n`);
  } catch {}
};
const within = (label, promise, ms = 15000) =>
  Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(`${label} did not settle in ${ms}ms`);
    }),
  ]);
const finish = (code) => {
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  app.exit(code);
  setTimeout(() => process.exit(code), 1500);
};

app.whenReady().then(async () => {
  progress("ready");
  try {
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: true,
      webPreferences: { sandbox: true, backgroundThrottling: false },
    });
    // The app's own chrome (stand-in for the harness renderer): a plain page in the window itself.
    await win.loadURL(
      "data:text/html,<title>EF Harness shell</title><body style='margin:0'><div id=ef>EF Harness chrome</div></body>",
    );

    // The OpenCode UI lives in its OWN session partition, so a credential injected for it cannot leak to the shell.
    const ocSession = session.fromPartition("persist:ef-opencode-spike");
    const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
    const seen = { withAuth: 0, total: 0 };
    ocSession.webRequest.onBeforeSendHeaders({ urls: [`${url}/*`] }, (details, callback) => {
      seen.total += 1;
      seen.withAuth += 1;
      callback({ requestHeaders: { ...details.requestHeaders, Authorization: authorization } });
    });

    const view = new WebContentsView({
      webPreferences: {
        session: ocSession,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
        preload: path.join(__dirname, "preload.cjs"),
      },
    });
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 40, width: 1280, height: 760 });
    const loadErrors = [];
    view.webContents.on("did-fail-load", (_event, code, description, failedUrl) =>
      loadErrors.push({ code, description, failedUrl }),
    );
    const consoleMessages = [];
    view.webContents.on("console-message", (event) => {
      const level = event.level ?? event.details?.level;
      if (level === "error" || level === 3)
        consoleMessages.push(String(event.message ?? "").slice(0, 200));
    });

    const started = Date.now();
    progress("loading " + url);
    // The OpenCode SPA keeps an SSE stream (/api/event) open, so did-finish-load may never fire and the loadURL
    // promise may never settle: wait for dom-ready instead, and swallow the promise.
    const domReady = new Promise((resolve) => view.webContents.once("dom-ready", resolve));
    let finishLoadFired = false;
    view.webContents.once("did-finish-load", () => {
      finishLoadFired = true;
    });
    view.webContents.loadURL(url).catch(() => {});
    await Promise.race([
      domReady,
      sleep(30000).then(() => {
        throw new Error("dom-ready did not fire in 30s");
      }),
    ]);
    progress("dom-ready");
    result.steps.load = {
      ms: Date.now() - started,
      title: view.webContents.getTitle(),
      url: view.webContents.getURL(),
      loadErrors,
    };

    // Give the SPA time to boot, then read the DOM like a user would see it.
    await sleep(6000);
    progress("before dom read");
    const dom = await within(
      "dom read",
      view.webContents.executeJavaScript(
        "({ bodyText: document.body.innerText.slice(0, 400), rootChildren: document.body.children.length, hasRoot: !!document.getElementById('root'), title: document.title })",
      ),
    );
    progress("after dom read");
    result.steps.dom = { ...dom, finishLoadFired };
    result.steps.auth = { requestsWithInjectedAuth: seen.withAuth, requestsTotal: seen.total };

    // Our preload + a MessagePort (the "pipe port") reach the embedded stock page.
    const { port1, port2 } = new MessageChannelMain();
    const portReply = new Promise((resolve) =>
      port1.once("message", (event) => resolve(event.data)),
    );
    port1.start();
    view.webContents.postMessage("ef-port", null, [port2]);
    port1.postMessage({ ping: 1 });
    const reply = await within("port echo", portReply, 8000).catch((error) => ({
      error: String(error),
    }));
    const exposed = await within(
      "preload api",
      view.webContents.executeJavaScript(
        "typeof window.efSpike === 'object' ? window.efSpike.received() : null",
      ),
    );
    result.steps.preload = {
      exposedToStockPage: exposed !== null,
      portEcho: reply,
      receivedInPreload: exposed,
    };
    progress("after port");

    // The shell must stay independent of the embedded content.
    const shellText = await within(
      "shell read",
      win.webContents.executeJavaScript("document.getElementById('ef')?.textContent"),
    );
    progress("after shell read");
    result.steps.shellIntact = shellText === "EF Harness chrome";

    // Resizing the window + bounds update keeps the embedded view laid out.
    win.setSize(1000, 700);
    view.setBounds({ x: 0, y: 40, width: 1000, height: 660 });
    await sleep(500);
    result.steps.resize = view.getBounds();

    // Screenshot of the embedded view (offscreen capture works with show:false).
    if (shotDir) {
      fs.mkdirSync(shotDir, { recursive: true });
      progress("before capture");
      const image = await within("capturePage", view.webContents.capturePage());
      const file = path.join(shotDir, "s4-opencode-embedded.png");
      fs.writeFileSync(file, image.toPNG());
      const size = image.getSize();
      result.steps.screenshot = {
        file: path.basename(file),
        width: size.width,
        height: size.height,
        bytes: image.toPNG().length,
      };
    }

    // Credentials stay inside the partition: the shell's own session does not carry the injected header.
    result.steps.partitionIsolation = {
      defaultSessionSameAsOpenCode: session.defaultSession === ocSession,
      shellPartition: win.webContents.session.storagePath ?? "memory/default",
    };
    result.consoleErrors = consoleMessages.slice(0, 10);
    finish(0);
  } catch (error) {
    result.error = String(error?.stack ?? error);
    finish(1);
  }
});
