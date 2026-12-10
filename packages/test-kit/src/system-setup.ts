// Setup file for the system project: the same per-file hooks as the fast tier, without the open-handle check (the system
// tier keeps shared resources open on purpose).
import { registerTestKitHooks } from "./setup-hooks.js";

registerTestKitHooks({ openHandles: false });
