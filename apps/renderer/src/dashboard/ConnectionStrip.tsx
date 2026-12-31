import { useEffect, useState } from "react";
import { connectionFailure, CONNECT_DEADLINE_MS, type LinkState } from "../shell/link-state.js";

export interface ConnectionProblem {
  readonly title: string;
  readonly detail: string;
  readonly retry: () => void;
}

/** Null while connected or still trying. The wait starts again with each new start-up step and each Try again. */
export function useConnectionProblem(link: LinkState | undefined, onRetry: () => void): ConnectionProblem | null {
  const offline = link?.offline === true;
  const progress = `${String(offline)}|${link?.backend?.state ?? ""}|${link?.backend?.step ?? ""}`;
  const [retries, setRetries] = useState(0);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    if (!offline) return undefined;
    const timer = setTimeout(() => setExpired(true), CONNECT_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [offline, progress, retries]);
  const failure = connectionFailure(link, expired ? CONNECT_DEADLINE_MS : 0);
  if (!failure) return null;
  return {
    ...failure,
    retry: () => {
      setRetries((count) => count + 1);
      (globalThis as { efHost?: { retryBackend?: () => void } }).efHost?.retryBackend?.();
      onRetry();
    },
  };
}

/** Shown only once connecting has really failed. Until then the status pill is the one sign of it. */
export function ConnectionStrip({ problem }: { readonly problem: ConnectionProblem | null }) {
  if (!problem) return null;
  return (
    <div className="ef-offline-strip" role="alert">
      <span>
        <strong>{problem.title}</strong> {problem.detail}
      </span>
      <button type="button" className="ef-btn" onClick={problem.retry}>
        Try again
      </button>
    </div>
  );
}

/** Calm shapes where the page will be, until the first answer. */
export function Placeholder() {
  return (
    <div className="ef-placeholder" data-placeholder="true" aria-hidden="true">
      <div className="ef-placeholder-block tall" />
      <div className="ef-placeholder-row">
        <div className="ef-placeholder-block" />
        <div className="ef-placeholder-block" />
        <div className="ef-placeholder-block" />
      </div>
      <div className="ef-placeholder-block" />
    </div>
  );
}
