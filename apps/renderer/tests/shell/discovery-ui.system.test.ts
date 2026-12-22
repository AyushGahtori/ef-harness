import { describe, expect, it } from "vitest";
import { bindProductPage } from "../../src/app/bind-page.js";
import { auditShellHtml, parseShellHtml, seriousOrCritical } from "../../src/shell/audit.js";
import { createDaemonSnapshot, emptyDiscoverySection } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type {
  DaemonEvent,
  DiscoveryQuestionCard,
  DiscoveryReadiness,
  DiscoverySnapshotSection,
  ModelRoutingSnapshotSection,
  ProjectSnapshotInfo,
} from "../../src/shell/types.js";

function buttonTag(html: string, label: string): string {
  const tags = html.match(/<button\b[^>]*>/g) ?? [];
  return tags.find((tag) => tag.includes(`aria-label="${label}"`)) ?? "";
}

function inputTag(html: string, id: string): string {
  const tags = html.match(/<(?:input|textarea)\b[^>]*>/g) ?? [];
  return tags.find((tag) => tag.includes(`id="${id}"`)) ?? "";
}

function sampleCard(overrides: Partial<DiscoveryQuestionCard> = {}): DiscoveryQuestionCard {
  return {
    batchId: "batch-horse-1",
    cursor: 0,
    status: "open",
    questions: [
      {
        decisionId: "dec-auth",
        questionId: "q-auth",
        criterionId: "auth.mode",
        text: "How should horse owners sign in to Horse Tinder?",
        whyAsking: "Determines whether accounts or guest sessions are stored locally.",
        status: "open",
        options: [
          { id: "opt-guest", label: "Local guest profile", recommended: true },
          { id: "opt-magic", label: "Email magic link", recommended: false },
        ],
        optionsVersion: 3,
        mustAsk: true,
      },
      {
        decisionId: "dec-media",
        questionId: "q-media",
        criterionId: "media.upload",
        text: "How should horse photos be added?",
        whyAsking: "Needed for profile cards for Buttercup and Duke.",
        status: "open",
        options: [
          { id: "opt-picker", label: "Browser file picker", recommended: true },
          { id: "opt-url", label: "Image URL only", recommended: false },
        ],
        optionsVersion: 2,
      },
    ],
    ...overrides,
  };
}

function sampleReadiness(overrides: Partial<DiscoveryReadiness> = {}): DiscoveryReadiness {
  return {
    known: {
      settledTotal: 4,
      activeDenominator: 8,
      explicitCount: 2,
      derivedCount: 0,
      delegatedCount: 2,
      defaultedCount: 0,
      observedCount: 0,
      deferredCount: 0,
      openMustAsk: 1,
      openStandard: 1,
      partial: 0,
      missing: 2,
      conflict: 0,
      pendingVerification: 0,
      blockingCount: 2,
    },
    canStart: {
      ready: false,
      disposition: "active",
      headline: "2 open items remain before planning can begin.",
      blockers: [
        {
          decisionId: "dec-auth",
          criterionId: "auth.mode",
          label: "Sign-in mode",
          kind: "must_ask",
        },
      ],
    },
    ...overrides,
  };
}

function sampleDiscovery(overrides: Partial<DiscoverySnapshotSection> = {}): DiscoverySnapshotSection {
  return {
    ...emptyDiscoverySection(),
    phase: "discovering",
    readiness: sampleReadiness(),
    currentCard: sampleCard(),
    chosenForYou: [
      {
        criterionId: "stack.framework",
        criterionLabel: "Web stack",
        decisionId: "dec-stack",
        basis: "delegated",
        value: "Single-page HTML + TypeScript",
        rationale: "User asked for a simple website openable in a browser.",
        limits: ["Browser-only static bundle"],
      },
      {
        criterionId: "storage.local",
        criterionLabel: "Local storage",
        decisionId: "dec-storage",
        basis: "delegated",
        value: "Browser localStorage",
        rationale: "User delegated local storage choice.",
      },
    ],
    ...overrides,
  };
}

function sampleProjectInfo(): ProjectSnapshotInfo {
  return {
    projectId: "proj-horse",
    workItemId: "wi-horse",
    workspaceDir: "C:\\workspaces\\horse-tinder",
    title: "Horse Tinder",
    phase: "discovering",
    turnCount: 2,
    hasActiveCard: true,
  };
}

function sampleModels(): ModelRoutingSnapshotSection {
  return {
    activeProvider: "deepseek",
    configured: true,
    roles: {
      discoveryPrimary: "deepseek-flash",
      discoveryStrongerReviewer: "deepseek-flash",
      planner: "deepseek-flash",
      worker: "deepseek-flash",
    },
    spentMicroUsd: 250_000,
    reservedMicroUsd: 0,
    capMicroUsd: 10_000_000,
  };
}

describe("discovery and question card shell UI", () => {
  it("renders QuestionCard, readiness meter, project bar, live spend, and collapsible Chosen for you from snapshot and live events", () => {
    const { shell, client, clock } = createConnectedShell({
      snapshot: createDaemonSnapshot({ run: "idle" }),
    });

    shell.applySnapshotSections({
      project: sampleProjectInfo(),
      discovery: sampleDiscovery(),
      models: sampleModels(),
    });

    let html = shell.renderHtml();
    expect(html).toContain("Horse Tinder");
    expect(html).toContain("C:\\workspaces\\horse-tinder");
    expect(html).toContain("Phase: discovering");
    expect(html).toContain("Budget: $0.25 / $10 (deepseek)");
    expect(html).toContain("$0.25 / $10");
    expect(html).toContain("Known 50% (4/8)");
    expect(html).toContain("Can start: Blocked");
    expect(html).toContain("2 open items remain before planning can begin.");
    expect(html).toContain("[must_ask] Sign-in mode (auth.mode)");
    expect(html).toContain("How should horse owners sign in to Horse Tinder?");
    expect(html).toContain("Local guest profile (Recommended)");
    expect(html).toContain("Email magic link");
    expect(html).toContain('data-question-id="q-auth"');
    expect(html).toContain('data-options-version="3"');

    // Collapsible Chosen for you starts collapsed, expands on toggle
    expect(html).toContain("Chosen for you (2)");
    expect(html).toContain('id="chosen-for-you-list" hidden=""');
    shell.activate("toggle-chosen-for-you");
    html = shell.renderHtml();
    expect(html).not.toContain('id="chosen-for-you-list" hidden=""');
    expect(html).toContain("Web stack: Single-page HTML + TypeScript");
    expect(html).toContain("Local storage: Browser localStorage");
    expect(html).toContain("Limits: Browser-only static bundle");

    // Live discovery.* outbox events update card, readiness, and chosenForYou
    const updatedCard = sampleCard({
      batchId: "batch-horse-2",
      questions: [
        {
          decisionId: "dec-media",
          questionId: "q-media",
          criterionId: "media.upload",
          text: "How should horse photos be added?",
          whyAsking: "Needed for Buttercup and Duke.",
          status: "open",
          options: [{ id: "opt-picker", label: "Browser file picker", recommended: true }],
          optionsVersion: 4,
          rephrased: true,
        },
      ],
    });
    const updatedReadiness = sampleReadiness({
      known: {
        ...sampleReadiness().known,
        settledTotal: 8,
        activeDenominator: 8,
        blockingCount: 0,
        openMustAsk: 0,
        openStandard: 0,
      },
      canStart: {
        ready: true,
        disposition: "active",
        headline: "Ready to expand spec and plan.",
        blockers: [],
      },
    });
    const events: DaemonEvent[] = [
      {
        seq: 1,
        streamEpoch: "epoch-1",
        topic: "discovery",
        type: "discovery.card",
        payload: { workItemId: "wi-horse", card: updatedCard },
      },
      {
        seq: 2,
        streamEpoch: "epoch-1",
        topic: "discovery",
        type: "discovery.readiness",
        payload: { workItemId: "wi-horse", readiness: updatedReadiness },
      },
      {
        seq: 3,
        streamEpoch: "epoch-1",
        topic: "discovery",
        type: "discovery.chosenForYou",
        payload: {
          workItemId: "wi-horse",
          chosenForYou: [
            {
              criterionId: "stack.framework",
              criterionLabel: "Web stack",
              decisionId: "dec-stack",
              basis: "defaulted",
              value: "Vite + Vanilla TS",
              rationale: "Fastest local website setup.",
            },
          ],
        },
      },
    ];
    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: { stream_epoch: "epoch-1", events },
    });
    clock.flush(15);

    html = shell.renderHtml();
    expect(html).toContain("Known 100% (8/8)");
    expect(html).toContain("Can start: Planning in progress...");
    expect(html).toContain("Ready to expand spec and plan.");
    expect(html).toContain('data-question-id="q-media"');
    expect(html).toContain('data-options-version="4"');
    expect(html).toContain("Chosen for you (1)");
    expect(html).toContain("Web stack: Vite + Vanilla TS");

    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [
          {
            seq: 4,
            streamEpoch: "epoch-1",
            topic: "pipeline",
            type: "pipeline.plan_preview",
            payload: { projectId: "proj-horse", workItemId: "wi-horse", planId: "plan-1", taskCount: 4 },
          },
        ],
      },
    });
    clock.flush(15);
    expect(shell.renderHtml()).toContain("Can start: Ready");

    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [
          {
            seq: 5,
            streamEpoch: "epoch-1",
            topic: "pipeline",
            type: "pipeline.failed",
            payload: {
              projectId: "proj-horse",
              workItemId: "wi-horse",
              stage: "architecture",
              reason: "stage_error",
              message: "Architecture schema repair exhausted.",
              failurePacketPath: "C:/profile/logs/failures/packet.json",
            },
          },
        ],
      },
    });
    clock.flush(15);
    const failedHtml = shell.renderHtml();
    expect(failedHtml).toContain("Can start: Planning failed — Retry");
    expect(failedHtml).toContain("Retry planning");
    expect(failedHtml).toContain("Architecture schema repair exhausted.");
    expect(failedHtml).toContain("Diagnostic log: packet.json");
    expect(failedHtml).toContain("Copy diagnostics");
    shell.activate("plan-retry");
    expect(client.sent.some((msg) => "method" in msg && msg.method === "plan.retry")).toBe(true);
    shell.dispose();
  });

  it("dispatches discovery.answer on option pill click and free-text card submit", () => {
    const { shell, client } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: sampleDiscovery(),
      }),
    });

    shell.activate(`discovery-option:${encodeURIComponent("q-auth")}:3:${encodeURIComponent("opt-guest")}`);
    const optionRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "discovery.answer",
    ) as { method: string; params: Record<string, unknown> } | undefined;
    expect(optionRpc?.params).toEqual({
      workItemId: "wi-horse",
      questionId: "q-auth",
      optionsVersion: 3,
      selectedOptionIds: ["opt-guest"],
    });

    shell.setDiscoveryFreeText("Passkey or local nickname");
    shell.activate("discovery-submit-freetext");
    const answerRpcs = client.sent.filter(
      (msg) => "method" in msg && msg.method === "discovery.answer",
    ) as Array<{ method: string; params: Record<string, unknown> }>;
    expect(answerRpcs).toHaveLength(2);
    expect(answerRpcs[1]?.params).toEqual({
      workItemId: "wi-horse",
      questionId: "q-auth",
      optionsVersion: 3,
      freeText: "Passkey or local nickname",
    });
    expect(shell.viewModel().discoveryFreeText).toBe("");
    shell.dispose();
  });

  it("dispatches Accept all recommended, Autopilot, Skip/Defer, Rephrase, Override, and New/Open project RPCs", () => {
    const { shell, client } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: sampleDiscovery(),
      }),
    });

    shell.activate("discovery-accept-recommended");
    shell.activate("discovery-autopilot");
    shell.activate("discovery-skip-defer");
    shell.activate("discovery-rephrase");

    const acceptRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "discovery.acceptRecommended",
    ) as { params: Record<string, unknown> } | undefined;
    expect(acceptRpc?.params).toEqual({
      workItemId: "wi-horse",
      batchId: "batch-horse-1",
      scope: "batch",
      includeMustAsk: true,
    });

    const autopilotRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "discovery.autopilot",
    ) as { params: Record<string, unknown> } | undefined;
    expect(autopilotRpc?.params).toEqual({
      workItemId: "wi-horse",
      enabled: true,
    });

    const skipRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "discovery.skipOrDefer",
    ) as { params: Record<string, unknown> } | undefined;
    expect(skipRpc?.params).toEqual({
      workItemId: "wi-horse",
      questionId: "q-auth",
    });

    const rephraseRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "discovery.rephrase",
    ) as { params: Record<string, unknown> } | undefined;
    expect(rephraseRpc?.params).toEqual({
      workItemId: "wi-horse",
      questionId: "q-auth",
    });

    // Chosen-for-you override (explicit value -> discovery.answer; chat override -> chat.send)
    shell.activate("toggle-chosen-for-you");
    shell.activate(`discovery-override:${encodeURIComponent("stack.framework")}`);
    expect(shell.renderHtml()).toContain('id="discovery-override-input"');
    shell.setOverrideDraft("SvelteKit");
    shell.activate(`discovery-override-submit:${encodeURIComponent("stack.framework")}`);
    const overrideAnswer = client.sent.find(
      (msg) =>
        "method" in msg &&
        msg.method === "discovery.answer" &&
        (msg as { params?: { questionId?: string } }).params?.questionId === "stack.framework",
    ) as { params: Record<string, unknown> } | undefined;
    expect(overrideAnswer?.params).toEqual({
      workItemId: "wi-horse",
      questionId: "stack.framework",
      freeText: "SvelteKit",
    });

    shell.activate(`discovery-override-chat:${encodeURIComponent("storage.local")}`);
    const overrideChat = client.sent.find(
      (msg) =>
        "method" in msg &&
        msg.method === "chat.send" &&
        (msg as { params?: { target?: string } }).params?.target === "storage.local",
    ) as { params: Record<string, unknown> } | undefined;
    expect(overrideChat?.params).toMatchObject({
      target: "storage.local",
    });

    // New project / pick folder -> project.create and project.open
    shell.activate("toggle-project-picker");
    expect(shell.renderHtml()).toContain('id="project-workspace-input"');
    shell.setProjectWorkspaceDraft("C:\\workspaces\\new-horse");
    shell.setProjectTitleDraft("Horse App");
    shell.activate("project-create");
    const createRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "project.create",
    ) as { params: Record<string, unknown> } | undefined;
    expect(createRpc?.params).toEqual({
      workspaceDir: "C:\\workspaces\\new-horse",
      title: "Horse App",
    });

    shell.activate("toggle-project-picker");
    shell.setProjectWorkspaceDraft("C:\\workspaces\\existing-horse");
    shell.activate("project-open");
    const openRpc = client.sent.find(
      (msg) => "method" in msg && msg.method === "project.open",
    ) as { params: Record<string, unknown> } | undefined;
    expect(openRpc?.params).toEqual({
      workspaceDir: "C:\\workspaces\\existing-horse",
    });

    shell.dispose();
  });

  it("keeps Stop button and bottom composer enabled throughout discovery and passes axe-core + XSS escaping", () => {
    const xssDiscovery = sampleDiscovery({
      currentCard: sampleCard({
        questions: [
          {
            decisionId: "dec-xss",
            questionId: "q-xss",
            criterionId: "xss.check",
            text: 'Question with <script>alert("xss")</script>',
            whyAsking: '<img src="x" onerror="alert(1)">',
            status: "open",
            options: [{ id: "opt-1", label: "<b>Safe</b>", recommended: true }],
            optionsVersion: 1,
          },
        ],
      }),
    });

    const { shell } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: xssDiscovery,
        models: sampleModels(),
      }),
    });

    shell.activate("toggle-chosen-for-you");
    shell.activate(`discovery-override:${encodeURIComponent("stack.framework")}`);
    shell.activate("toggle-project-picker");

    const html = shell.renderHtml();
    expect(buttonTag(html, "Stop")).not.toContain("disabled");
    expect(inputTag(html, "composer-input")).not.toContain("disabled");
    shell.setComposerDraft("Still able to chat");
    expect(buttonTag(shell.renderHtml(), "Send")).not.toContain("disabled");

    // XSS escaping
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;");

    // Accessibility audit in light and dark themes
    expect(seriousOrCritical(auditShellHtml(shell.renderHtml()))).toEqual([]);
    shell.activate("theme:dark");
    expect(seriousOrCritical(auditShellHtml(shell.renderHtml()))).toEqual([]);
    shell.dispose();
  });

  it("wires bindProductPage DOM clicks, inputs, Enter submit, and live RPC results against SingleAppShell", () => {
    class MiniNode {}
    class MiniElement extends MiniNode {
      tag: string;
      attrs: Record<string, string>;
      children: MiniElement[] = [];
      parentElement: MiniElement | null = null;
      dataset: Record<string, string> = {};
      listeners = new Map<string, Array<(event: unknown) => void>>();

      constructor(tag: string, attrs: Record<string, string> = {}) {
        super();
        this.tag = tag;
        this.attrs = { ...attrs };
        for (const [key, val] of Object.entries(attrs)) {
          if (key.startsWith("data-")) {
            const camel = key.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
            this.dataset[camel] = val;
          }
        }
      }

      set innerHTML(markup: string) {
        const parsed = parseShellHtml(markup);
        const convert = (node: ReturnType<typeof parseShellHtml>, parent: MiniElement | null): MiniElement => {
          const el =
            node.tag === "input"
              ? new MiniInputElement(node.attrs)
              : node.tag === "select"
                ? new MiniSelectElement(node.attrs)
                : node.tag === "button"
                  ? new MiniButtonElement(node.attrs)
                  : node.tag === "form"
                    ? new MiniFormElement(node.attrs)
                    : new MiniHtmlElement(node.tag, node.attrs);
          el.parentElement = parent;
          for (const child of node.children) {
            if (typeof child !== "string") el.children.push(convert(child, el));
          }
          return el;
        };
        const built = convert(parsed, null);
        this.children = built.children;
        for (const child of this.children) child.parentElement = this;
      }

      get id(): string {
        return this.attrs.id ?? "";
      }

      getAttribute(name: string): string | null {
        return this.attrs[name] ?? null;
      }

      closest(selector: string): MiniElement | null {
        const attrMatch = selector.match(/^\[([^\]]+)\]$/);
        const tagMatch = /^[a-z0-9-]+$/i.test(selector) ? selector.toLowerCase() : null;
        const matches = (el: MiniElement): boolean =>
          Boolean((attrMatch?.[1] && attrMatch[1] in el.attrs) || (tagMatch && el.tag === tagMatch));
        if (matches(this)) return this;
        let cur: MiniElement | null = this.parentElement;
        while (cur) {
          if (matches(cur)) return cur;
          cur = cur.parentElement;
        }
        return null;
      }

      querySelector(selector: string): MiniElement | null {
        const queue: MiniElement[] = [...this.children];
        while (queue.length > 0) {
          const cur = queue.shift()!;
          if (selector.startsWith("#") && cur.id === selector.slice(1)) return cur;
          const attrVal = selector.match(/^\[([^=]+)="([^"]+)"\]$/);
          if (attrVal && cur.attrs[attrVal[1]!] === attrVal[2]) return cur;
          queue.push(...cur.children);
        }
        return null;
      }

      addEventListener(type: string, listener: (event: unknown) => void): void {
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
      }

      dispatch(type: string, event: Record<string, unknown>): void {
        for (const listener of this.listeners.get(type) ?? []) listener(event);
      }
    }
    class MiniHtmlElement extends MiniElement {}
    class MiniInputElement extends MiniHtmlElement {
      value: string;
      selectionStart = 0;
      selectionEnd = 0;
      disabled: boolean;
      constructor(attrs: Record<string, string>) {
        super("input", attrs);
        this.value = attrs.value ?? "";
        this.disabled = "disabled" in attrs;
      }
      focus(): void {}
      setSelectionRange(s: number, e: number): void {
        this.selectionStart = s;
        this.selectionEnd = e;
      }
    }
    class MiniSelectElement extends MiniHtmlElement {
      value = "";
    }
    class MiniButtonElement extends MiniHtmlElement {
      disabled: boolean;
      constructor(attrs: Record<string, string>) {
        super("button", attrs);
        this.disabled = "disabled" in attrs;
      }
    }
    class MiniFormElement extends MiniHtmlElement {}
    class MiniKeyboardEvent {
      key: string;
      ctrlKey: boolean;
      shiftKey: boolean;
      altKey: boolean;
      metaKey: boolean;
      target: unknown;
      defaultPrevented = false;
      constructor(init: { key: string; target?: unknown }) {
        this.key = init.key;
        this.ctrlKey = false;
        this.shiftKey = false;
        this.altKey = false;
        this.metaKey = false;
        this.target = init.target ?? null;
      }
      preventDefault(): void {
        this.defaultPrevented = true;
      }
    }

    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const globals = globalThis as unknown as Record<string, unknown>;
    const saved = {
      Node: globals.Node,
      Element: globals.Element,
      HTMLElement: globals.HTMLElement,
      HTMLInputElement: globals.HTMLInputElement,
      HTMLSelectElement: globals.HTMLSelectElement,
      HTMLButtonElement: globals.HTMLButtonElement,
      HTMLFormElement: globals.HTMLFormElement,
      KeyboardEvent: globals.KeyboardEvent,
      window: globals.window,
    };
    globals.Node = MiniNode;
    globals.Element = MiniElement;
    globals.HTMLElement = MiniHtmlElement;
    globals.HTMLInputElement = MiniInputElement;
    globals.HTMLSelectElement = MiniSelectElement;
    globals.HTMLButtonElement = MiniButtonElement;
    globals.HTMLFormElement = MiniFormElement;
    globals.KeyboardEvent = MiniKeyboardEvent;
    globals.window = {
      addEventListener(type: string, listener: (event: unknown) => void) {
        const list = windowListeners.get(type) ?? [];
        list.push(listener);
        windowListeners.set(type, list);
      },
    };

    const { shell, client } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: sampleDiscovery(),
        models: sampleModels(),
      }),
    });

    try {
      const root = new MiniHtmlElement("div");
      const live = {
        sentMethods: [] as string[],
        snapshotApplied: true,
        subscribeStatus: "live",
        onRpcResult: null as ((method: string, body: unknown) => void) | null,
      };
      const paint = bindProductPage(root as unknown as HTMLElement, { shell, live, update: null });
      paint();

      // Click option pill -> enters busy "Saving answer..." state & disables card controls
      const optBtn = root.querySelector('[data-option-id="opt-guest"]');
      expect(optBtn).not.toBeNull();
      root.dispatch("click", { target: optBtn });
      expect(shell.renderHtml()).toContain("Saving answer...");
      const disabledBtn = root.querySelector('[data-command="discovery-accept-recommended"]') as MiniButtonElement | null;
      expect(disabledBtn?.disabled).toBe(true);
      // Disabled click must not fire duplicate RPC
      root.dispatch("click", { target: disabledBtn });
      expect(client.sent.filter((m) => "method" in m && m.method === "discovery.acceptRecommended")).toHaveLength(0);

      // Complete discovery.answer -> card unlocks
      live.onRpcResult?.("discovery.answer", { accepted: true, discovery: sampleDiscovery() });
      expect(shell.renderHtml()).not.toContain("Saving answer...");

      // Type free-text answer & press Enter
      const freeInput = root.querySelector("#discovery-freetext-input") as MiniInputElement;
      freeInput.value = "Guest browser profile";
      root.dispatch("input", { target: freeInput });
      const enterEvt = new MiniKeyboardEvent({ key: "Enter", target: freeInput });
      for (const listener of windowListeners.get("keydown") ?? []) listener(enterEvt);
      expect(enterEvt.defaultPrevented).toBe(true);
      live.onRpcResult?.("discovery.answer", { accepted: true, discovery: sampleDiscovery() });

      // Action buttons (complete each before clicking the next)
      root.dispatch("click", { target: root.querySelector('[data-command="discovery-accept-recommended"]') });
      live.onRpcResult?.("discovery.acceptRecommended", { discovery: sampleDiscovery() });
      root.dispatch("click", { target: root.querySelector('[data-command="discovery-autopilot"]') });
      live.onRpcResult?.("discovery.autopilot", { discovery: sampleDiscovery() });
      root.dispatch("click", { target: root.querySelector('[data-command="discovery-skip-defer"]') });
      live.onRpcResult?.("discovery.skipOrDefer", { discovery: sampleDiscovery() });
      root.dispatch("click", { target: root.querySelector('[data-command="discovery-rephrase"]') });
      live.onRpcResult?.("discovery.rephrase", { discovery: sampleDiscovery() });

      // Surface RPC failure explicitly
      live.onRpcResult?.("discovery.answer", { code: -32603, message: "Database busy retry failed" });
      expect(shell.renderHtml()).toContain("Database busy retry failed");

      // Chosen for you override
      root.dispatch("click", { target: root.querySelector('[data-command="toggle-chosen-for-you"]') });
      root.dispatch("click", { target: root.querySelector('[data-command="discovery-override:stack.framework"]') });
      const overrideInput = root.querySelector("#discovery-override-input") as MiniInputElement;
      overrideInput.value = "SolidJS";
      root.dispatch("input", { target: overrideInput });
      root.dispatch("click", { target: root.querySelector('[data-command="discovery-override-submit:stack.framework"]') });

      // Project picker create & open
      root.dispatch("click", { target: root.querySelector('[data-command="toggle-project-picker"]') });
      const wsInput = root.querySelector("#project-workspace-input") as MiniInputElement;
      const titleInput = root.querySelector("#project-title-input") as MiniInputElement;
      wsInput.value = "C:\\workspaces\\demo";
      root.dispatch("input", { target: wsInput });
      titleInput.value = "Demo App";
      root.dispatch("input", { target: titleInput });
      root.dispatch("click", { target: root.querySelector('[data-command="project-create"]') });

      root.dispatch("click", { target: root.querySelector('[data-command="toggle-project-picker"]') });
      const wsInput2 = root.querySelector("#project-workspace-input") as MiniInputElement;
      wsInput2.value = "C:\\workspaces\\existing";
      root.dispatch("input", { target: wsInput2 });
      root.dispatch("click", { target: root.querySelector('[data-command="project-open"]') });

      // Live RPC result updates store & DOM
      live.onRpcResult?.("discovery.answer", {
        accepted: true,
        discovery: sampleDiscovery({
          readiness: sampleReadiness({
            canStart: {
              ready: true,
              disposition: "active",
              headline: "All criteria settled via RPC.",
              blockers: [],
            },
          }),
        }),
      });
      expect(shell.renderHtml()).toContain("All criteria settled via RPC.");

      const methods = client.sent.map((m) => ("method" in m ? m.method : ""));
      expect(methods).toContain("discovery.answer");
      expect(methods).toContain("discovery.acceptRecommended");
      expect(methods).toContain("discovery.autopilot");
      expect(methods).toContain("discovery.skipOrDefer");
      expect(methods).toContain("discovery.rephrase");
      expect(methods).toContain("project.create");
      expect(methods).toContain("project.open");
    } finally {
      shell.dispose();
      globals.Node = saved.Node;
      globals.Element = saved.Element;
      globals.HTMLElement = saved.HTMLElement;
      globals.HTMLInputElement = saved.HTMLInputElement;
      globals.HTMLSelectElement = saved.HTMLSelectElement;
      globals.HTMLButtonElement = saved.HTMLButtonElement;
      globals.HTMLFormElement = saved.HTMLFormElement;
      globals.KeyboardEvent = saved.KeyboardEvent;
      globals.window = saved.window;
    }
  });

  it("renders Clear session button, dispatches project.resetSession, and applies clean snapshot sections", () => {
    const { shell, client } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: sampleDiscovery(),
      }),
    });
    const html = shell.renderHtml();
    expect(html).toContain('data-command="session-clear"');
    expect(html).toContain("Clear session");

    shell.activate("session-clear");
    expect(client.sent.some((msg) => "method" in msg && msg.method === "project.resetSession")).toBe(true);

    shell.noteDiscoveryRpcResult("project.resetSession", {
      sections: {
        chat: { messages: [] },
        project: {
          projectId: "proj-horse",
          workItemId: "wi-fresh",
          workspaceDir: "C:\\workspaces\\horse",
          title: "Default Project",
          phase: "discovering",
        },
        discovery: {
          ...emptyDiscoverySection(),
          readiness: sampleReadiness({
            known: {
              settledTotal: 0,
              activeDenominator: 10,
              explicitCount: 0,
              derivedCount: 0,
              delegatedCount: 0,
              defaultedCount: 0,
              observedCount: 0,
              deferredCount: 0,
              openMustAsk: 0,
              openStandard: 0,
              partial: 0,
              missing: 10,
              conflict: 0,
              pendingVerification: 0,
              blockingCount: 0,
            },
            canStart: {
              ready: false,
              disposition: "active",
              headline: "Tell me what you want to build.",
              blockers: [],
            },
          }),
        },
      },
    });
    const refreshed = shell.renderHtml();
    expect(refreshed).not.toContain("How should horse owners sign in to Horse Tinder?");
    expect(refreshed).toContain("Known 0% (0/10)");
    shell.dispose();
  });

  it("syncs spend.updated into Budget bar, syncs pipeline.stage phase, and clears while busy", () => {
    const { shell, client, clock } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: sampleDiscovery(),
        models: sampleModels(),
      }),
    });

    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [
          {
            seq: 1,
            streamEpoch: "epoch-1",
            topic: "spend",
            type: "spend.updated",
            payload: {
              active: { kind: "api", connectionLabel: "deepseek", spentUsd: 0.14, capUsd: 10 },
              breakdown: [{ kind: "api", connectionLabel: "deepseek", spentUsd: 0.14, capUsd: 10 }],
            },
          },
          {
            seq: 2,
            streamEpoch: "epoch-1",
            topic: "pipeline",
            type: "pipeline.stage",
            payload: { projectId: "proj-horse", workItemId: "wi-horse", stage: "planning", status: "started" },
          },
        ],
      },
    });
    clock.flush(15);

    const html = shell.renderHtml();
    expect(html).toContain("Budget: $0.14 / $10");
    expect(html).toContain("Phase: planning");
    // The phase is the project phase; `project.branch` is only ever the git branch.
    expect(shell.daemon.store.view().projectInfo?.phase).toBe("planning");
    expect(shell.viewModel().project.branch).toBe("");

    // Simulate an in-flight discovery RPC making discoveryBusy = true, then Clear session still fires
    shell.answerDiscoveryOption("q-auth", "opt-guest", 3);
    expect(shell.viewModel().discoveryBusy).toBe(true);
    expect(shell.clearCurrentSession()).toBe(true);
    expect(client.sent.some((msg) => "method" in msg && msg.method === "project.resetSession")).toBe(true);
    shell.dispose();
  });

  it("shows live discovery.activity thinking state in chat + workspace and shows plan permission prompt", () => {
    const { shell, client, clock } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: sampleProjectInfo(),
        discovery: sampleDiscovery(),
      }),
    });

    expect(shell.sendComposer("Build a shopping app with swipe cards")).toBe(true);
    expect(shell.renderHtml()).toContain("Thinking through your request...");

    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [
          {
            seq: 1,
            streamEpoch: "epoch-1",
            topic: "discovery",
            type: "discovery.activity",
            payload: {
              workItemId: "wi-horse",
              active: true,
              stage: "project_critic",
              label: "Thinking — Generating custom architecture questions...",
              detail: "Deep architecture critic (deepseek-flash)",
              startedAt: Date.now() - 3_000,
            },
          },
        ],
      },
    });
    clock.flush(15);

    let html = shell.renderHtml();
    expect(html).toContain('data-role="discovery-activity"');
    expect(html).toContain("Thinking — Generating custom architecture questions...");
    expect(html).toContain("Deep architecture critic (deepseek-flash)");

    shell.noteChatSend({
      accepted: true,
      messages: [
        { id: "u1", role: "user", text: "Build a shopping app with swipe cards" },
        { id: "a1", role: "assistant", text: "Understood your requirements." },
      ],
    });
    html = shell.renderHtml();
    expect(html).not.toContain('data-role="discovery-activity"');
    expect(html).toContain("Understood your requirements.");

    shell.notePlanRpcResult("plan.get", {
      plan: {
        status: "ready",
        planId: "plan-1",
        workItemId: "wi-horse",
        projectKind: "web",
        stage: "plan_preview",
        features: [],
        tasks: [],
        traceabilityPassed: true,
        exportedFiles: ["PLAN.md"],
        planPreview: {
          preset: "Balanced",
          taskCount: 6,
          peakWorkers: 2,
          estimatedCrewCounts: { standard: 2 },
          plannedCostLabel: "$1.20",
          wallClockLabel: "5m",
          paperworkCapPercent: 10,
        },
        estimatedCostMicroUsd: "1200000",
        error: null,
        updatedAt: Date.now(),
      },
      planPreview: {
        available: true,
        approved: false,
        waitingForExplicitStart: true,
        isFirstBuild: true,
        preset: "Balanced",
        taskCount: 6,
        peakWorkers: 2,
        estimatedCrewCounts: { standard: 2 },
        plannedCostLabel: "$1.20",
        wallClockLabel: "5m",
        criticalPathMinutes: 5,
        sequentialMinutes: 10,
        parallelSpeedupFactor: 2,
        paperworkCapPercent: 10,
        estimatedCostMicroUsd: "1200000",
        message: "Ready for approval.",
      },
    });
    html = shell.renderHtml();
    expect(html).toContain('data-role="plan-approval-prompt"');
    expect(html).toContain("Approve &amp; Start Build");
    expect(html).toContain("Coding will not start without your permission.");
    shell.dispose();
  });
});
