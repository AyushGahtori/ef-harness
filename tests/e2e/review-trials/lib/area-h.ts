import {
  AllowlistProxyServer,
  type PortLease,
} from "@ef-harness/sandbox";
import {
  NoSilentPaidFallbackGuard,
  evaluateScreenFallback,
  harnessCeilingPpm,
  pacing,
  siwc,
} from "@ef-harness/providers";
import { conformance } from "@ef-harness/runtime-adapters";
import {
  GEMINI_POLICY_NOTICE,
  anthropicPasteRejection,
  containsForbiddenProvider,
} from "@ef-harness/renderer";
import { forbiddenNeedles } from "./area-g.js";

export const AREA_H_EVIDENCE = [
  "anthropic-console-only",
  "gemini-off-no-profile",
  "no-forbidden-registry",
  "chatgpt-wire",
  "aimd-2-plus1-half",
  "personal-reserve",
  "no-silent-paid-fallback",
  "ten-probe-downgrade",
] as const;

function joined(parts: readonly string[]): string {
  return parts.join("");
}

function probe(id: conformance.ProbeId, status: conformance.ProbeStatus): conformance.ProbeResult {
  return { probeId: id, name: id, status, durationMs: 1, diagnostic: status };
}

export async function runAreaH(): Promise<string[]> {
  const evidence: string[] = [];
  const subscription = joined(["sk", "-ant", "-oat", "01", "example"]);
  const consoleKey = joined(["sk", "-ant", "-api", "01", "example"]);
  if (anthropicPasteRejection(subscription) === null) throw new Error("subscription token accepted");
  if (anthropicPasteRejection(consoleKey) !== null) throw new Error("console key rejected");
  evidence.push("anthropic-console-only");
  if (!GEMINI_POLICY_NOTICE.includes("stays off")) throw new Error("Gemini is not off by default");
  evidence.push("gemini-off-no-profile");
  const banned = forbiddenNeedles();
  const forbidden = banned[0] ?? "";
  if (!containsForbiddenProvider(forbidden) || containsForbiddenProvider("Anthropic Console")) {
    throw new Error("forbidden product entered the connection registry");
  }
  evidence.push("no-forbidden-registry");
  const wire = siwc.buildSiwcWireBody({
    scope: siwc.SIWC_DIRECT_SCOPE,
    max_output_tokens: 100,
    input: "hello",
  });
  if ("max_output_tokens" in wire) throw new Error("ChatGPT wire accepted max_output_tokens");
  if (siwc.pkceS256("verifier-value").length < 40) throw new Error("pkce challenge missing");
  evidence.push("chatgpt-wire");

  let now = 0;
  const aimd = new pacing.AimdConcurrencyRegulator({
    connectionMaxCap: 8,
    hardwareCap: 8,
    now: () => now,
    random: () => 0,
  });
  if (aimd.value !== pacing.AIMD_START_CWND) throw new Error("AIMD did not start at 2");
  now += pacing.AIMD_CLEAN_WINDOW_MS;
  const up = aimd.pulse();
  const halved = aimd.noteTransient429(0);
  if (!up.increased || up.cwnd !== 3 || halved.cwnd !== 1) throw new Error("AIMD was not 2/+1/÷2");
  evidence.push("aimd-2-plus1-half");

  const ceiling = harnessCeilingPpm(0.2);
  if (ceiling !== 800_000) throw new Error("personal reserve was not 20%");
  if (700_000 + 100_000 > ceiling) throw new Error("reserve blocked a legal grant");
  if (700_000 + 100_001 <= ceiling) throw new Error("workers consumed the personal reserve");
  evidence.push("personal-reserve");

  const plan = {
    id: "plan",
    label: "ChatGPT",
    provider: "openai",
    family: "gpt",
    billingClass: "subscription" as const,
    costRank: 0,
    costEstimate: "$0.00",
    status: "healthy" as const,
    routable: true,
  };
  const paid = {
    id: "paid",
    label: "API",
    provider: "openai",
    family: "gpt",
    billingClass: "pay_per_token" as const,
    costRank: 2,
    costEstimate: "$0.02",
    status: "healthy" as const,
    routable: true,
  };
  const guard = new NoSilentPaidFallbackGuard();
  const silent = evaluateScreenFallback(guard, {
    activeId: plan.id,
    candidateId: paid.id,
    reason: "window_exhausted",
    neverFallbackWithoutAsking: true,
    explicitFallbackOrder: [],
    spentMicroUsd: 0,
    incomingMicroUsd: 1,
    userConsent: false,
    connections: [plan, paid],
  });
  const explicit = evaluateScreenFallback(guard, {
    activeId: plan.id,
    candidateId: paid.id,
    reason: "window_exhausted",
    neverFallbackWithoutAsking: true,
    explicitFallbackOrder: [{ fromConnectionId: plan.id, toConnectionId: paid.id, capMicroUsd: 5_000_000 }],
    spentMicroUsd: 1,
    incomingMicroUsd: 1,
    userConsent: true,
    connections: [plan, paid],
  });
  if (silent.outcome !== "block" || explicit.outcome !== "allow") throw new Error("paid fallback was silent");
  evidence.push("no-silent-paid-fallback");

  const downgrader = new conformance.AutomaticTrustDowngrader();
  const passing = conformance.PROBE_IDS.map((id) => probe(id, "pass"));
  const failing = conformance.PROBE_IDS.map((id) => probe(id, id === "P02" ? "fail" : "pass"));
  const healthy = downgrader.decide({
    displayName: "lab",
    cliVersion: "1",
    wrapped: passing,
    stripped: null,
    readOnlyInspectionOnly: false,
    nativeResumeSupported: true,
  });
  const failed = downgrader.decide({
    displayName: "lab",
    cliVersion: "1",
    wrapped: failing,
    stripped: null,
    readOnlyInspectionOnly: false,
    nativeResumeSupported: true,
  });
  if (healthy.trust !== "conformance_verified" || healthy.probes.length !== 10) {
    throw new Error("conformance did not accept ten passing probes");
  }
  if (failed.trust === "conformance_verified" || failed.probes.length !== 10) {
    throw new Error("conformance did not downgrade");
  }
  evidence.push("ten-probe-downgrade");

  const portLease: PortLease = {
    port: 43_117,
    projectId: "review-trials",
    environment: "lab",
    leasedAt: 1_700_000_000_000,
    expiresAt: null,
  };
  const proxy = new AllowlistProxyServer({ portLease });
  try {
    await proxy.start();
    const endpoint = new URL(proxy.proxyUrl);
    if (endpoint.hostname !== "127.0.0.1" || endpoint.port === "9" || Number(endpoint.port) < 41_000) {
      throw new Error("product proxy defaulted to the blackhole port");
    }
  } finally {
    await proxy.stop();
  }

  const missing = AREA_H_EVIDENCE.filter((id) => !evidence.includes(id));
  if (missing.length > 0) throw new Error(`area H missing ${missing.join(",")}`);
  return evidence;
}
