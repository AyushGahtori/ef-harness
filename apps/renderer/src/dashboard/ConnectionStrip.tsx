import { useEffect, useState } from "react";
import { reconnectText, type LinkState } from "../shell/link-state.js";

/** Says the screen is out of date and for how long. Nothing is shown while connected. */
export function ConnectionStrip({ link }: { readonly link: LinkState | undefined }) {
  const offline = link?.offline === true;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!offline) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [offline]);
  if (!offline) return null;
  return (
    <div className="ef-offline-strip" role="status">
      {reconnectText(link.lastUpdateAtMs, now)}
    </div>
  );
}
