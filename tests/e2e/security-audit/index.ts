export { FinalSecurityPrivacyAuditSuite, runSecurityAudit, writeCertificationArtifacts } from "./runner.js";
export { SecurityAuditCertificationReportWriter, buildReport, renderScorecard, signReport } from "./report.js";
export { RedTeamSecuritySuiteRunner, runRedTeamGate, runRedTeamSuite } from "./ports/red-team.js";
export { SecretPurgeEngine } from "./ports/secret-purge.js";
export { WindowsDpapiSecretsVault } from "./ports/dpapi-vault.js";
export type { SecurityAuditCertificationReport, PillarVerdict, RunOptions } from "./types.js";
export { REPORT_SCHEMA } from "./constants.js";