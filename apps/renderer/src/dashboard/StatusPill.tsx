import type { RunStatus } from "../shell/run-status.js";

/** The one way a status is drawn: a dot and its words, coloured by tone. */
export function StatusPill({ status }: { readonly status: RunStatus }) {
  return (
    <span className="ef-pill-badge ef-status" data-status={status.key} data-tone={status.tone} role="status">
      <span className={status.busy ? "ef-status-spinner" : "ef-status-dot"} aria-hidden="true" />
      {status.label}
    </span>
  );
}
