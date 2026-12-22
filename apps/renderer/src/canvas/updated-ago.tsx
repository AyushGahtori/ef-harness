import { useEffect, useState } from "react";

/** "Updated 5s ago": how old the drawing is. It counts from when the data on screen last changed. */
export function UpdatedAgo({ changed }: { readonly changed: unknown }) {
  const [at, setAt] = useState(() => Date.now());
  const [now, setNow] = useState(at);
  useEffect(() => {
    const time = Date.now();
    setAt(time);
    setNow(time);
  }, [changed]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  const age = seconds < 5 ? "just now" : seconds < 60 ? `${String(seconds)}s ago` : `${String(Math.floor(seconds / 60))}m ago`;
  return <span className="ef-canvas-updated">Updated {age}</span>;
}
