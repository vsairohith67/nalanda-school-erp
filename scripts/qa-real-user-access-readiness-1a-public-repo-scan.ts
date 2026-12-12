import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { reviewedBiometricCompanionPublicSources } from "./reviewed-biometric-companion-publication";
import { reviewedV1IntegrationPublicSources } from "./reviewed-v1-integration-publication";

const root = process.cwd();
const required = [
  "docs/REAL_USER_ACCESS_READINESS.md",
  "docs/evidence/REAL_USER_ACCESS_READINESS_1A_CLEARANCE.md",
  "docs/prompts/REAL_USER_ACCESS_ACTIVATION_1B.md",
  "lib/real-user-access/catalogue.ts",
  "lib/real-user-access/invitations.ts",
  "lib/real-user-access/webauthn.ts",
  "scripts/qa-real-user-access-readiness-1a-copied-db.ts",
  "tests/real-user-access-readiness-1a.test.ts"
];
const prohibitedExtensions = new Set([".db", ".sqlite", ".sqlite3", ".bak", ".dump", ".zip", ".7z", ".rar", ".pem", ".key", ".pfx", ".p12", ".exe", ".msi", ".msix", ".apk", ".ipa", ".png", ".jpg", ".jpeg", ".gif", ".svg"]);
const textExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".sql", ".yml", ".yaml", ".toml", ".txt", ".ps1"]);
const allowedRoots = ["app", "components", "config", "deploy/portable", "docs", "lib", "prisma", "scripts", "tests", "tools/release-evidence", ".github/workflows"];
const allowedRootFiles = new Set(["apps/nalanda-biometric-bridge/package.json","apps/nalanda-cross-platform/package.json","middleware.ts","package.json","pnpm-lock.yaml","Dockerfile","deploy/portable/Caddyfile","next.config.ts","tsconfig.tools-qa-support.json","pnpm-workspace.yaml","vitest.config.ts"]);
// RECOVERY-WINDOWS-AUTH-LIFECYCLE-1A admits these exact reviewed source files.
// Binary/secret/contact checks below still apply; no package/cache subtree is admitted.
for (const file of ["src-tauri/Cargo.lock", "src-tauri/Cargo.toml", "src/App.tsx", "src/auth.ts", "src/auth-lifecycle.test.ts", "src/native.ts", "src/native-vault-contract.test.ts"]) allowedRootFiles.add(`apps/nalanda-cross-platform/${file}`);
// Reviewed reference-observation source/tests only. No binary, vault, cache,
// private reference payload, or broad native-subtree exception is admitted.
for (const file of ["src/offline-adapter.ts", "src/reference-refresh.ts", "src/reference-refresh.test.ts"]) allowedRootFiles.add(`apps/nalanda-cross-platform/${file}`);
// W1B's reviewed native trust consumer; still scanned as text for every secret/contact rule.
for (const file of ["src-tauri/build.rs", "src-tauri/src/lib.rs", "src-tauri/src/qa_profile.rs"]) allowedRootFiles.add(`apps/nalanda-cross-platform/${file}`);
// FA1-FA4 exact reviewed source/test registration; every content check still applies.
for (const file of ["src-tauri/src/qa_observation.rs", "src-tauri/src/qa_privacy.js", "src/App-lifecycle.test.tsx", "src/vault-unlock.test.ts", "src/vault-unlock.ts"]) allowedRootFiles.add(`apps/nalanda-cross-platform/${file}`);
// NATIVE-DEVICE-COMPLETION-1B: exact reviewed native test sources only.
// Existing binary, content, contact and size checks still apply to every file.
for (const file of ["tests/native/android.ts", "tests/native/android.test.ts", "tests/native/execute.ts", "tests/native/diagnostics.ts", "tests/native/component.mjs", "tests/native/NativeJourney.swift", "tests/native/NativeJourney.xcodeproj/project.pbxproj", "tests/native/NativeJourney.xcodeproj/xcshareddata/xcschemes/NativeJourney.xcscheme", "tests/native/android-hint-reader.ts", "tests/native/android-hint-reader.test.ts", "tests/native/android-hint-reader/AndroidManifest.xml", "tests/native/android-hint-reader/SnapshotInstrumentation.java", "tests/native/android-hint-reader/OwnedHelperApkVerifier.java"]) allowedRootFiles.add(`apps/nalanda-cross-platform/${file}`);
// Exact source admission only; complete content checks remain in the scan loop.
for (const file of reviewedBiometricCompanionPublicSources) allowedRootFiles.add(file);
// Exact independently reviewed 2A test-control sources only; every existing
// binary, size, secret and contact check remains in the complete scan loop.
for (const file of [
  "apps/nalanda-biometric-bridge/scripts/owned-test-job.cs",
  "apps/nalanda-biometric-bridge/scripts/owned-test-observer.mjs",
  "apps/nalanda-biometric-bridge/scripts/controlled-tests.ps1",
  "apps/nalanda-biometric-bridge/scripts/harmless-timeout-child.mjs",
  "apps/nalanda-biometric-bridge/scripts/run-controlled-tests.mjs",
  "apps/nalanda-biometric-bridge/scripts/controlled-test-contract.mjs",
  "apps/nalanda-biometric-bridge/scripts/controlled-test-contract.test.mjs"
] as const) {
  if (!reviewedV1IntegrationPublicSources.includes(file)) throw new Error("REVIEWED_OWNED_TEST_SOURCE_REGISTRATION_REQUIRED");
  allowedRootFiles.add(file);
}

// Exact reviewed declaration receives full text checks, not an extension bypass.
allowedRootFiles.add("scripts/portable/native-minimum-compile.d.mts");
allowedRootFiles.add("scripts/portable/windows-compiler-ci.d.mts");
// Exact independently reviewed Save observation source; all content checks remain.
allowedRootFiles.add("apps/nalanda-cross-platform/src/draft-save-observation.ts");
allowedRootFiles.add("apps/nalanda-cross-platform/src/styles.css");
// Exact native money parser and its focused tests retain all text and content checks.
allowedRootFiles.add("apps/nalanda-cross-platform/src/domain.ts");
allowedRootFiles.add("apps/nalanda-cross-platform/src/domain.test.ts");
const secretPatterns: Array<[string, RegExp]> = [
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["database-credential-url", /\b(?:postgres(?:ql)?|mysql):\/\/[^\s:'"/]+:[^\s@'"/]{8,}@/i],
  ["logged-auth-secret", /(?:console\.(?:log|error|warn)|details\s*:)[^\n]{0,120}(?:activationToken|challengeToken|oneTimeToken|recoveryCode|provisioningUri|secretEnvelope)\b/i]
];

async function main() {
  for (const relative of required) if (!(await stat(path.join(root, relative))).isFile()) throw new Error(`REQUIRED_ARTIFACT_MISSING:${relative}`);
  const changed = [...new Set([
    ...execFileSync("git", ["diff", "--name-only", "origin/main"], { cwd: root, encoding: "utf8" }).split(/\r?\n/),
    ...execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split(/\r?\n/)
  ].filter(Boolean))];
  const failures: string[] = [];
  for (const relative of changed) {
    const normalized = relative.replaceAll("\\", "/");
    if (!allowedRoots.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)) && !allowedRootFiles.has(normalized)) failures.push(`${normalized}:out-of-scope`);
    if (prohibitedExtensions.has(path.extname(normalized).toLowerCase())) failures.push(`${normalized}:private-or-binary-artifact`);
    if (!textExtensions.has(path.extname(normalized).toLowerCase()) && !allowedRootFiles.has(normalized)) continue;
    const absolute = path.join(root, relative);
    const metadata = await stat(absolute);
    if (!metadata.isFile() || metadata.size > 5 * 1024 * 1024) { failures.push(`${normalized}:unsafe-or-oversized`); continue; }
    const source = await readFile(absolute, "utf8");
    for (const [label, pattern] of secretPatterns) if (pattern.test(source)) failures.push(`${normalized}:${label}`);
    for (const match of source.matchAll(/\b[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})\b/gi)) {
      const domain = match[1].toLowerCase();
      if (!(domain === "example.com" || domain.endsWith(".example") || domain.endsWith(".test") || domain.endsWith(".invalid"))) failures.push(`${normalized}:non-synthetic-email-domain:${domain}`);
    }
  }
  if (failures.length) throw new Error(`REAL_USER_ACCESS_PUBLIC_REPO_SCAN_FAILED\n${failures.join("\n")}`);
  process.stdout.write(`${JSON.stringify({ result: "REAL_USER_ACCESS_PUBLIC_REPO_SCAN_PASSED", changedFiles: changed.length, requiredArtifacts: required.length, binaryArtifacts: 0, candidateSecrets: 0, realContacts: 0, realUsersActivated: false })}\n`);
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : "REAL_USER_ACCESS_PUBLIC_REPO_SCAN_FAILED"}\n`); process.exitCode = 1; });
