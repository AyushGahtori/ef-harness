/** The first thing the backend does, before anything heavy is loaded (S2): say that it has begun. Import it first. */
// The subpath, not the package: this must not load the database package ahead of everything else.
// eslint-disable-next-line ef/layer-boundary
import { resolveOwnProcessStartTime } from "@ef-harness/db/state-db/process-identity.js";
import { writeBoot } from "../lifecycle/beacon.js";
import { defaultProfileDir } from "./paths.js";

if (process.argv[1]?.includes("harnessd-main")) writeBoot(defaultProfileDir(process.env), "loading");

// The databases need this process's OS start time, which takes most of a second to ask for on Windows. Ask now (the
// built daemon or its bundle only), so the answer arrives while the rest loads. startup awaits the same query.
if (/harnessd(-main\.(ts|js)|\.mjs)$/.test(process.argv[1] ?? "")) void resolveOwnProcessStartTime();
