/** @jsxImportSource solid-js */
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import type { EfContextPanel, EfStatus, TakenFromText } from "../rpc.js";
import { answerDraft, costLine, questionRows, stageAndPhaseLine } from "./context-panel-view.js";
import { answerProgress, AUTO_COLLAPSE_ABOVE, explorerRows, newFiles, SECTIONS, type ExplorerRow, type FileKind, type SectionId } from "./context-tree.js";
import { errorText } from "./error-text.js";
import { phaseLabel } from "./view-model.js";

/** A status change waits this long before the panel reads again, so a burst of status pushes makes one read. */
const RELOAD_MS = 800;
/** While the project is working, the panel also reads on its own, so files and answers appear without a status change. */
const POLL_MS = 5_000;
/** How long a new file keeps its "new" dot. */
const FRESH_MS = 8_000;
/** If harnessd has not answered by then, the tab says so instead of staying on "Loading". */
const STATUS_WAIT_MS = 6_000;
const WORKING_PHASE = /plan|build|discover|spec|research|architect|run/i;

const STYLE = `
[data-ef-context]{--ef-line:rgba(127,127,127,.22);--ef-soft:rgba(127,127,127,.10);--ef-accent:#6ea8ff;--ef-good:#4cc38a;--ef-warn:#e5a13a}
[data-ef-context] .ef-card{border:1px solid var(--ef-line);border-radius:10px;background:var(--ef-soft)}
[data-ef-context] .ef-btn{background:transparent;border:1px solid var(--ef-line);border-radius:7px;cursor:pointer;padding:5px 10px;color:inherit;transition:background .12s,border-color .12s}
[data-ef-context] .ef-btn:hover{background:var(--ef-soft);border-color:rgba(127,127,127,.5)}
[data-ef-context] .ef-row{display:flex;align-items:center;gap:6px;width:100%;border:none;background:transparent;color:inherit;cursor:pointer;text-align:left;padding:3px 6px;border-radius:5px;min-height:24px}
[data-ef-context] .ef-row:hover{background:var(--ef-soft)}
[data-ef-context] .ef-chev{transition:transform .12s;flex:none;opacity:.7}
[data-ef-context] .ef-chev[data-open]{transform:rotate(90deg)}
[data-ef-context] .ef-pill{display:inline-block;border:1px solid var(--ef-line);border-radius:999px;padding:0 7px;font-size:11px;line-height:18px;opacity:.85}
[data-ef-context] .ef-count{margin-left:auto;font-size:11px;opacity:.8;background:var(--ef-soft);border-radius:999px;padding:0 7px;line-height:17px}
[data-ef-context] .ef-new{width:7px;height:7px;border-radius:50%;background:var(--ef-accent);flex:none;animation:ef-pulse 1.4s ease-in-out infinite}
[data-ef-context] .ef-flash{animation:ef-flash 1.6s ease-out 1}

@keyframes ef-spin{to{transform:rotate(360deg)}}
[data-ef-context] .ef-spin{animation:ef-spin .8s linear infinite}
@keyframes ef-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.8)}}
@keyframes ef-flash{from{background:rgba(110,168,255,.28)}to{background:transparent}}
@media (prefers-reduced-motion:reduce){[data-ef-context] *{animation:none!important;transition:none!important}}
`;

/**
 * What the panel last showed, per folder. The Context tab unmounts when the person opens Review or another tab, so
 * without this every return started from "Loading…" and read everything again.
 */
interface PanelMemory {
  panel: EfContextPanel | undefined;
  /** The panel came from window storage (the last run), so it is read again as soon as harnessd answers. */
  stale: boolean;
  toggled: ReadonlySet<string>;
  files: ReadonlySet<string> | null;
  answers: ReadonlyMap<string, string> | null;
}
const MEMORY = new Map<string, PanelMemory>();

/**
 * The last panel a folder showed survives a restart, so the next window draws files and questions at once and the
 * read of a cold daemon (several seconds on the first start) only replaces them. A bad or missing entry is no panel.
 */
const SAVED_KEY = "ef.contextPanel:";
const savedPanel = (directory: string): EfContextPanel | undefined => {
  try {
    const text = globalThis.localStorage?.getItem(SAVED_KEY + directory);
    return text ? (JSON.parse(text) as EfContextPanel) : undefined;
  } catch {
    return undefined;
  }
};
const savePanel = (directory: string, panel: EfContextPanel): void => {
  try {
    globalThis.localStorage?.setItem(SAVED_KEY + directory, JSON.stringify(panel));
  } catch {
    // A full or blocked store only costs the instant first draw next time.
  }
};

const memoryFor = (directory: string): PanelMemory => {
  let memory = MEMORY.get(directory);
  if (!memory) {
    memory = { panel: savedPanel(directory), stale: true, toggled: new Set(), files: null, answers: null };
    MEMORY.set(directory, memory);
  }
  return memory;
};

/** The parts of a read the panel draws. A read that changed none of them does not redraw anything. */
const drawn = (value: EfContextPanel | undefined): string => JSON.stringify([value?.files ?? null, value?.questions ?? null, value?.git ?? null, value?.notes ?? null]);

/** Keeps the object of every row that did not change, so only new or changed rows are redrawn when a list updates. */
function stableList<T>(key: (item: T) => string): (next: readonly T[]) => T[] {
  let previous = new Map<string, { item: T; text: string }>();
  return (next) => {
    const current = new Map<string, { item: T; text: string }>();
    const out = next.map((item) => {
      const text = JSON.stringify(item);
      const old = previous.get(key(item));
      const kept = old && old.text === text ? old.item : item;
      current.set(key(item), { item: kept, text });
      return kept;
    });
    previous = current;
    return out;
  };
}

const svg = (path: string, size = 14): JSX.Element => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style={{ flex: "none" }}>
    <path d={path} />
  </svg>
);
const ICONS = {
  chevron: "M6 3.5 10.5 8 6 12.5",
  folder: "M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.6H13c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2V4.2Z",
  doc: "M4 1.8h5.2L12.2 5v9.2H4V1.8ZM9 1.8V5.2h3.2M6 8.2h4M6 10.6h4",
  data: "M6 3C4.6 3 4.4 4 4.4 5v1.2c0 .8-.4 1.8-1.4 1.8 1 0 1.4 1 1.4 1.8V11c0 1 .2 2 1.6 2M10 3c1.4 0 1.6 1 1.6 2v1.2c0 .8.4 1.8 1.4 1.8-1 0-1.4 1-1.4 1.8V11c0 1-.2 2-1.6 2",
  test: "M6.2 2h3.6M7 2v4.2L3.4 12.4c-.5.9.1 1.8 1 1.8h7.2c.9 0 1.5-.9 1-1.8L9 6.2V2M5 10h6",
  code: "m5.5 4.5-3 3.5 3 3.5M10.5 4.5l3 3.5-3 3.5",
  check: "m3.5 8.4 3 3 6-6.4",
  refresh: "M13.2 8a5.2 5.2 0 1 1-1.6-3.8M13.4 2.4v3.2h-3.2",
  clock: "M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2ZM8 4.8V8l2.2 1.4",
  plan: "M3 3.5h10M3 8h10M3 12.5h6",
  architecture: "M8 1.8 14 5v6L8 14.2 2 11V5l6-3.2ZM2 5l6 3.2L14 5M8 8.2v6",
  features: "M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z",
  draft: "M3 13l.8-3L11 2.8a1.4 1.4 0 0 1 2 2L5.8 12 3 13ZM9.8 4l2.2 2.2",
  tests: "M6.2 2h3.6M7 2v4.2L3.4 12.4c-.5.9.1 1.8 1 1.8h7.2c.9 0 1.5-.9 1-1.8L9 6.2V2M5 10h6",
  tasks: "m2.5 4 1.4 1.4L6.2 3M2.5 9.2l1.4 1.4 2.3-2.4M8 4.2h5.5M8 9.4h5.5",
  notes: "M3 2.5h10v11H3zM5.5 6h5M5.5 8.5h5M5.5 11h3",
  other: "M3 8h.01M8 8h.01M13 8h.01",
} as const;

const KIND_ICON: Record<FileKind, keyof typeof ICONS> = { doc: "doc", data: "data", test: "test", code: "code" };
const KIND_COLOR: Record<FileKind, string> = { doc: "#9aa7b8", data: "#e5a13a", test: "#4cc38a", code: "#6ea8ff" };

export interface EfContextSectionProps {
  /** The folder of the session the Context tab shows. */
  readonly directory: () => string;
  /** The folder's last EF status; undefined until harnessd answers. */
  readonly status: () => EfStatus | undefined;
  /** The status saved from the last run, drawn until harnessd answers. Reads are never started from it. */
  readonly restored: () => EfStatus | undefined;
  /** Reads the panel for a folder (`contextPanel`). */
  readonly load: (directory: string) => Promise<EfContextPanel>;
  /** Opens one of the project's files in OpenCode's own file tab. */
  readonly openFile: (file: string) => void;
  /** Runs one of OpenCode's own panel commands: its Review (changes) tab or its file browser. */
  readonly openPanel: (command: "review.open" | "file.browse") => void;
  /** Answers, or changes the answer of, one question (`changeAnswer`). */
  readonly answer: (directory: string, criterionId: string, freeText: string) => Promise<void>;
}

/**
 * The EF section at the top of OpenCode's Context tab (the `session.panel.top` slot). An EF session only: any other
 * session or tab renders nothing. It shows the project's phase and spend, an explorer of the files EF wrote (grouped,
 * collapsible, live), and every discovery question with its answer and a Change answer action.
 */
export function EfContextSection(props: EfContextSectionProps): JSX.Element {
  const memory = memoryFor(props.directory());
  // Startup timing, read from ef-launch.log: when the section first has files to draw, and from where.
  if (memory.panel && memory.stale) console.info("[ef] context panel: saved data ready");
  const [panel, setPanel] = createSignal<EfContextPanel | undefined>(memory.panel);
  const [refreshing, setRefreshing] = createSignal(false);
  const [failure, setFailure] = createSignal<string>();
  const [editing, setEditing] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  const [notice, setNotice] = createSignal<string>();
  const [toggled, setToggled] = createSignal<ReadonlySet<string>>(memory.toggled);
  const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set());
  const [freshAnswers, setFreshAnswers] = createSignal<ReadonlySet<string>>(new Set());
  const [reviewHint, setReviewHint] = createSignal(false);
  let explorer: HTMLDivElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;
  let seenFiles = memory.files;
  let seenAnswers = memory.answers;
  const poll = setInterval(() => {
    const phase = props.status()?.phase ?? "";
    if (WORKING_PHASE.test(phase) && (typeof document === "undefined" || document.visibilityState !== "hidden")) reload();
  }, POLL_MS);
  onCleanup(() => {
    alive = false;
    clearTimeout(timer);
    clearInterval(poll);
  });

  /** Marks the files and answers that appeared since the last read, and lets the mark go after a few seconds. */
  const markChanges = (value: EfContextPanel): void => {
    const files = value.files ?? [];
    const added = newFiles(seenFiles, files);
    seenFiles = memory.files = new Set(files);
    if (added.length > 0) {
      setFresh((current) => new Set([...current, ...added]));
      setTimeout(() => alive && setFresh((current) => new Set([...current].filter((file) => !added.includes(file)))), FRESH_MS);
    }
    const answers = new Map((value.questions ?? []).map((entry) => [entry.criterionId, entry.answer] as const));
    const changed = seenAnswers === null ? [] : [...answers].filter(([id, answer]) => answer.length > 0 && seenAnswers!.get(id) !== answer).map(([id]) => id);
    seenAnswers = memory.answers = answers;
    if (changed.length > 0) {
      setFreshAnswers((current) => new Set([...current, ...changed]));
      setTimeout(() => alive && setFreshAnswers((current) => new Set([...current].filter((id) => !changed.includes(id)))), FRESH_MS);
    }
  };

  const reload = (manual = false): void => {
    if (!props.status()?.projectId) return;
    if (manual) setRefreshing(true);
    props.load(props.directory()).then(
      (value) => {
        if (!alive) return;
        setRefreshing(false);
        setFailure(undefined);
        if (memory.stale) console.info("[ef] context panel: live data ready");
        memory.stale = false;
        // A read that changed nothing the panel draws leaves the page exactly as it is.
        if (drawn(value) === drawn(panel())) return;
        markChanges(value);
        memory.panel = value;
        savePanel(props.directory(), value);
        setPanel(value);
      },
      (error: unknown) => {
        if (!alive) return;
        setRefreshing(false);
        setFailure(errorText(error));
      },
    );
  };
  const scheduleReload = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => reload(), RELOAD_MS);
  };

  // The first read, then one after each status change (a stage, a spend, a new answer).
  createEffect(
    on(
      () => props.status()?.sequence,
      () => scheduleReload(),
      { defer: memory.panel !== undefined && !memory.stale },
    ),
  );

  const save = (criterionId: string): void => {
    const checked = answerDraft(draft());
    if (!checked.ok) {
      setNotice(checked.reason);
      return;
    }
    setNotice("Saving…");
    props.answer(props.directory(), criterionId, checked.freeText).then(
      () => {
        if (!alive) return;
        setEditing(null);
        setDraft("");
        setNotice(undefined);
        scheduleReload();
      },
      (error: unknown) => {
        if (alive) setNotice(`Not saved: ${errorText(error)}`);
      },
    );
  };

  const toggle = (id: string): void => {
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      memory.toggled = next;
      return next;
    });
  };

  const files = () => panel()?.files ?? [];
  const keepRows = stableList<ExplorerRow>((row) => row.id);
  const rows = createMemo(() => keepRows(explorerRows({ files: files(), toggled: toggled(), collapseByDefault: files().length > AUTO_COLLAPSE_ABOVE, fresh: fresh() })));
  const keepQuestions = stableList<ReturnType<typeof questionRows>[number]>((row) => row.criterionId);
  const questions = createMemo(() => {
    const entries = panel()?.questions;
    if (!entries) return [];
    // Waiting questions first, so what needs the person is at the top; the order inside each group is harnessd's.
    const all = questionRows(entries);
    return keepQuestions([...all.filter((row) => row.waiting), ...all.filter((row) => !row.waiting)]);
  });
  const progress = createMemo(() => answerProgress(panel()?.questions ?? []));

  const review = (): void => {
    if (panel()?.git) {
      props.openPanel("review.open");
      return;
    }
    // No git repository: OpenCode's Review would be empty, so show EF's own list of what it wrote.
    setReviewHint(true);
    explorer?.scrollIntoView({ behavior: "smooth", block: "start" });
    explorer?.classList.remove("ef-flash");
    void explorer?.offsetWidth;
    explorer?.classList.add("ef-flash");
  };

  // What the section draws. A backend that has not connected yet knows no project, so the saved status stands in.
  const status = () => {
    const live = props.status();
    return live?.projectId || live?.connected ? live : (props.restored() ?? live);
  };
  // The Context tab has no other body: this section is all of it. Until harnessd answers it says it is loading.
  const [gaveUp, setGaveUp] = createSignal(false);
  const giveUpTimer = setTimeout(() => setGaveUp(true), STATUS_WAIT_MS);
  onCleanup(() => clearTimeout(giveUpTimer));
  const spendPercent = (): number | null => {
    const budget = status()?.budget;
    if (!budget || budget.usdLimit === null || budget.usdLimit <= 0) return null;
    return Math.round(Math.min(1, budget.usdSpent / budget.usdLimit) * 100);
  };

  const keepTaken = stableList<TakenFromText>((item) => item.criterionId);
  /** One answer read from the person's text: its value, the words on demand, and Change. */
  const takenRow = (item: TakenFromText): JSX.Element => {
    // Its own edit key: the same criterion also has a row under Questions and answers.
    const key = `taken:${item.criterionId}`;
    return (
      <li data-ef-taken-item={item.criterionId} style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
        <div class="text-12-regular text-text-base" style={{ "overflow-wrap": "anywhere" }}>
          <span class="text-12-medium text-text-strong">{item.criterionLabel}:</span> {item.value}
        </div>
        <details class="text-12-regular text-text-weak">
          <summary style={{ cursor: "pointer" }}>From {item.from}: show the words</summary>
          <blockquote class="text-text-base" style={{ margin: "6px 0 0", "padding-left": "10px", "border-left": "2px solid var(--ef-line)", "white-space": "pre-wrap", "overflow-wrap": "anywhere" }}>{item.quote}</blockquote>
        </details>
        <Show
          when={editing() === key}
          fallback={
            <button
              type="button"
              class="ef-btn text-12-regular"
              aria-label={`Change ${item.criterionLabel}`}
              style={{ "align-self": "flex-start" }}
              onClick={() => {
                setEditing(key);
                setDraft(item.value);
                setNotice(undefined);
              }}
            >
              Change
            </button>
          }
        >
          <textarea aria-label={`New answer for ${item.criterionLabel}`} value={draft()} rows={2} onInput={(event) => setDraft(event.currentTarget.value)} style={{ width: "100%", "box-sizing": "border-box" }} />
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="button" class="ef-btn text-12-medium" onClick={() => save(item.criterionId)}>
              Save answer
            </button>
            <button type="button" class="ef-btn text-12-regular" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
          <Show when={notice()}>{(message) => <div class="text-12-regular text-text-weak">{message()}</div>}</Show>
        </Show>
      </li>
    );
  };

  const sectionIcon = (section: SectionId): JSX.Element => svg(ICONS[section]);
  const renderRow = (row: ExplorerRow): JSX.Element => {
    const pad = `${String(6 + (row.depth > 0 ? (row.depth - 1) * 14 + 6 : 0))}px`;
    if (row.kind === "section") {
      return (
        <button type="button" class="ef-row text-12-medium text-text-strong" data-ef-section={row.section} aria-expanded={row.open} title={SECTIONS[row.section].hint} onClick={() => toggle(row.id)} style={{ "padding-left": pad }}>
          <span class="ef-chev" data-open={row.open ? "" : undefined}>{svg(ICONS.chevron, 12)}</span>
          {sectionIcon(row.section)}
          <span>{row.label}</span>
          <span class="ef-count">{row.count}</span>
        </button>
      );
    }
    if (row.kind === "folder") {
      return (
        <button type="button" class="ef-row text-12-regular text-text-base" data-ef-folder={row.id} aria-expanded={row.open} onClick={() => toggle(row.id)} style={{ "padding-left": pad }}>
          <span class="ef-chev" data-open={row.open ? "" : undefined}>{svg(ICONS.chevron, 12)}</span>
          {svg(ICONS.folder)}
          <span>{row.label}</span>
          <span class="ef-count">{row.count}</span>
        </button>
      );
    }
    return (
      <button type="button" class="ef-row text-12-regular text-text-base" data-ef-file={row.file} title={row.fileKind === "test" ? `${row.file}\nA journey test: it runs this feature's main flow end to end.` : row.file} onClick={() => props.openFile(row.file)} style={{ "padding-left": pad }}>
        <span style={{ width: "12px", flex: "none" }} />
        <span style={{ color: KIND_COLOR[row.fileKind], display: "inline-flex" }}>{svg(ICONS[KIND_ICON[row.fileKind]])}</span>
        <span style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>{row.label}</span>
        <Show when={row.isNew}>
          <span class="ef-new" title="Just created" />
        </Show>
      </button>
    );
  };

  return (
    <Show
      when={status()?.projectId}
      fallback={
        <div class="text-12-regular text-text-weak" data-ef-context-loading style={{ padding: "16px" }}>
          {status() !== undefined
            ? "This folder is not an EF project yet."
            : gaveUp()
              ? "EF Harness has not answered. Check that it is running, then reopen this tab."
              : "Loading EF project…"}
        </div>
      }
    >
      <section data-ef-context data-testid="ef-context" style={{ display: "flex", "flex-direction": "column", gap: "12px", padding: "12px 16px", flex: "0 1 auto", "min-height": "0", "overflow-y": "auto", "overscroll-behavior": "contain" }}>
        <style>{STYLE}</style>

        <div class="ef-card" style={{ display: "flex", "flex-direction": "column", gap: "8px", padding: "12px" }}>
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <div class="text-14-medium text-text-strong" style={{ overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
              {status()?.title ? `EF · ${status()?.title}` : "EF"}
            </div>
            <button
              type="button"
              class="ef-btn"
              data-ef-refresh
              title="Refresh files and answers"
              aria-label="Refresh files and answers"
              disabled={refreshing()}
              onClick={() => reload(true)}
              style={{ padding: "3px 5px", "line-height": 0, "margin-left": "auto" }}
            >
              <span class={refreshing() ? "ef-spin" : undefined} style={{ display: "inline-flex" }}>{svg(ICONS.refresh)}</span>
            </button>
            <Show when={phaseLabel(status()?.phase ?? null)}>{(label) => <span class="ef-pill" data-ef-context-phase>{label()}</span>}</Show>
          </div>
          <div class="text-12-regular text-text-weak" data-ef-context-stage>
            {status() ? `${stageAndPhaseLine(status()!)} · ${costLine(status()!)}` : "Loading…"}
          </div>
          <Show when={spendPercent() !== null}>
            <div role="meter" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={spendPercent() ?? 0} style={{ height: "5px", "border-radius": "3px", overflow: "hidden", background: "var(--ef-line)" }}>
              <div style={{ width: `${String(spendPercent())}%`, height: "100%", background: (spendPercent() ?? 0) >= 90 ? "var(--ef-warn)" : "var(--ef-accent)", transition: "width .4s" }} />
            </div>
          </Show>
          <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
            <button type="button" class="ef-btn text-12-medium text-text-strong" data-ef-review onClick={review}>
              Review changes
            </button>
            <button type="button" class="ef-btn text-12-medium text-text-strong" data-ef-browse onClick={() => props.openPanel("file.browse")}>
              Browse all files
            </button>
          </div>
          <Show when={reviewHint() && !panel()?.git}>
            <div class="text-12-regular text-text-weak">This folder is not a git repository, so the changes are the files EF wrote, listed below.</div>
          </Show>
        </div>

        <Show when={(panel()?.notes?.planChanges.length ?? 0) > 0}>
          <div data-ef-plan-changes style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
            <span class="text-12-medium text-text-strong" style={{ padding: "0 6px" }}>Your changes to the plan</span>
            <ul class="ef-card" style={{ "list-style": "none", margin: 0, padding: "10px 12px", display: "flex", "flex-direction": "column", gap: "8px" }}>
              <For each={panel()?.notes?.planChanges ?? []}>
                {(change) => (
                  <li style={{ display: "flex", gap: "8px", "align-items": "flex-start" }}>
                    <span class="text-12-regular text-text-base" style={{ flex: "1", "min-width": 0, "overflow-wrap": "anywhere" }}>{change.text}</span>
                    <span class="ef-pill">{change.state}</span>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Show>

        <Show when={(panel()?.notes?.takenFromText.length ?? 0) > 0}>
          <div data-ef-taken style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
            <span class="text-12-medium text-text-strong" style={{ padding: "0 6px" }}>Taken from your text</span>
            <ul class="ef-card" style={{ "list-style": "none", margin: 0, padding: "10px 12px", display: "flex", "flex-direction": "column", gap: "10px" }}>
              <For each={keepTaken(panel()?.notes?.takenFromText ?? [])}>{(item) => takenRow(item)}</For>
            </ul>
          </div>
        </Show>

        <Show when={failure()}>
          {(message) => <div class="text-12-regular text-text-weak">Could not read the EF panel: {message()}</div>}
        </Show>

        <div ref={explorer} data-ef-context-files style={{ display: "flex", "flex-direction": "column", gap: "4px", "border-radius": "8px" }}>
          <div style={{ display: "flex", "align-items": "center", gap: "6px", padding: "0 6px" }}>
            <span class="text-12-medium text-text-strong">Files EF created</span>
            <span class="ef-count" style={{ "margin-left": "0" }}>{files().length}</span>
          </div>
          <Show when={files().length > 0} fallback={<div class="text-12-regular text-text-weak" style={{ padding: "4px 6px" }}>{panel() ? "No files yet. They appear here as EF writes them." : "Loading…"}</div>}>
            <div style={{ display: "flex", "flex-direction": "column" }}>
              <For each={rows()}>{(row) => renderRow(row)}</For>
            </div>
          </Show>
        </div>

        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <div style={{ display: "flex", "align-items": "center", gap: "6px", padding: "0 6px" }}>
            <span class="text-12-medium text-text-strong">Questions and answers</span>
            <span class="ef-count" style={{ "margin-left": "auto" }} data-ef-progress>{progress().line}</span>
          </div>
          <Show when={progress().total > 0}>
            <div aria-hidden="true" style={{ display: "flex", gap: "3px", padding: "0 6px" }}>
              <For each={panel()?.questions ?? []}>
                {(entry) => <span style={{ flex: "1", height: "4px", "border-radius": "2px", background: entry.answer.length > 0 ? "var(--ef-good)" : "var(--ef-line)" }} />}
              </For>
            </div>
          </Show>
          <Show when={panel()} fallback={<div class="text-12-regular text-text-weak">Loading questions…</div>}>
            <Show when={panel()?.questions !== null} fallback={<div class="text-12-regular text-text-weak">Questions are not reported yet.</div>}>
              <Show when={questions().length > 0} fallback={<div class="text-12-regular text-text-weak">No discovery question has been asked yet.</div>}>
                <ul data-ef-context-questions style={{ display: "flex", "flex-direction": "column", gap: "8px", "list-style": "none", padding: 0, margin: 0 }}>
                  <For each={questions()}>
                    {(row) => (
                      <li data-ef-question={row.criterionId} class={`ef-card${freshAnswers().has(row.criterionId) ? " ef-flash" : ""}`} style={{ display: "flex", "flex-direction": "column", gap: "6px", padding: "10px 12px" }}>
                        <div style={{ display: "flex", gap: "8px", "align-items": "flex-start" }}>
                          <span style={{ color: row.waiting ? "var(--ef-warn)" : "var(--ef-good)", "margin-top": "1px", display: "inline-flex" }}>{svg(row.waiting ? ICONS.clock : ICONS.check, 15)}</span>
                          <div class="text-12-medium text-text-strong" style={{ flex: "1" }}>{row.question}</div>
                        </div>
                        <div class="text-12-regular text-text-base" data-ef-answer-waiting={row.waiting ? "" : undefined} style={{ "margin-left": "23px", opacity: row.waiting ? 0.7 : 1, "font-style": row.waiting ? "italic" : "normal" }}>
                          {row.answer}
                        </div>
                        <Show when={row.marks.length > 0}>
                          <div style={{ display: "flex", gap: "5px", "flex-wrap": "wrap", "margin-left": "23px" }}>
                            <For each={row.marks}>{(mark) => <span class="ef-pill">{mark}</span>}</For>
                          </div>
                        </Show>
                        <Show
                          when={editing() === row.criterionId}
                          fallback={
                            <button
                              type="button"
                              class="ef-btn text-12-regular"
                              data-ef-change-answer={row.criterionId}
                              style={{ "align-self": "flex-start", "margin-left": "23px" }}
                              onClick={() => {
                                setEditing(row.criterionId);
                                setDraft(row.waiting ? "" : row.answer);
                                setNotice(undefined);
                              }}
                            >
                              {row.waiting ? "Answer" : "Change answer"}
                            </button>
                          }
                        >
                          <div style={{ display: "flex", "flex-direction": "column", gap: "6px", "margin-left": "23px" }}>
                            <textarea aria-label={`New answer to ${row.question}`} value={draft()} rows={2} onInput={(event) => setDraft(event.currentTarget.value)} style={{ width: "100%", "box-sizing": "border-box" }} />
                            <div style={{ display: "flex", gap: "8px" }}>
                              <button type="button" class="ef-btn text-12-medium" data-ef-save-answer onClick={() => save(row.criterionId)}>
                                Save answer
                              </button>
                              <button
                                type="button"
                                class="ef-btn text-12-regular"
                                onClick={() => {
                                  setEditing(null);
                                  setNotice(undefined);
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                            <Show when={notice()}>{(message) => <div class="text-12-regular text-text-weak">{message()}</div>}</Show>
                          </div>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </Show>
        </div>
      </section>
    </Show>
  );
}
