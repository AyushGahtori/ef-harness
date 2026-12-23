import type { KeyInput } from "../shell/shortcuts.js";
import { LiveSurfaceMounter, type LiveSurfaceShell } from "./live-surfaces.js";
import { preserveSlotSelector, shouldRepaint } from "./paint-plan.js";

export interface ComposerAttachmentDraft {
  readonly fileName: string;
  readonly mimeType?: string;
  readonly base64Data: string;
}

export interface ProductPageShell extends LiveSurfaceShell {
  renderHtml(): string;
  daemon: LiveSurfaceShell["daemon"];
  saveProviderKey(provider: string, rawKey: string): void;
  sendComposer(text: string, attachments?: readonly ComposerAttachmentDraft[]): boolean;
  noteProviderKeySave(body: unknown): void;
  noteActionReply?(requestId: number, body: unknown): void;
  noteChatSend(body: unknown): void;
  noteUpdateStatus(status: { phase?: unknown; behind?: unknown; message?: unknown }): void;
  notePlanRpcResult?(method: string, body: unknown): void;
  applyKey(input: KeyInput): boolean;
  activate(command: string): void;
  noteDiscoveryRpcResult?(method: string, body: unknown): void;
  answerDiscoveryFreeText?(questionId: string, freeText: string, optionsVersion?: number): boolean;
  overrideChosenForYou?(criterionId: string, customValue?: string): boolean;
  openProjectWorkspace?(workspaceDir: string): boolean;
  createProjectWorkspace?(workspaceDir: string, title: string): boolean;
  setDiscoveryFreeText?(text: string): void;
  setOverrideDraft?(text: string): void;
  setProjectWorkspaceDraft?(text: string): void;
  setProjectTitleDraft?(text: string): void;
}

export interface ProductPageLive {
  sentMethods: readonly string[];
  snapshotApplied: boolean;
  subscribeStatus: string;
  onRpcResult: ((method: string, body: unknown, id?: number) => void) | null;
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
  let draftFreeText = "";
  let lastQuestionId = "";
  let draftProjectWorkspace = "";
  let draftProjectTitle = "";
  let draftOverride = "";
  let draftAttachments: ComposerAttachmentDraft[] = [];
  let composerFocused = false;
  let selectionStart = 0;
  let selectionEnd = 0;
  let lastHtml = "";
  const liveSurfaces = new LiveSurfaceMounter(shell);

  const paint = (): void => {
    const nextHtml = shell.renderHtml();
    // A repaint that produces identical markup must not touch the DOM: every board event used to
    // rebuild the whole document, which dropped focus, scroll position, and any canvas mounted
    // inside it. When the markup *does* change, live surfaces marked `data-preserve-keep` are
    // carried over into their `data-preserve-slot` so their DOM identity and internal state survive.
    if (shouldRepaint(lastHtml, nextHtml)) {
      const canPreserve = typeof root.querySelectorAll === "function";
      const existingEmbedDashboard =
        canPreserve && typeof root.querySelector === "function"
          ? root.querySelector<HTMLElement>('[data-preserve-keep="ef-unified-dashboard"]')
          : null;
      const nextIsEmbedDashboard =
        nextHtml.includes('data-embed="true"') && nextHtml.includes('data-preserve-slot="ef-unified-dashboard"');

      if (existingEmbedDashboard !== null && nextIsEmbedDashboard) {
        // Unified EF Center is already mounted as a live React root inside `#single-app-shell`.
        // Never rewrite `root.innerHTML` for embed updates (such as `data-revision` heartbeats or 5s
        // project-summary polls): detaching and re-attaching the preserved subtree resets every
        // scroll container back to top and causes a visible flicker across every tab.
        lastHtml = nextHtml;
        syncEmbedShellAttributes(root, nextHtml);
      } else {
        lastHtml = nextHtml;
        const thinkingScroll = captureThinkingScroll(root);
        const preserved = new Map<string, HTMLElement>();
        const preservedScrolls = new Map<HTMLElement, { readonly top: number; readonly left: number }>();
        // A minimal host (tests, older shells) may only implement `innerHTML`.
        if (canPreserve) {
          for (const node of root.querySelectorAll<HTMLElement>("[data-preserve-keep]")) {
            const key = node.dataset.preserveKeep ?? "";
            if (key.length > 0) {
              preserved.set(key, node);
              captureDescendantScrolls(node, preservedScrolls);
            }
          }
        }
        root.innerHTML = nextHtml;
        restoreThinkingScroll(root, thinkingScroll);
        if (canPreserve) {
          for (const [key, node] of preserved) {
            const slot = root.querySelector<HTMLElement>(preserveSlotSelector(key));
            if (slot !== null && slot !== node) slot.replaceWith(node);
          }
          restoreDescendantScrolls(preservedScrolls);
        }
      }
    }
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
    if (
      composer instanceof HTMLInputElement ||
      (typeof HTMLTextAreaElement !== "undefined" && composer instanceof HTMLTextAreaElement)
    ) {
      if (composer.value !== draftMessage) composer.value = draftMessage;
      if (typeof HTMLTextAreaElement !== "undefined" && composer instanceof HTMLTextAreaElement) {
        composer.style.height = "auto";
        composer.style.height = `${String(Math.min(180, Math.max(54, composer.scrollHeight)))}px`;
      }
      const start = Math.min(selectionStart, composer.value.length);
      const end = Math.min(selectionEnd, composer.value.length);
      if (composerFocused) {
        composer.focus();
        composer.setSelectionRange(start, end);
      }
    }
    const freeTextInput = root.querySelector("#discovery-freetext-input");
    if (freeTextInput instanceof HTMLInputElement) {
      const qId = freeTextInput.dataset.questionId ?? "";
      if (qId !== lastQuestionId) {
        lastQuestionId = qId;
        draftFreeText = "";
      }
      freeTextInput.value = draftFreeText;
    }
    const workspaceInput = root.querySelector("#project-workspace-input");
    if (workspaceInput instanceof HTMLInputElement) workspaceInput.value = draftProjectWorkspace;
    const titleInput = root.querySelector("#project-title-input");
    if (titleInput instanceof HTMLInputElement) titleInput.value = draftProjectTitle;
    const overrideInput = root.querySelector("#discovery-override-input");
    if (overrideInput instanceof HTMLInputElement) overrideInput.value = draftOverride;

    const send = root.querySelector('[data-command="send-composer"]');
    if (send instanceof HTMLButtonElement) send.disabled = draftMessage.trim().length === 0;
    liveSurfaces.mountInto(root);
  };

  const sendDraft = (): void => {
    const text = draftMessage;
    if (text.trim().length === 0) return;
    const attachments = draftAttachments;
    draftMessage = "";
    draftAttachments = [];
    selectionStart = 0;
    selectionEnd = 0;
    composerFocused = true;
    if (!shell.sendComposer(text, attachments)) {
      draftMessage = text;
      draftAttachments = attachments;
    }
    paint();
  };

  const submitFreeText = (): void => {
    const busyCard = root.querySelector('[data-component="question-card"][data-busy="true"]');
    if (busyCard) return;
    const input = root.querySelector("#discovery-freetext-input");
    if (input instanceof HTMLInputElement && input.disabled) return;
    const questionId = input instanceof HTMLInputElement ? input.dataset.questionId ?? "" : "";
    const rawVersion = input instanceof HTMLInputElement ? input.dataset.optionsVersion ?? "" : "";
    const optionsVersion = /^\d+$/.test(rawVersion) ? Number(rawVersion) : undefined;
    const text = draftFreeText.trim();
    if (!questionId || text.length === 0) return;
    if (shell.answerDiscoveryFreeText) {
      if (shell.answerDiscoveryFreeText(questionId, text, optionsVersion)) {
        draftFreeText = "";
      }
    } else {
      shell.setDiscoveryFreeText?.(text);
      shell.activate("discovery-submit-freetext");
      draftFreeText = "";
    }
    paint();
  };

  const submitOverride = (criterionId: string): void => {
    if (!criterionId) return;
    const text = draftOverride.trim();
    if (shell.overrideChosenForYou) {
      if (shell.overrideChosenForYou(criterionId, text)) {
        draftOverride = "";
      }
    } else {
      shell.setOverrideDraft?.(text);
      shell.activate(`discovery-override-submit:${encodeURIComponent(criterionId)}`);
      draftOverride = "";
    }
    paint();
  };

  let paintScheduled = false;
  const schedulePaint = (): void => {
    if (typeof requestAnimationFrame !== "function") {
      paint();
      return;
    }
    if (paintScheduled) return;
    paintScheduled = true;
    requestAnimationFrame(() => {
      paintScheduled = false;
      paint();
    });
  };
  shell.daemon.subscribe(schedulePaint);
  live.onRpcResult = (method, body, id) => {
    if (id !== undefined) shell.noteActionReply?.(id, body);
    if (method === "projects.summary") {
      liveSurfaces.handleProjectsSummary(body);
      return;
    }
    if (method === "connections.saveKey") {
      shell.noteProviderKeySave(body);
      liveSurfaces.handleConnectionsRpcResult(method, body, id);
      const record = body && typeof body === "object" ? (body as { outcome?: unknown }) : {};
      if (record.outcome === "saved") draftKey = "";
      paint();
      return;
    }
    if (method.startsWith("connections.") && method !== "connections.runtimeProbe") {
      liveSurfaces.handleConnectionsRpcResult(method, body, id);
      return;
    }
    if (method === "chat.send") {
      shell.noteChatSend(body);
      paint();
      return;
    }
    if (method.startsWith("plan.") || method.startsWith("build.") || method === "activity.since" || method === "budget.status" || method === "connections.runtimeProbe") {
      shell.notePlanRpcResult?.(method, body);
      paint();
      return;
    }
    if (method.startsWith("canvas.")) {
      liveSurfaces.handleCanvasRpcResult(method, body, id);
      return;
    }
    if (
      method === "snapshot.get" ||
      method === "project.open" ||
      method === "project.create" ||
      method === "project.resetSession" ||
      method.startsWith("discovery.")
    ) {
      shell.noteDiscoveryRpcResult?.(method, body);
      paint();
    }
  };
  options.update?.onStatus?.((status) => {
    shell.noteUpdateStatus(status);
    paint();
  });
  root.addEventListener("input", (event) => {
    const target = event.target;
    const isTextarea = typeof HTMLTextAreaElement !== "undefined" && target instanceof HTMLTextAreaElement;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || isTextarea)) return;
    if (target instanceof HTMLInputElement && target.id === "provider-api-key") draftKey = target.value;
    if (target instanceof HTMLSelectElement && target.id === "provider-select") draftProvider = target.value;
    if ((target instanceof HTMLInputElement || isTextarea) && target.id === "composer-input") {
      draftMessage = target.value;
      composerFocused = true;
      selectionStart = target.selectionStart ?? target.value.length;
      selectionEnd = target.selectionEnd ?? selectionStart;
      if (isTextarea) {
        target.style.height = "auto";
        target.style.height = `${String(Math.min(180, Math.max(54, target.scrollHeight)))}px`;
      }
      const send = root.querySelector('[data-command="send-composer"]');
      if (send instanceof HTMLButtonElement) send.disabled = draftMessage.trim().length === 0;
    }
    if (target instanceof HTMLInputElement && target.id === "discovery-freetext-input") {
      draftFreeText = target.value;
      shell.setDiscoveryFreeText?.(target.value);
    }
    if (target instanceof HTMLInputElement && target.id === "project-workspace-input") {
      draftProjectWorkspace = target.value;
      shell.setProjectWorkspaceDraft?.(target.value);
    }
    if (target instanceof HTMLInputElement && target.id === "project-title-input") {
      draftProjectTitle = target.value;
      shell.setProjectTitleDraft?.(target.value);
    }
    if (target instanceof HTMLInputElement && target.id === "discovery-override-input") {
      draftOverride = target.value;
      shell.setOverrideDraft?.(target.value);
    }
  });
  root.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.id !== "composer-attachment-input") return;
    const files = target.files;
    if (!files || files.length === 0) {
      draftAttachments = [];
      return;
    }
    void Promise.all(
      Array.from(files).slice(0, 10).map(async (file) => {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let i = 0; i < bytes.byteLength; i += 1) {
          binary += String.fromCharCode(bytes[i] ?? 0);
        }
        return {
          fileName: file.name,
          ...(file.type ? { mimeType: file.type } : {}),
          base64Data: btoa(binary),
        };
      }),
    ).then((loaded) => {
      draftAttachments = loaded;
    });
  });
  root.addEventListener("focusin", (event) => {
    const target = event.target;
    const isTextarea = typeof HTMLTextAreaElement !== "undefined" && target instanceof HTMLTextAreaElement;
    if ((target instanceof HTMLInputElement || isTextarea) && target.id === "composer-input") composerFocused = true;
  });
  root.addEventListener("focusout", (event) => {
    const target = event.target;
    const isTextarea = typeof HTMLTextAreaElement !== "undefined" && target instanceof HTMLTextAreaElement;
    if ((target instanceof HTMLInputElement || isTextarea) && target.id === "composer-input") composerFocused = false;
  });
  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const zone = form.dataset.zone;
    if (
      zone === "composer" ||
      zone === "discovery-card-form" ||
      zone === "project-picker-form" ||
      zone === "discovery-override-form"
    ) {
      event.preventDefault();
    }
  });
  root.addEventListener("click", (click) => {
    // The React dashboard runs its own buttons. Running their `data-command` here as well would skip the "are you
    // sure" step. The path is read, not the target: React may already have replaced the pressed button.
    const inDashboard = click.composedPath?.().some((node) => node instanceof Element && node.hasAttribute("data-ef-dashboard"));
    if (inDashboard) {
      paint();
      return;
    }
    const target = click.target instanceof Element ? click.target : click.target instanceof Node ? click.target.parentElement : null;
    if (!(target instanceof Element)) return;
    const actionTarget = target.closest("[data-command]");
    if (actionTarget instanceof HTMLButtonElement && actionTarget.disabled) return;
    const command = actionTarget?.getAttribute("data-command");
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
    if (command === "preview-point-to-fix") {
      liveSurfaces.togglePointToFix();
      return;
    }
    if (command === "discovery-submit-freetext") {
      submitFreeText();
      return;
    }
    if (command === "project-open") {
      const workspaceDir = draftProjectWorkspace.trim();
      if (shell.openProjectWorkspace) {
        if (shell.openProjectWorkspace(workspaceDir)) draftProjectWorkspace = "";
      } else {
        shell.setProjectWorkspaceDraft?.(workspaceDir);
        shell.activate("project-open");
        draftProjectWorkspace = "";
      }
      paint();
      return;
    }
    if (command === "project-create") {
      const workspaceDir = draftProjectWorkspace.trim();
      const title =
        draftProjectTitle.trim() ||
        workspaceDir.split(/[\\/]/).filter((part) => part.length > 0).pop() ||
        "Untitled Project";
      if (shell.createProjectWorkspace) {
        if (shell.createProjectWorkspace(workspaceDir, title)) {
          draftProjectWorkspace = "";
          draftProjectTitle = "";
        }
      } else {
        shell.setProjectWorkspaceDraft?.(workspaceDir);
        shell.setProjectTitleDraft?.(title);
        shell.activate("project-create");
        draftProjectWorkspace = "";
        draftProjectTitle = "";
      }
      paint();
      return;
    }
    if (command.startsWith("discovery-override-submit:")) {
      const rawCriterion = command.slice("discovery-override-submit:".length);
      let criterionId = rawCriterion;
      try {
        criterionId = decodeURIComponent(rawCriterion);
      } catch {
        criterionId = rawCriterion;
      }
      submitOverride(criterionId);
      return;
    }
    if (command === "session-clear") {
      // It removes the plan, the answers and the chat of this project, so one stray press must not do it.
      if (!window.confirm("Clear this session? The plan, your answers and the chat of this project are removed. A copy is kept. Your own files stay.")) return;
      draftMessage = "";
      draftOverride = "";
      draftProjectWorkspace = "";
      draftProjectTitle = "";
    }
    if (command.startsWith("discovery-override:") || command === "discovery-override-cancel") {
      draftOverride = "";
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
      (event.target instanceof HTMLInputElement ||
        (typeof HTMLTextAreaElement !== "undefined" && event.target instanceof HTMLTextAreaElement))
    ) {
      if (event.target.id === "composer-input") {
        event.preventDefault();
        sendDraft();
        return;
      }
      if (event.target instanceof HTMLInputElement && event.target.id === "discovery-freetext-input") {
        event.preventDefault();
        submitFreeText();
        return;
      }
      if (event.target instanceof HTMLInputElement && event.target.id === "discovery-override-input") {
        const form = event.target.closest("form");
        const criterionId = form instanceof HTMLFormElement ? form.dataset.criterionId ?? "" : "";
        if (criterionId) {
          event.preventDefault();
          submitOverride(criterionId);
          return;
        }
      }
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

function captureThinkingScroll(root: ParentNode): Map<string, { readonly top: number; readonly pin: boolean }> {
  const saved = new Map<string, { readonly top: number; readonly pin: boolean }>();
  if (typeof root.querySelectorAll !== "function") return saved;
  for (const node of root.querySelectorAll<HTMLElement>("[data-role='thinking-prose']")) {
    const id = node.dataset.callId ?? "";
    if (id.length === 0) continue;
    const pin = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
    saved.set(id, { top: node.scrollTop, pin });
  }
  return saved;
}

function restoreThinkingScroll(
  root: ParentNode,
  saved: ReadonlyMap<string, { readonly top: number; readonly pin: boolean }>,
): void {
  if (typeof root.querySelectorAll !== "function") return;
  for (const node of root.querySelectorAll<HTMLElement>("[data-role='thinking-prose']")) {
    const id = node.dataset.callId ?? "";
    const previous = saved.get(id);
    if (!previous || previous.pin) node.scrollTop = node.scrollHeight;
    else node.scrollTop = previous.top;
  }
}

function readAttr(html: string, name: string): string | null {
  const match = new RegExp(`${name}="([^"]*)"`).exec(html);
  return match?.[1] ?? null;
}

function syncEmbedShellAttributes(root: ParentNode, nextHtml: string): void {
  const shellEl = root.querySelector<HTMLElement>("#single-app-shell");
  if (!shellEl) return;
  for (const attr of ["data-phase", "data-revision", "data-connection", "data-project", "data-tab"]) {
    const val = readAttr(nextHtml, attr);
    if (val !== null && shellEl.getAttribute(attr) !== val) {
      shellEl.setAttribute(attr, val);
    }
  }
}

function captureDescendantScrolls(
  container: HTMLElement,
  out: Map<HTMLElement, { readonly top: number; readonly left: number }>,
): void {
  if (container.scrollTop > 0 || container.scrollLeft > 0) {
    out.set(container, { top: container.scrollTop, left: container.scrollLeft });
  }
  if (typeof container.querySelectorAll !== "function") return;
  for (const el of container.querySelectorAll<HTMLElement>("*")) {
    if (el.scrollTop > 0 || el.scrollLeft > 0) {
      out.set(el, { top: el.scrollTop, left: el.scrollLeft });
    }
  }
}

function restoreDescendantScrolls(
  saved: ReadonlyMap<HTMLElement, { readonly top: number; readonly left: number }>,
): void {
  for (const [el, pos] of saved) {
    if (el.scrollTop !== pos.top) el.scrollTop = pos.top;
    if (el.scrollLeft !== pos.left) el.scrollLeft = pos.left;
  }
}
