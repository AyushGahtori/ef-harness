import { ELECTRON_RENDERER_SECURITY, securityPolicyFindings } from "@ef-harness/renderer";

/** Electron hardening read from the renderer shell policy (Tasks 122–123). */

export interface WindowSecurityProfile {
  readonly label: string;
  readonly nodeIntegration: boolean;
  readonly contextIsolation: boolean;
  readonly sandbox: boolean;
  readonly csp: string;
  readonly partition?: string;
  readonly preloadApis: number;
}

const STRICT_CSP = "default-src 'self'";

export function expectedProfiles(): readonly WindowSecurityProfile[] {
  return [
    {
      label: "main",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      csp: STRICT_CSP,
      preloadApis: 0,
    },
    {
      label: "pop-out",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      csp: STRICT_CSP,
      preloadApis: 0,
    },
    {
      label: "preview-webview",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      csp: STRICT_CSP,
      partition: "persist:ef-preview-audit",
      preloadApis: 0,
    },
  ];
}

export function auditElectronProfiles(faults?: { weakCsp?: boolean; privilegedPreload?: boolean }): {
  readonly profiles: readonly WindowSecurityProfile[];
  readonly ok: boolean;
} {
  const policy = ELECTRON_RENDERER_SECURITY;
  const findings = securityPolicyFindings();
  const profiles = expectedProfiles().map((row) => {
    const base = {
      ...row,
      nodeIntegration: policy.nodeIntegration,
      contextIsolation: policy.contextIsolation,
      sandbox: policy.sandbox,
      csp: policy.contentSecurityPolicy,
    };
    if (row.label === "preview-webview" && faults?.privilegedPreload) {
      return { ...base, preloadApis: 1 };
    }
    if (faults?.weakCsp) {
      return { ...base, csp: "default-src *" };
    }
    return base;
  });
  const ok =
    findings.length === 0 &&
    profiles.every(
      (row) =>
        !row.nodeIntegration &&
        row.contextIsolation &&
        row.sandbox &&
        row.csp === STRICT_CSP &&
        row.preloadApis === 0,
    );
  return { profiles, ok };
}