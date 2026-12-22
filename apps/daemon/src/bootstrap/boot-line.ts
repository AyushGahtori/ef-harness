/** The first thing the backend does, before anything heavy is loaded (S2): say that it has begun. Import it first. */
import { writeBoot } from "../lifecycle/beacon.js";
import { defaultProfileDir } from "./paths.js";

if (process.argv[1]?.includes("harnessd-main")) writeBoot(defaultProfileDir(process.env), "loading");
