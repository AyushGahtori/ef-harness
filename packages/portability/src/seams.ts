import { packageIdentity as contractsIdentity } from "@ef-harness/shared-contracts";
import { packageIdentity as observabilityIdentity } from "@ef-harness/shared-observability";
import { packageIdentity as dbIdentity } from "@ef-harness/db";
import { packageIdentity as gitIdentity } from "@ef-harness/git-engine";
import { packageIdentity as plannerIdentity } from "@ef-harness/planner";
import { packageIdentity as steeringIdentity } from "@ef-harness/steering";
import { packageIdentity as governorIdentity } from "@ef-harness/governor";
import { packageIdentity as providersIdentity } from "@ef-harness/providers";
import { packageIdentity as shipIdentity } from "@ef-harness/ship-deploy";

export function portabilityDependencySeams(): readonly string[] {
  return [
    contractsIdentity().name,
    observabilityIdentity().name,
    dbIdentity().name,
    gitIdentity().name,
    plannerIdentity().name,
    steeringIdentity().name,
    governorIdentity().name,
    providersIdentity().name,
    shipIdentity().name,
  ];
}
