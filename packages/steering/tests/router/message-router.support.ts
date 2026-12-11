// Shared helpers for the message router tests (not a test file).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { DuplicateMessageConflictError } from "../../src/router/errors.js";
import { escapeProvenance, renderRouterPrompt } from "../../src/router/prompt.js";
import {
  RecordingDispatch,
  RecordingHolds,
  RecordingKernel,
  openSteeringRouter,
  parseRouterV1,
  type InputStartFocus,
  type RouterModelPort,
  type RouterPrompt,
  type SteeringMessageRouter,
  type SubmitMessageInput,
} from "../../src/router/index.js";

export const openRouters: SteeringMessageRouter[] = [];
export const tempDirs: string[] = [];

export function cleanupRouters(): void {
  for (const router of openRouters.splice(0)) router.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function focus(partial: Partial<InputStartFocus> = {}): InputStartFocus {
  return {
    activeTab: partial.activeTab ?? "canvas",
    selectedCanvasNodeIds: partial.selectedCanvasNodeIds ?? [],
    openQuestionCardId: partial.openQuestionCardId ?? null,
    openQuestionOptionsVersion: partial.openQuestionOptionsVersion ?? null,
    focusedFeatureId: partial.focusedFeatureId ?? null,
    inspectedTaskId: partial.inspectedTaskId ?? null,
    ...(partial.previewSelectedElement ? { previewSelectedElement: partial.previewSelectedElement } : {}),
  };
}

export function harness(options: { model?: RouterModelPort; stateDbPath?: string; budget?: number | null } = {}) {
  const kernel = new RecordingKernel();
  const dispatch = new RecordingDispatch(
    options.budget === undefined ? { spentMicroUsd: () => 1_250_000 } : { spentMicroUsd: () => options.budget ?? null },
  );
  const holds = new RecordingHolds();
  const router = openSteeringRouter({
    ...(options.stateDbPath ? { stateDbPath: options.stateDbPath } : {}),
    ...(options.model ? { model: options.model } : {}),
    kernel,
    dispatch,
    holds,
  });
  openRouters.push(router);
  return { router, kernel, dispatch, holds };
}

export function seedKitchen(router: SteeringMessageRouter): void {
  const catalog = router.catalog;
  if (!catalog) throw new Error("expected the local catalog");
  catalog.upsert({
    id: "R-Cutoff",
    kind: "rule",
    title: "Cutoff rule",
    text: "orders close at 11:00",
    status: "active",
  });
  catalog.upsert({
    id: "R-Header",
    kind: "rule",
    title: "Header size",
    text: "header typography",
    status: "active",
  });
  catalog.upsert({
    id: "F-Orders",
    kind: "feature",
    title: "Orders",
    text: "order summary layout and csv export",
    status: "active",
    working: true,
  });
  catalog.upsert({
    id: "F-Reports",
    kind: "feature",
    title: "Reports",
    text: "report summary layout for the weekly pack",
    status: "active",
    working: true,
  });
  catalog.upsert({
    id: "F-Inventory",
    kind: "feature",
    title: "Inventory",
    text: "inventory csv export",
    status: "active",
    working: true,
  });
  catalog.upsert({
    id: "F-Kitchen",
    kind: "feature",
    title: "Kitchen",
    text: "kitchen list for the pass",
    status: "active",
    working: true,
  });
  catalog.upsert({
    id: "F-Email",
    kind: "feature",
    title: "Email",
    text: "email delivery for tickets",
    status: "active",
  });
  catalog.upsert({
    id: "Q-Auth",
    kind: "question",
    title: "Auth question",
    text: "who can edit orders",
    status: "open",
  });
  catalog.upsert({
    id: "Q-Budget",
    kind: "question",
    title: "Budget question",
    text: "what is the spend cap",
    status: "open",
  });
  catalog.upsert({
    id: "C-014",
    kind: "rule",
    title: "Contract 014",
    text: "delivery window",
    status: "active",
  });
  catalog.upsert({
    id: "T-Orders",
    kind: "task",
    title: "Build orders page",
    text: "running orders task",
    status: "running",
    featureId: "F-Orders",
    working: true,
  });
}

export function message(partial: Partial<SubmitMessageInput> & Pick<SubmitMessageInput, "messageId" | "text">): SubmitMessageInput {
  return {
    origin: partial.origin ?? "chat_composer",
    messageId: partial.messageId,
    text: partial.text,
    ...(partial.draftId ? { draftId: partial.draftId } : {}),
    ...(partial.explicitAction ? { explicitAction: partial.explicitAction } : {}),
    ...(partial.receivedAt !== undefined ? { receivedAt: partial.receivedAt } : {}),
  };
}
