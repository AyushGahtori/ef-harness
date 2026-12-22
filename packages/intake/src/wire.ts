import path from "node:path";
import type { CasBlobStore as DbCasBlobStore } from "@ef-harness/db";
import { createHostSandboxSelector } from "@ef-harness/sandbox";
import type { SandboxedDocumentConverterOptions } from "./converters/sandboxed-document-converter.js";
import { converterWorkerFiles, SandboxedDocumentConverter } from "./converters/sandboxed-document-converter.js";
import { DbCasBlobStoreAdapter } from "./converters/ports/db-cas-store.js";
import { bindHarnessRun, HarnessRunSandboxRunner, type HarnessRunBinding } from "./converters/ports/harness-run-runner.js";

export interface HarnessDocumentConverter {
  readonly converter: SandboxedDocumentConverter;
  readonly harness: HarnessRunBinding;
}

/**
 * Production converter: raw bytes go to `CasBlobStore` and the worker runs
 * inside `HarnessRunEngine`. Unit tests inject their own runner instead.
 */
export function createHarnessDocumentConverter(options: {
  readonly cas: DbCasBlobStore;
  readonly holderId: string;
  readonly artifactRoot: string;
}): HarnessDocumentConverter {
  // Without an isolation selector the engine refuses every command ("No sandbox tier can run this command").
  const harness = bindHarnessRun(options.artifactRoot, { isolation: createHostSandboxSelector(), trustedNodeFiles: converterWorkerFiles() });
  const converterOptions: SandboxedDocumentConverterOptions = {
    cas: new DbCasBlobStoreAdapter(options.cas, options.holderId),
    runner: new HarnessRunSandboxRunner(harness.engine, harness.artifacts, path.join(options.artifactRoot, "attempts")),
  };
  return {
    converter: new SandboxedDocumentConverter(converterOptions),
    harness,
  };
}
