import type { ProjectStateDb } from "../state-db/project-state-db.js";
import { SwarmEventsRepo } from "./repo.js";

/**
 * Bind the swarm event log to an open `ProjectStateDb` writer. The repo does not close the handle
 * and does not open a second database.
 */
export function bindSwarmEvents(stateDb: ProjectStateDb): SwarmEventsRepo {
  return new SwarmEventsRepo(stateDb.writer);
}
