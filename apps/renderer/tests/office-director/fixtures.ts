import { AStarTilePathfinder } from "../../src/office/director/a-star-tile-pathfinder.js";
import {
  DIRECTOR_LIMITS,
  OFFICE_ROOM_IDS,
  type OfficeRoomId,
} from "../../src/office/director/constants.js";
import { InMemoryOfficeCastProjector, LocalWalkableGridPort } from "../../src/office/director/ports.js";
import { TruthfulAnimationDirector } from "../../src/office/director/truthful-animation-director.js";
import { createSyntheticOfficeWalkableGrid } from "../../src/office/director/synthetic-walkable-grid.js";

export function directorFixture(agentIds: string[] = ["agent-a"]) {
  const cast = new InMemoryOfficeCastProjector();
  const grid = new LocalWalkableGridPort();
  for (const agentId of agentIds) {
    cast.seed({
      agentId,
      truthfulRoomId: "engineering-bullpen",
      statusIcon: "idle",
      health: "ok",
      stateTimestampMs: 0,
      urgent: false,
    });
  }
  const director = new TruthfulAnimationDirector({ cast, grid });
  return { cast, grid, director, pathfinder: new AStarTilePathfinder(grid.snapshot()) };
}

export function rapidBurstRooms(): OfficeRoomId[] {
  return [
    "engineering-bullpen",
    "qa-verification-lab",
    "integration-merge-bay",
    "shipping-dock",
    "break-room",
  ];
}

export { DIRECTOR_LIMITS, OFFICE_ROOM_IDS, createSyntheticOfficeWalkableGrid };