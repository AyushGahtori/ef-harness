// Reads pages of the app one by one over the debugging port. Used after a restart: Playwright's connectOverCDP attaches
// to every page at once and waits for all of them, and after a restart it did not finish on GitHub's Windows machine
// although the window was there. Asking one page at a time works without that, and names a page that does not answer.
export async function targets(port) {
  const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`, { signal: AbortSignal.timeout(5000) });
  return (await response.json()).filter((item) => item.type === "page" && item.webSocketDebuggerUrl);
}

export function evaluate(target, fn, ms = 10_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const done = (error, value) => {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => done(new Error(`the page ${name(target)} did not answer within ${String(ms / 1000)} s`)), ms);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `(${String(fn)})()`, returnByValue: true } }));
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== 1) return;
      if (message.error || message.result.exceptionDetails) done(new Error(`the page ${name(target)} could not be read`));
      else done(undefined, message.result.result.value);
    };
    socket.onerror = () => done(new Error(`no connection to the page ${name(target)}`));
  });
}

/** A page's address without anything that names this computer or the person: the file and the tab. */
export function name(target) {
  const [address, query = ""] = String(target.url).split("?");
  const tab = new URLSearchParams(query).get("tab");
  return `${address.split("/").pop() || "(empty)"}${tab ? ` tab=${tab}` : ""}`;
}

export const bodyText = () => document.body?.innerText ?? "";
