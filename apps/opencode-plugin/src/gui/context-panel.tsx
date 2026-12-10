/** @jsxImportSource solid-js */
import { createEffect, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import type { EfContextPanel, EfStatus } from "../rpc.js";
import {
  answerDraft,
  costLine,
  fillLine,
  fillPercent,
  questionRows,
  stageAndPhaseLine,
} from "./context-panel-view.js";
import { errorText } from "./error-text.js";

/** A status change waits this long before the panel reads again, so a burst of status pushes makes one read. */
const RELOAD_MS = 800;

const PANEL_BUTTON = {
  background: "transparent",
  border: "1px solid rgba(127, 127, 127, 0.35)",
  "border-radius": "6px",
  cursor: "pointer",
  padding: "4px 8px",
} as const;

export interface EfContextSectionProps {
  /** The folder of the session the Context tab shows. */
  readonly directory: () => string;
  /** The folder's last EF status; undefined until harnessd answers. */
  readonly status: () => EfStatus | undefined;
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
 * session or tab renders nothing. It shows the project's stage and phase, the build cost, the context fill, and every
 * discovery question asked with its answer, each with a Change answer action.
 */
export function EfContextSection(props: EfContextSectionProps): JSX.Element {
  const [panel, setPanel] = createSignal<EfContextPanel>();
  const [failure, setFailure] = createSignal<string>();
  const [editing, setEditing] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  const [notice, setNotice] = createSignal<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;
  onCleanup(() => {
    alive = false;
    clearTimeout(timer);
  });

  const reload = (): void => {
    if (!props.status()?.projectId) return;
    props.load(props.directory()).then(
      (value) => {
        if (!alive) return;
        setPanel(value);
        setFailure(undefined);
      },
      (error: unknown) => {
        if (alive) setFailure(errorText(error));
      },
    );
  };
  const scheduleReload = (): void => {
    clearTimeout(timer);
    timer = setTimeout(reload, RELOAD_MS);
  };

  // The first read, then one after each status change (a stage, a spend, a new answer).
  createEffect(
    on(
      () => props.status()?.sequence,
      () => scheduleReload(),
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

  const status = () => props.status();
  const rows = () => {
    const questions = panel()?.questions;
    return questions ? questionRows(questions) : [];
  };
  return (
    <Show when={status()?.projectId}>
      <section
        data-ef-context
        data-testid="ef-context"
        style={{ display: "flex", "flex-direction": "column", gap: "8px", padding: "12px 16px" }}
      >
        <div class="text-12-medium text-text-strong">
          {status()?.title ? `EF · ${status()?.title}` : "EF"}
        </div>
        <div class="text-12-regular text-text-weak" data-ef-context-stage>
          {status() ? `${stageAndPhaseLine(status()!)} · ${costLine(status()!)}` : "Loading…"}
        </div>
        <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
          <div
            role="meter"
            aria-label="Context fill"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={fillPercent(panel()?.fill ?? null) ?? undefined}
            data-ef-context-fill
            style={{
              height: "6px",
              "border-radius": "3px",
              overflow: "hidden",
              background: "rgba(127, 127, 127, 0.2)",
            }}
          >
            <div
              style={{
                width: `${String(fillPercent(panel()?.fill ?? null) ?? 0)}%`,
                height: "100%",
                background: "currentColor",
                opacity: 0.6,
              }}
            />
          </div>
          <div class="text-12-regular text-text-weak">{fillLine(panel()?.fill ?? null)}</div>
        </div>
        <Show when={failure()}>
          {(message) => (
            <div class="text-12-regular text-text-weak">
              Could not read the EF panel: {message()}
            </div>
          )}
        </Show>
        <div style={{ display: "flex", gap: "8px" }}>
          <button type="button" class="text-12-medium text-text-strong" data-ef-review style={PANEL_BUTTON} onClick={() => props.openPanel("review.open")}>
            Review changes
          </button>
          <button type="button" class="text-12-medium text-text-strong" data-ef-browse style={PANEL_BUTTON} onClick={() => props.openPanel("file.browse")}>
            Browse all files
          </button>
        </div>
        <div class="text-12-regular text-text-weak">Review changes needs a first git commit in this folder.</div>
        <Show when={(panel()?.files?.length ?? 0) > 0}>
          <div class="text-12-regular text-text-weak">Files EF created ({panel()?.files?.length})</div>
          <div data-ef-context-files style={{ display: "flex", "flex-direction": "column", gap: "2px", "max-height": "240px", "overflow-y": "auto", flex: "none" }}>
            <For each={panel()?.files}>
              {(file) => (
                <button
                  type="button"
                  class="text-12-regular text-text-base"
                  data-ef-file={file}
                  title={file}
                  onClick={() => props.openFile(file)}
                  style={{ "text-align": "left", background: "transparent", border: "none", cursor: "pointer", padding: "2px 0" }}
                >
                  {file.replace(".ef-harness/plans/", "")}
                </button>
              )}
            </For>
          </div>
        </Show>
        <div class="text-12-regular text-text-weak">Questions and answers</div>
        <Show
          when={panel()}
          fallback={<div class="text-12-regular text-text-weak">Loading questions…</div>}
        >
          <Show
            when={panel()?.questions !== null}
            fallback={
              <div class="text-12-regular text-text-weak">Questions are not reported yet.</div>
            }
          >
            <Show
              when={rows().length > 0}
              fallback={
                <div class="text-12-regular text-text-weak">
                  No discovery question has been asked yet.
                </div>
              }
            >
              <ul
                data-ef-context-questions
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  gap: "10px",
                  "list-style": "none",
                  padding: 0,
                  margin: 0,
                }}
              >
                <For each={rows()}>
                  {(row) => (
                    <li
                      data-ef-question={row.criterionId}
                      style={{ display: "flex", "flex-direction": "column", gap: "4px" }}
                    >
                      <div class="text-12-medium text-text-strong">{row.question}</div>
                      <div
                        class="text-12-regular text-text-base"
                        data-ef-answer-waiting={row.waiting ? "" : undefined}
                      >
                        {row.answer}
                      </div>
                      <Show when={row.marks.length > 0}>
                        <div class="text-12-regular text-text-weak">{row.marks.join(" · ")}</div>
                      </Show>
                      <Show
                        when={editing() === row.criterionId}
                        fallback={
                          <button
                            type="button"
                            data-ef-change-answer={row.criterionId}
                            style={{
                              "align-self": "flex-start",
                              background: "transparent",
                              border: "none",
                              cursor: "pointer",
                              color: "inherit",
                              opacity: 0.8,
                              padding: 0,
                            }}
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
                        <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                          <textarea
                            aria-label={`New answer to ${row.question}`}
                            value={draft()}
                            rows={2}
                            onInput={(event) => setDraft(event.currentTarget.value)}
                            style={{ width: "100%", "box-sizing": "border-box" }}
                          />
                          <div style={{ display: "flex", gap: "8px" }}>
                            <button
                              type="button"
                              data-ef-save-answer
                              onClick={() => save(row.criterionId)}
                            >
                              Save answer
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditing(null);
                                setNotice(undefined);
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                          <Show when={notice()}>
                            {(message) => (
                              <div class="text-12-regular text-text-weak">{message()}</div>
                            )}
                          </Show>
                        </div>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
        </Show>
      </section>
    </Show>
  );
}
