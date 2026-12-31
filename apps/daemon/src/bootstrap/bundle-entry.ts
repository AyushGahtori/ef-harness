/**
 * The entry of the daemon bundle (harnessd.mjs). The backend is one large file, and nothing in a file runs until all of it
 * is read and compiled. So this small one writes the boot record and begins the start-time query (boot-line), and only
 * then loads the backend, from harnessd-app.mjs beside it.
 */
import "./boot-line.js";
import { defaultProfileDir } from "./paths.js";
import { startupTrace } from "./startup-trace.js";

startupTrace(defaultProfileDir(process.env), "entry");
// Not a literal: the bundler must leave this import to run time.
const app: string = "./harnessd-app.mjs";
const { main, reportMainFailure } = (await import(app)) as typeof import("./harnessd-main.js");
main().catch((error: unknown) => reportMainFailure(error));
