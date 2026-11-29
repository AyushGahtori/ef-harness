import type { KeyInput } from "../shell/shortcuts.js";

export interface ProductPageShell {
  renderHtml(): string;
  daemon: { subscribe(listener: () => void): () => void };
  saveProviderKey(provider: string, rawKey: string): void;
  sendComposer(text: string): boolean;
  noteProviderKeySave(body: unknown): void;
  noteChatSend(body: unknown): void;
  noteUpdateStatus(status: { phase?: unknown; behind?: unknown; message?: unknown }): void;
  applyKey(input: KeyInput): boolean;
  activate(command: string): void;
}

export interface ProductPageLive {
  sentMethods: readonly string[];
  snapshotApplied: boolean;
  subscribeStatus: string;
  onRpcResult: ((method: string, body: unknown) => void) | null;
}

export interface ProductPageUpdate {
  apply?: () => void;
  onStatus?: (callback: (status: { phase?: unknown; behind?: unknown; message?: unknown }) => void) => void;
}

export function bindProductPage(
  root: HTMLElement,
  options: { shell: ProductPageShell; live: ProductPageLive; update: ProductPageUpdate | null },
): () => void {
  const shell = options.shell;
  const live = options.live;
  let draftKey = "";
  let draftProvider = "deepseek";
  let draftMessage = "";
  let composerFocused = false;
  let selectionStart = 0;
  let selectionEnd = 0;

  const paint = (): void => {
    root.innerHTML = shell.renderHtml();
    const mounted = root.querySelector("#single-app-shell");
    if (mounted instanceof HTMLElement) {
      mounted.dataset.bridge = "live";
      mounted.dataset.rpcSent = live.sentMethods.join(" ");
      mounted.dataset.snapshot = live.snapshotApplied ? "ok" : "pending";
      mounted.dataset.subscribe = live.subscribeStatus;
    }
    const field = root.querySelector("#provider-api-key");
    if (field instanceof HTMLInputElement) field.value = draftKey;
    const select = root.querySelector("#provider-select");
    if (select instanceof HTMLSelectElement) select.value = draftProvider;
    const composer = root.querySelector("#composer-input");
    if (composer instanceof HTMLInputElement) {
      if (composer.value !== draftMessage) composer.value = draftMessage;
      const start = Math.min(selectionStart, composer.value.length);
      const end = Math.min(selectionEnd, composer.value.length);
      if (composerFocused) {
        composer.focus();
        composer.setSelectionRange(start, end);
      }
    }
    const send = root.querySelector('[data-command="send-composer"]');
    if (send instanceof HTMLButtonElement) send.disabled = draftMessage.trim().length === 0;
  };

  const sendDraft = (): void => {
    const text = draftMessage;
    if (text.trim().length === 0) return;
    draftMessage = "";
    selectionStart = 0;
    selectionEnd = 0;
    composerFocused = true;
    if (!shell.sendComposer(text)) draftMessage = text;
    paint();
  };

  shell.daemon.subscribe(paint);
  live.onRpcResult = (method, body) => {
    if (method === "connections.saveKey") {
      shell.noteProviderKeySave(body);
      const record = body && typeof body === "object" ? (body as { outcome?: unknown }) : {};
      if (record.outcome === "saved") draftKey = "";
      paint();
      return;
    }
    if (method === "chat.send") {
      shell.noteChatSend(body);
      paint();
    }
  };
  options.update?.onStatus?.((status) => {
    shell.noteUpdateStatus(status);
    paint();
  });
  root.addEventListener("input", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === "provider-api-key") draftKey = target.value;
    if (target instanceof HTMLSelectElement && target.id === "provider-select") draftProvider = target.value;
    if (target instanceof HTMLInputElement && target.id === "composer-input") {
      draftMessage = target.value;
      composerFocused = true;
      selectionStart = target.selectionStart ?? target.value.length;
      selectionEnd = target.selectionEnd ?? selectionStart;
      const send = root.querySelector('[data-command="send-composer"]');
      if (send instanceof HTMLButtonElement) send.disabled = draftMessage.trim().length === 0;
    }
  });
  root.addEventListener("focusin", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === "composer-input") composerFocused = true;
  });
  root.addEventListener("focusout", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === "composer-input") composerFocused = false;
  });
  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.dataset.zone !== "composer") return;
    event.preventDefault();
  });
  root.addEventListener("click", (click) => {
    const target = click.target instanceof Element ? click.target : click.target instanceof Node ? click.target.parentElement : null;
    if (!(target instanceof Element)) return;
    const command = target.closest("[data-command]")?.getAttribute("data-command");
    if (!command) return;
    if (command === "save-provider-key") {
      shell.saveProviderKey(draftProvider, draftKey);
      paint();
      return;
    }
    if (command === "apply-update") {
      options.update?.apply?.();
      shell.noteUpdateStatus({ phase: "updating", message: "Updating..." });
      paint();
      return;
    }
    if (command === "send-composer") {
      sendDraft();
      return;
    }
    shell.activate(command);
    paint();
  });
  window.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.target instanceof HTMLInputElement &&
      event.target.id === "composer-input"
    ) {
      event.preventDefault();
      sendDraft();
      return;
    }
    const handled = shell.applyKey({
      key: event.key,
      ctrl: event.ctrlKey,
      shift: event.shiftKey,
      alt: event.altKey,
      meta: event.metaKey,
    });
    if (!handled) return;
    event.preventDefault();
    paint();
  });
  return paint;
}
