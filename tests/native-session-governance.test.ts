import { beforeAll, beforeEach, afterEach, afterAll, describe, it, expect, vi, type TestContext } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID, randomBytes, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync, readdirSync, lstatSync, existsSync } from "node:fs";
import { DatabaseSync, backup } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { defaultPermissionMatrix } from "../lib/role-permissions";
import { createPersistedSession, resolvePersistedSession } from "../lib/auth-sessions";
import { beginTotpEnrollment, confirmTotpEnrollment } from "../lib/real-user-access/mfa-service";
import { generateTotpForSyntheticQa } from "../lib/real-user-access/totp";
import { createStepUpChallenge, completeStepUpChallenge } from "../lib/real-user-access/step-up";
import { boundAuthEnvironment } from "../lib/real-user-access/login-mfa";
import { nativeSessionRevocationAction, revokeGovernedNativeSession, parseNativeSessionRevocation, NATIVE_ADMIN_REVOCATION_EVENT } from "../lib/native-app/session-governance";
import { createNativeAuthRequest, authorizeNativeRequest, exchangeNativeAuthorization, refreshNativeSession, resolveNativeSession, pkceChallenge, nativeBrowserProofMessage, nativeExchangeProofMessage, nativeRefreshProofMessage } from "../lib/native-app/auth";
import { publicJwkHash, sha256Hex } from "../lib/offline-sync/device-trust";
import { POST } from "../app/api/native-auth/sessions/[id]/revoke/route";
import { configuredTrace } from "./helpers/service-trace";
import { createNamedUser, mutateNamedUser } from "../lib/iam/users";
import { evaluateEffectivePermission } from "../lib/iam/effective-access";
import { isOperationalReleaseFeatureEnabled, REAL_USER_ACCESS_READINESS_FEATURE } from "../lib/release-feature-flag-runtime";
import { hashPassword } from "../lib/password";
import { operationPolicy } from "../lib/security-resilience";
import { NativeGovernanceFixtureLifetime } from "./helpers/native-governance-fixture-lifetime";
import type { NativeReferenceFixtureScope } from "./helpers/native-reference-fixture-lifetime";

// ISOLATED_SERVICE_OR_ROUTE: generated protocol inputs, real crypto, sessions,
// MFA, step-up, permission, credential validators and transactions. No server,
// admitted image, observed OS callback or Windows execution is claimed.
const harness = vi.hoisted(() => ({ db: null as any, cookie: undefined as string | undefined, enabled: true, trace: null as any }));
vi.mock("../lib/prisma", () => ({ prisma: new Proxy({}, { get: (_t, key) => { const v = harness.db[key]; return typeof v === "function" ? v.bind(harness.db) : v; } }) }));
vi.mock("../lib/native-app/feature-flag", () => ({ NATIVE_APP_ID: "com.nalandaps.erp", NATIVE_REDIRECT_URI: "nalandaps-erp://auth/callback", nativeAppEnabled: () => harness.enabled, nativeDataScopeEnabled: () => harness.enabled, operationalNativeAppEnabled: () => harness.enabled }));
// Observers delegate every actual query/transaction/decision unchanged.
vi.mock("../lib/native-app/session-governance", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/native-app/session-governance")>();
  const { observeRevocation } = await import("./helpers/native-decision-trace");
  return { ...actual, revokeGovernedNativeSession: (client: any, ...args: any[]) => observeRevocation(harness.trace, actual.revokeGovernedNativeSession, client, ...args) };
});
vi.mock("../lib/iam/effective-access", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/iam/effective-access")>();
  const { observeDecision } = await import("./helpers/native-decision-trace");
  return { ...actual, evaluateEffectivePermission: (client: any, input: any) => observeDecision(actual.evaluateEffectivePermission, client, input) };
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: harness.cookie }) }) }));
const trace = configuredTrace("native"); harness.trace = trace;
const root = mkdtempSync(path.join(tmpdir(), "nalanda-session-governance-")), identity = lstatSync(root), schema = `nsg_${randomUUID().replaceAll("-", "")}`, postgres = process.env.DATABASE_PROVIDER === "postgresql";
let db: PrismaClient;
const fixtureLifetime = new NativeGovernanceFixtureLifetime();
const caseSpans = new WeakMap<TestContext["task"], number>();
function finishCase(task: TestContext["task"]) {
  const span = caseSpans.get(task);
  if (span === undefined) return; // Admission refusal owns no span to close.
  const state = task.result?.state;
  if (state !== "pass" && state !== "fail") throw Error("NATIVE_GOVERNANCE_RESULT_UNSETTLED");
  trace.end(span, state === "fail"); trace.result(state);
  caseSpans.delete(task);
}
beforeEach(context => {
  fixtureLifetime.assertIdle(); // Before trace/global/harness setup for another case.
  const task = context.task, span = trace.begin("test_case");
  caseSpans.set(task, span);
  const purpose = task.name.startsWith("audit failure rolls back") ? "DECLARED_ROLLBACK_AND_ROUTE_CONTROL" : task.name.startsWith("reauthorizes absent/inactive") ? "EXPLICIT_DENY_CONTROL" : "GOVERNANCE_CONTROLS";
  trace.emit("TEST_CONTRACT", "test_case", span, 0, null, { case: trace.label(task.id), purpose });
});
afterEach(context => {
  // The observed table's one existing finish hook owns both actual body
  // settlement and this original task's trace. Other cases keep afterEach close.
  if (!fixtureLifetime.owns(context.task)) finishCase(context.task);
});
function fixtureStep<T>(scope: NativeReferenceFixtureScope | undefined, action: () => Promise<T>, phase?: Parameters<NativeReferenceFixtureScope["step"]>[1]) {
  return scope ? scope.step(action, phase) : action();
}
const opaque = () => randomBytes(32).toString("base64url");
beforeAll(async () => {
  const span = trace.begin("setup");
  try {
  let url = "file:" + path.join(root, "synthetic.db").replaceAll("\\", "/");
  if (postgres) {
    expect(process.env.CI).toBe("true"); expect(process.env.POSTGRES_READINESS_SYNTHETIC_QA).toBe("1");
    const target = new URL(process.env.DATABASE_URL!); target.searchParams.set("schema", schema); url = target.toString();
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy", "--schema", "prisma/postgresql/schema.prisma"], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: "pipe" });
  } else {
    const sql = new DatabaseSync(":memory:");
    try { for (const migration of readdirSync("prisma/migrations", { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()) sql.exec(readFileSync(path.join("prisma/migrations", migration, "migration.sql"), "utf8")); expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]); await backup(sql, path.join(root, "synthetic.db")); } finally { sql.close(); }
  }
  db = new PrismaClient({ datasourceUrl: url }); harness.db = db;
  vi.stubEnv("DATABASE_URL", url); vi.stubEnv("AUTH_SECRET", opaque() + opaque()); vi.stubEnv("APP_ORIGIN", "https://synthetic.invalid");
  vi.stubEnv("AUTH_BOUND_ENVIRONMENT", "SYNTHETIC_SERVICE");
  vi.stubEnv("AUTH_MFA_KEYRING_JSON", JSON.stringify({ active: "QA", keys: { QA: randomBytes(32).toString("base64") } }));
  await db.rolePermission.createMany({ data: Object.entries(defaultPermissionMatrix()).flatMap(([role, entries]) => Object.entries(entries).map(([permission, enabled]) => ({ role, permission, enabled }))) });
  trace.end(span);
  } catch (error) { trace.end(span, true); trace.result("fail"); throw error; }
}, 60_000);
afterAll(() => fixtureLifetime.close(async () => {
  const span = trace.begin("cleanup");
  try {
  if (db) { if (postgres) await db.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); await db.$disconnect(); }
  const current = lstatSync(root); expect(current.isSymbolicLink()).toBe(false); expect(current.ino).toBe(identity.ino); expect(current.dev).toBe(identity.dev); expect(path.dirname(path.resolve(root))).toBe(path.resolve(tmpdir())); rmSync(root, { recursive: true }); expect(existsSync(root)).toBe(false); trace.end(span);
  } catch (error) { trace.end(span, true); trace.result("fail"); throw error; } finally { vi.useRealTimers(); vi.unstubAllEnvs(); trace.close(); }
}));
async function user(role = "SUPER_ADMIN", scope?: NativeReferenceFixtureScope) {
  // Only the dependent direct fixture writes share this commit. Actual session,
  // MFA and native services remain independent after committed preparation.
  const { u, assignment } = await fixtureStep(scope, () => db.$transaction(async tx => {
    const u = await tx.user.create({ data: { username: `synthetic-${randomUUID()}`, name: "SYNTHETIC service actor", role, passwordHash: "UNUSABLE_SYNTHETIC_NO_LOGIN", isActive: true, lifecycleStatus: "ACTIVE", mustChangePassword: false } });
    // Establish already-effective fixture authority explicitly, rather than race
    // the database-generated validFrom against the application's sign-in clock.
    const assignment = await tx.userRoleAssignment.create({ data: { userId: u.id, role, validFrom: new Date(Date.now() - 60_000), reason: "SYNTHETIC service preparation", activeKey: `${u.id}:${role}` } });
    return { u, assignment };
  }), "ROLE_FIXTURE");
  expect(assignment.validFrom.getTime() <= Date.now()).toBe(true);
  const web = await fixtureStep(scope, () => createPersistedSession(db, u, new Headers()), "WEB_SESSION");
  const enrollment = await fixtureStep(scope, () => beginTotpEnrollment(db, { userId: u.id, displayName: "SYNTHETIC factor", accountLabel: "synthetic@example.invalid" }), "MFA_ENROLLMENT");
  const factor = await fixtureStep(scope, () => db.mfaAuthenticator.findUniqueOrThrow({ where: { publicKey: enrollment.factorHandle } }), "MFA_READBACK");
  await fixtureStep(scope, () => confirmTotpEnrollment(db, { userId: u.id, factorHandle: enrollment.factorHandle, token: generateTotpForSyntheticQa({ userId: u.id, authenticatorId: factor.id, secretEnvelope: factor.secretEnvelope! }), environment: boundAuthEnvironment() }), "MFA_CONFIRMATION");
  return { u, assignment, web, factor };
}
type Actor = Awaited<ReturnType<typeof user>>;
async function grant(actor: Actor, id: string, action = nativeSessionRevocationAction(id), sessionId = actor.web.sessionId, scope?: NativeReferenceFixtureScope) {
  const input = { userId: actor.u.id, sessionId, action, environment: boundAuthEnvironment() };
  const challenge = await fixtureStep(scope, () => createStepUpChallenge(db, input));
  const factor = await fixtureStep(scope, () => db.mfaAuthenticator.findUniqueOrThrow({ where: { id: actor.factor.id } }));
  // Controlled service clock for TOTP only; never host clock or runtime evidence.
  const timestamp = Math.max(Date.now(), (factor.totpLastUsedStep! + 1) * 30_000);
  const response = generateTotpForSyntheticQa({ userId: actor.u.id, authenticatorId: factor.id, secretEnvelope: factor.secretEnvelope!, timestamp });
  return (await fixtureStep(scope, () => completeStepUpChallenge(db, { ...input, challengeToken: challenge.challengeToken, factor: "TOTP", response, timestamp }))).stepUpToken;
}
async function native(actor: Actor, existing?: { keys: ReturnType<typeof generateKeyPairSync>; deviceId: string }) {
  const keys = existing?.keys ?? generateKeyPairSync("ed25519"), deviceId = existing?.deviceId ?? randomUUID(), publicSigningKey = keys.publicKey.export({ format: "jwk" });
  const signature = (s: string) => sign(null, Buffer.from(s), keys.privateKey).toString("base64url");
  const state = opaque(), nonce = opaque(), verifier = opaque();
  const r = await createNativeAuthRequest({ appId: "com.nalandaps.erp", appVersion: "0.1.0", redirectUri: "nalandaps-erp://auth/callback", platform: "WINDOWS", deviceLabel: "SYNTHETIC session service", publicDeviceId: deviceId, publicSigningKey, state, nonce, pkceChallenge: pkceChallenge(verifier) });
  const proof = signature(nativeBrowserProofMessage({ publicRequestId: r.requestId, challenge: r.challenge, state, publicDeviceId: deviceId, publicKeyHash: publicJwkHash(publicSigningKey) }));
  const authorize = () => authorizeNativeRequest({ requestId: r.requestId, state, challenge: r.challenge, proof, user: { ...actor.u, roleAssignmentId: actor.assignment.id } as any, webSessionId: actor.web.sessionId });
  let result = await authorize();
  if (!("redirectUrl" in result)) {
    // Approved-device PRECONDITION only. Authorization/exchange, session and
    // revocation/audit outcomes below must be created by their real services.
    await db.offlineSyncDevice.update({ where: { publicDeviceId: deviceId }, data: { status: "ACTIVE", approvedAt: new Date(), approvedByUserId: actor.u.id } }); result = await authorize();
  }
  if (!("redirectUrl" in result)) throw Error("SYNTHETIC_AUTHORIZATION_FAILED");
  const code = new URL(result.redirectUrl!).searchParams.get("code")!;
  const tokens = await exchangeNativeAuthorization({ requestId: r.requestId, code, verifier, nonce, publicDeviceId: deviceId, proof: signature(nativeExchangeProofMessage({ requestId: r.requestId, code, verifier, nonce, publicDeviceId: deviceId })) });
  return { keys, deviceId, tokens, signature };
}
type Native = Awaited<ReturnType<typeof native>>;
const access = (n: Native, tokens = n.tokens, scope?: NativeReferenceFixtureScope) => fixtureStep(scope, () => resolveNativeSession(new Request("https://synthetic.invalid/api/native/v1/context", { headers: { "x-native-session": tokens.sessionId, authorization: `Bearer ${tokens.accessToken}` } })).then(() => true));
async function refresh(n: Native, tokens = n.tokens) {
  const timestamp = String(Date.now()), proofNonce = opaque();
  return refreshNativeSession({ sessionId: tokens.sessionId, refreshToken: tokens.refreshToken, publicDeviceId: n.deviceId, timestamp, proofNonce, proof: n.signature(nativeRefreshProofMessage({ sessionId: tokens.sessionId, timestamp, proofNonce, refreshTokenHash: sha256Hex(tokens.refreshToken), publicDeviceId: n.deviceId, tokenVersion: tokens.tokenVersion })) });
}
const events = (id: string, scope?: NativeReferenceFixtureScope) => fixtureStep(scope, () => db.authSecurityEvent.findMany({ where: { eventType: NATIVE_ADMIN_REVOCATION_EVENT, subjectType: "NATIVE_SESSION", subjectId: id } }));
async function revoke(actor: Actor, n: Native, stepUpToken?: string, scope?: NativeReferenceFixtureScope) { return fixtureStep(scope, async () => revokeGovernedNativeSession(db, actor.web.cookieValue, n.tokens.sessionId, { reason: "SYNTHETIC governed security action", stepUpToken: stepUpToken ?? await grant(actor, n.tokens.sessionId, undefined, undefined, scope) })); }

it("binds exact opaque targets, input allowlist and inherited rate/CSRF boundary", () => {
  const id = randomUUID(); expect(nativeSessionRevocationAction(id)).toBe(`NATIVE_SESSION_REVOKE_${id.replaceAll("-", "").toUpperCase()}`);
  for (const bad of ["x", "-".repeat(36), "", id + "/other"]) expect(() => nativeSessionRevocationAction(bad)).toThrow();
  for (const body of [{ reason: "valid", stepUpToken: "x", actorId: "admin" }, { reason: "abc", stepUpToken: "x" }, { reason: "x".repeat(161), stepUpToken: "x" }, { reason: "valid\nunsafe", stepUpToken: "x" }]) expect(() => parseNativeSessionRevocation(body)).toThrow();
  expect(operationPolicy(`/api/native-auth/sessions/${id}/revoke`, "POST")?.id).toBe("native.auth");
  const middleware = readFileSync("middleware.ts", "utf8"); expect(middleware.slice(middleware.indexOf("const nativeRouteAuthorizedPaths"), middleware.indexOf("export async function"))).not.toContain("/revoke");
});
it("real last-active-Super-Admin protection rejects suspension and role end", async () => {
  // Runs before any journey fixtures in a fresh file-owned database. It is also
  // independently selectable. The repaired case does not depend on this row.
  const last = await user();
  expect(await db.userRoleAssignment.count({ where: { role: "SUPER_ADMIN", status: "ACTIVE", user: { isActive: true, lifecycleStatus: "ACTIVE" } } })).toBe(1);
  await expect(db.user.update({ where: { id: last.u.id }, data: { isActive: false } })).rejects.toThrow();
  await expect(db.userRoleAssignment.update({ where: { id: last.assignment.id }, data: { status: "ENDED", activeKey: null } })).rejects.toThrow();
  expect((await db.user.findUniqueOrThrow({ where: { id: last.u.id } })).isActive).toBe(true);
  expect((await db.userRoleAssignment.findUniqueOrThrow({ where: { id: last.assignment.id } })).status).toBe("ACTIVE");
});
// Observe authored start times without replacing a query, transaction, or clock.
function observeOverrideStarts(client: PrismaClient, starts: Array<number | null>): PrismaClient {
  return new Proxy(client, {
    get(target, key) {
      if (key === "$transaction") return (run: any, options: any) => target.$transaction(tx => run(new Proxy(tx, {
        get(transaction, delegate) {
          if (delegate === "userPermissionOverride") return new Proxy(transaction.userPermissionOverride, {
            get(model, operation) {
              if (operation === "create") return (input: any) => {
                starts.push(input.data.validFrom instanceof Date ? input.data.validFrom.getTime() : null);
                return model.create(input);
              };
              const value = Reflect.get(model, operation);
              return typeof value === "function" ? value.bind(model) : value;
            }
          });
          const value = Reflect.get(transaction, delegate);
          return typeof value === "function" ? value.bind(transaction) : value;
        }
      })), options);
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}
it("real IAM includes an immediate deny at its exact start, excludes a future deny, and excludes revoked denies", async () => {
  const actor = await user("ACCOUNTANT"), startsAt = new Date();
  const deny = await db.userPermissionOverride.create({ data: {
    userId: actor.u.id, permission: "VIEW_PAYMENTS", effect: "DENY", validFrom: startsAt,
    reason: "SYNTHETIC exact activation boundary", createdByUserId: actor.u.id
  } });
  const decide = (now: Date) => evaluateEffectivePermission(db, {
    userId: actor.u.id, sessionId: actor.web.sessionId, roleAssignmentId: actor.assignment.id,
    permission: "VIEW_PAYMENTS", now
  });
  // Caller-supplied cutoffs exercise the real SQL filter; the host clock stays real.
  expect(await decide(new Date(startsAt.getTime() - 1))).toMatchObject({ allowed: true, source: "BASE_ROLE" });
  expect(await decide(startsAt)).toMatchObject({ allowed: false, source: "USER_DENY" });
  await db.userPermissionOverride.update({ where: { id: deny.id }, data: { status: "REVOKED", revokedAt: new Date() } });
  expect(await decide(startsAt)).toMatchObject({ allowed: true, source: "BASE_ROLE" });
});
it("named-user creation authors an immediate deny on the role clock while keeping the account pending", async () => {
  // Exercise this supported default-off creation route without overriding its release gate.
  expect(isOperationalReleaseFeatureEnabled(REAL_USER_ACCESS_READINESS_FEATURE)).toBe(false);
  const governor = await user(), password = `Synthetic-${randomUUID()}-A1!`, authoredStarts: Array<number | null> = [];
  await db.user.update({ where: { id: governor.u.id }, data: { passwordHash: await hashPassword(password) } });
  const created = await createNamedUser(observeOverrideStarts(db, authoredStarts), {
    user: { ...governor.u, roleAssignmentId: governor.assignment.id } as any, sessionId: governor.web.sessionId
  }, {
    name: "SYNTHETIC pending clock control", username: `synthetic-clock-${randomUUID()}`,
    roles: ["VIEWER"], activationMethod: "PENDING", overrides: [{ permission: "VIEW_STUDENTS", effect: "DENY" }],
    reauthPassword: password, reason: "SYNTHETIC immediate override creation"
  });
  const pending = await db.user.findUniqueOrThrow({ where: { iamPublicKey: created.handle } });
  const role = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: pending.id, role: "VIEWER" } });
  const deny = await db.userPermissionOverride.findFirstOrThrow({ where: { userId: pending.id, permission: "VIEW_STUDENTS" } });
  // An omitted ORM default fails this assertion even if two clocks happen to agree.
  expect(authoredStarts).toEqual([role.validFrom.getTime()]);
  expect(deny.validFrom).toEqual(role.validFrom);
  expect(deny).toMatchObject({ effect: "DENY", status: "ACTIVE", revokedAt: null });
  expect(pending).toMatchObject({ isActive: false, lifecycleStatus: "PENDING_ACTIVATION" });
  expect(await db.authSession.count({ where: { userId: pending.id } })).toBe(0);
});
it("ordinary override replacement shares the revocation clock and invalidates the previous session", async () => {
  const governor = await user(), targetActor = await user("ACCOUNTANT");
  const password = `Synthetic-${randomUUID()}-A1!`, authoredStarts: Array<number | null> = [];
  await db.user.update({ where: { id: governor.u.id }, data: { passwordHash: await hashPassword(password) } });
  const targetUser = await db.user.update({ where: { id: targetActor.u.id }, data: { iamPublicKey: randomUUID() } });
  const previous = await db.userPermissionOverride.create({ data: {
    userId: targetUser.id, permission: "VIEW_PAYMENTS", effect: "ALLOW",
    validFrom: targetActor.assignment.validFrom, activeKey: `${targetUser.id}:VIEW_PAYMENTS`,
    reason: "SYNTHETIC predecessor", createdByUserId: governor.u.id
  } });
  expect(await resolvePersistedSession(db, targetActor.web.cookieValue)).not.toBeNull();
  await mutateNamedUser(observeOverrideStarts(db, authoredStarts), {
    user: { ...governor.u, roleAssignmentId: governor.assignment.id } as any, sessionId: governor.web.sessionId
  }, targetUser.iamPublicKey!, {
    action: "SET_OVERRIDE", permission: "VIEW_PAYMENTS", effect: "DENY", expectedVersion: targetUser.version,
    reauthPassword: password, reason: "SYNTHETIC immediate replacement denial"
  });
  const ended = await db.userPermissionOverride.findUniqueOrThrow({ where: { id: previous.id } });
  const current = await db.userPermissionOverride.findFirstOrThrow({ where: { userId: targetUser.id, permission: "VIEW_PAYMENTS", status: "ACTIVE" } });
  const session = await db.authSession.findUniqueOrThrow({ where: { id: targetActor.web.sessionId } });
  const changed = await db.user.findUniqueOrThrow({ where: { id: targetUser.id } });
  expect(ended).toMatchObject({ status: "REVOKED", activeKey: null });
  expect(ended.revokedAt).not.toBeNull();
  expect(authoredStarts).toEqual([ended.revokedAt!.getTime()]);
  expect(current).toMatchObject({ effect: "DENY", supersedesId: previous.id, revokedAt: null });
  expect(current.validFrom).toEqual(ended.revokedAt);
  expect(session.revokedAt).toEqual(ended.revokedAt);
  expect(changed.authorizationVersion).toBe(targetUser.authorizationVersion + 1);
  expect(await resolvePersistedSession(db, targetActor.web.cookieValue)).toBeNull();
  // No replacement session is fabricated. Real role-context evaluation at the
  // authored boundary proves that the persisted denial is already effective.
  expect(await evaluateEffectivePermission(db, {
    userId: targetUser.id, roleAssignmentId: targetActor.assignment.id, permission: "VIEW_PAYMENTS", now: current.validFrom
  })).toMatchObject({ allowed: false, source: "USER_DENY" });
});

describe.sequential("governed native-session service", () => {
let admin: Actor, owner: Actor, target: Native;
// Real session/MFA/native-protocol preparation establishes each independent
// precondition, not the revocation or audit outcome being asserted. Give setup
// the same bounded budget as schema setup; retain the 15s action-test budget.
beforeEach(async () => { admin = await user(); owner = await user("ACCOUNTANT"); target = await native(owner); }, 60_000);
it("revokes only the selected real session, preserves controls, first audit/reason, and fresh login cannot revive it", async () => {
  const control = await native(owner);
  const deviceBefore = await db.offlineSyncDevice.findUniqueOrThrow({ where: { publicDeviceId: target.deviceId } });
  const userBefore = await db.user.findUniqueOrThrow({ where: { id: owner.u.id } });
  const rotated = await refresh(target); // refresh commits FIRST
  await access(target, rotated);
  expect(await revoke(admin, target)).toEqual({ status: "REVOKED" });
  const first = await db.nativeSession.findUniqueOrThrow({ where: { publicSessionId: target.tokens.sessionId } });
  for (const credential of [target.tokens, rotated]) { await expect(access(target, credential)).rejects.toThrow("NATIVE_ACCESS_INVALID"); await expect(refresh(target, credential).then(() => true)).rejects.toThrow("NATIVE_REFRESH_INVALID"); }
  expect(await revoke(admin, target)).toEqual({ status: "ALREADY_REVOKED" });
  expect(JSON.stringify(await db.nativeSession.findUniqueOrThrow({ where: { id: first.id } })) === JSON.stringify(first)).toBe(true);
  const audit = await events(target.tokens.sessionId); expect(audit).toHaveLength(1); expect(audit[0]).toMatchObject({ actorUserId: admin.u.id, userId: owner.u.id }); expect(JSON.parse(audit[0].detailsJson!)).toMatchObject({ reason: first.revocationReason, outcome: "REVOKED", revokedAt: first.revokedAt!.toISOString(), actingSessionId: admin.web.sessionId });
  await access(control); expect(await resolvePersistedSession(db, owner.web.cookieValue)).not.toBeNull();
  expect(JSON.stringify(await db.offlineSyncDevice.findUniqueOrThrow({ where: { id: deviceBefore.id } })) === JSON.stringify(deviceBefore)).toBe(true); expect(JSON.stringify(await db.user.findUniqueOrThrow({ where: { id: owner.u.id } })) === JSON.stringify(userBefore)).toBe(true);
  const fresh = await native(owner, target); expect(fresh.tokens.sessionId).not.toBe(target.tokens.sessionId); await access(fresh); expect((await db.nativeSession.findUniqueOrThrow({ where: { id: first.id } })).revokedAt).toEqual(first.revokedAt);
  const publicText = JSON.stringify(audit.map(e => JSON.parse(e.detailsJson!))); for (const secret of [target.tokens.accessToken, target.tokens.refreshToken, rotated.accessToken, admin.web.cookieValue]) expect(publicText.includes(secret)).toBe(false);
});
it("reauthorizes absent/inactive/wrong selected role/explicit deny even on retries", context => {
  // Capture this case's fixtures before awaiting; retain ownership through abort.
  const actor = admin, selectedTarget = target, task = context.task;
  return fixtureLifetime.run(context, async scope => {
    // Independent last-admin safety precondition. No earlier test is required,
    // and the tested actor gets no additional grants or role changes.
    const controlAdmin = await scope.step(() => db.user.create({ data: { username: `synthetic-control-${randomUUID()}`, name: "SYNTHETIC independent safety admin", role: "SUPER_ADMIN", passwordHash: "UNUSABLE_SYNTHETIC_NO_LOGIN", isActive: true, lifecycleStatus: "ACTIVE" } }));
    const controlRole = await scope.step(() => db.userRoleAssignment.create({ data: { userId: controlAdmin.id, role: "SUPER_ADMIN", status: "ACTIVE", validFrom: new Date(Date.now() - 60_000), reason: "SYNTHETIC last-admin safety precondition", activeKey: `${controlAdmin.id}:SUPER_ADMIN` } }));
    expect(controlAdmin.isActive && controlAdmin.lifecycleStatus === "ACTIVE").toBe(true);
    expect(controlRole.status).toBe("ACTIVE"); expect(controlRole.validFrom.getTime()).toBeLessThanOrEqual(Date.now());
    const token = await grant(actor, selectedTarget.tokens.sessionId, undefined, undefined, scope);
    const body = { stepUpToken: token, reason: "SYNTHETIC denial control" };
    await expect(scope.step(() => revokeGovernedNativeSession(db, undefined, selectedTarget.tokens.sessionId, body))).rejects.toThrow("AUTHENTICATION_REQUIRED");
    await scope.step(() => db.user.update({ where: { id: actor.u.id }, data: { isActive: false } })); await expect(revoke(actor, selectedTarget, token, scope)).rejects.toThrow("AUTHENTICATION_REQUIRED"); await scope.step(() => db.user.update({ where: { id: actor.u.id }, data: { isActive: true } }));
    await scope.step(() => db.userRoleAssignment.update({ where: { id: actor.assignment.id }, data: { role: "ACCOUNTANT" } })); await expect(revoke(actor, selectedTarget, token, scope)).rejects.toThrow("GOVERNANCE_DENIED"); await scope.step(() => db.userRoleAssignment.update({ where: { id: actor.assignment.id }, data: { role: "SUPER_ADMIN" } }));
    const denyStartsAt = new Date();
    const deny = await scope.step(() => db.userPermissionOverride.create({ data: { userId: actor.u.id, permission: "MANAGE_OFFLINE_SYNC_DEVICES", effect: "DENY", validFrom: denyStartsAt, reason: "SYNTHETIC explicit deny", createdByUserId: actor.u.id } }));
    trace.emit("OVERRIDE", "fixture", 0, 0, null, trace.override(deny));
    // Immediate denial uses the application clock, as the production writers do.
    // Prove eligibility without backdating or relaxing the authorization filter.
    const denyCutoff = new Date();
    const eligibleDeny = await scope.step(() => db.userPermissionOverride.findMany({ where: {
      id: deny.id, userId: actor.u.id, permission: "MANAGE_OFFLINE_SYNC_DEVICES", effect: "DENY",
      status: "ACTIVE", revokedAt: null, validFrom: { lte: denyCutoff },
      OR: [{ validUntil: null }, { validUntil: { gt: denyCutoff } }]
    }, select: { id: true } }));
    const denyStorage = postgres ? "postgresql" : (await scope.step(() => db.$queryRaw<Array<{ storage: string }>>`SELECT typeof("validFrom") AS storage FROM "UserPermissionOverride" WHERE "id" = ${deny.id}`))[0]?.storage ?? "missing";
    expect(["postgresql", "integer", "real", "text", "blob", "null", "missing"]).toContain(denyStorage);
    expect({ eligibleCount: eligibleDeny.length, validFromNotFuture: deny.validFrom.getTime() <= denyCutoff.getTime(), storage: denyStorage }, "ACTIVE_DENY_PRECONDITION").toMatchObject({ eligibleCount: 1, validFromNotFuture: true });
    await expect(revoke(actor, selectedTarget, token, scope)).rejects.toThrow("GOVERNANCE_DENIED"); expect(await events(selectedTarget.tokens.sessionId, scope)).toHaveLength(0); await access(selectedTarget, undefined, scope);
    await scope.step(() => db.userPermissionOverride.update({ where: { id: deny.id }, data: { status: "REVOKED", revokedAt: new Date() } })); await revoke(actor, selectedTarget, token, scope);
    await scope.step(() => db.userRoleAssignment.update({ where: { id: actor.assignment.id }, data: { status: "REVOKED", endedAt: new Date(), activeKey: null } })); await expect(revoke(actor, selectedTarget, token, scope)).rejects.toThrow("AUTHENTICATION_REQUIRED"); expect(await events(selectedTarget.tokens.sessionId, scope)).toHaveLength(1);
    expect((await scope.step(() => db.userRoleAssignment.findUniqueOrThrow({ where: { id: controlRole.id } }))).status).toBe("ACTIVE");
    expect((await scope.step(() => db.user.findUniqueOrThrow({ where: { id: controlAdmin.id } }))).isActive).toBe(true);
    // Control history is retained until this file's owned DB teardown. Never
    // resurrect the tested actor or bypass the last-admin trigger for cleanup.
  }, () => finishCase(task));
});
it("normal IAM refuses individual override of the reserved native permission without invalidating sessions", async () => {
  const governor = await user(), password = `Synthetic-${randomUUID()}-A1!`;
  const targetUser = await db.user.update({ where: { id: admin.u.id }, data: { iamPublicKey: randomUUID() } });
  await db.user.update({ where: { id: governor.u.id }, data: { passwordHash: await hashPassword(password) } });
  await expect(mutateNamedUser(db, { user: { ...governor.u, roleAssignmentId: governor.assignment.id } as any, sessionId: governor.web.sessionId }, targetUser.iamPublicKey!, { action: "SET_OVERRIDE", permission: "MANAGE_OFFLINE_SYNC_DEVICES", effect: "DENY", expectedVersion: targetUser.version, reauthPassword: password, reason: "SYNTHETIC normal IAM restriction" })).rejects.toThrow("cannot be changed by an individual override");
  expect(await db.userPermissionOverride.count({ where: { userId: admin.u.id } })).toBe(0);
  expect((await db.user.findUniqueOrThrow({ where: { id: admin.u.id } })).authorizationVersion).toBe(targetUser.authorizationVersion);
  expect(await resolvePersistedSession(db, admin.web.cookieValue)).not.toBeNull(); await access(target);
});
it.for(["missing", "expired", "revoked", "replayed", "wrong-target", "wrong-action", "wrong-actor", "wrong-web-session", "wrong-environment"] as const)("rejects %s step-up on an independently authorized native target", (scenario, context) => {
  // Snapshot the already-established target/actor before the first body await.
  const actor = admin, selectedTarget = target, task = context.task;
  return fixtureLifetime.run(context, async scope => {
    let token = "missing";
    if (scenario === "wrong-target") token = await grant(actor, randomUUID(), undefined, undefined, scope);
    else if (scenario === "wrong-action") token = await grant(actor, selectedTarget.tokens.sessionId, "OTHER_GOVERNED_ACTION", undefined, scope);
    else if (scenario === "wrong-actor") token = await grant(await user("SUPER_ADMIN", scope), selectedTarget.tokens.sessionId, undefined, undefined, scope);
    else if (scenario === "wrong-web-session") token = await grant(actor, selectedTarget.tokens.sessionId, undefined, (await scope.step(() => createPersistedSession(db, actor.u, new Headers()), "WEB_SESSION")).sessionId, scope);
    else if (scenario !== "missing") {
      token = await grant(actor, selectedTarget.tokens.sessionId, undefined, undefined, scope);
      const change = scenario === "expired" ? { expiresAt: new Date(0) } : scenario === "revoked" ? { revokedAt: new Date() } : scenario === "replayed" ? { usedAt: new Date() } : null;
      if (change) await scope.step(() => db.stepUpGrant.update({ where: { id: token.split(".")[0] }, data: change }));
    }
    try {
      scope.checkpoint();
      if (scenario === "wrong-environment") vi.stubEnv("AUTH_BOUND_ENVIRONMENT", "OTHER_ENVIRONMENT");
      await expect(revoke(actor, selectedTarget, token, scope)).rejects.toThrow("STEP_UP_REQUIRED");
    } finally { vi.stubEnv("AUTH_BOUND_ENVIRONMENT", "SYNTHETIC_SERVICE"); }
    expect(await events(selectedTarget.tokens.sessionId, scope)).toHaveLength(0); await access(selectedTarget, undefined, scope);
  }, () => finishCase(task));
});
it("conceals unknown or corrupted relationships without consuming a grant or transitioning", async () => {
  const foreign = await user("ACCOUNTANT");
  const unknown = randomUUID(), token = await grant(admin, unknown);
  await expect(revokeGovernedNativeSession(db, admin.web.cookieValue, unknown, { reason: "SYNTHETIC unknown", stepUpToken: token })).rejects.toThrow("NATIVE_SESSION_NOT_FOUND"); expect((await db.stepUpGrant.findUniqueOrThrow({ where: { id: token.split(".")[0] } })).usedAt).toBeNull();
  const device = await db.offlineSyncDevice.findUniqueOrThrow({ where: { publicDeviceId: target.deviceId } });
  await db.offlineSyncDevice.update({ where: { id: device.id }, data: { userId: foreign.u.id } }); await expect(revoke(admin, target)).rejects.toThrow("NATIVE_SESSION_NOT_FOUND"); await db.offlineSyncDevice.update({ where: { id: device.id }, data: { userId: owner.u.id } });
  await db.nativeSession.update({ where: { publicSessionId: target.tokens.sessionId }, data: { roleAssignmentId: foreign.assignment.id } }); await expect(revoke(admin, target)).rejects.toThrow("NATIVE_SESSION_NOT_FOUND"); expect(await events(target.tokens.sessionId)).toHaveLength(0);
});
it("concurrent revocation has one durable transition; revoke-first refresh cannot issue authority", async () => {
  const a = await grant(admin, target.tokens.sessionId), b = await grant(admin, target.tokens.sessionId);
  const results = await Promise.allSettled([revoke(admin, target, a), revoke(admin, target, b)]);
  expect(results.filter(r => r.status === "fulfilled" && r.value.status === "REVOKED")).toHaveLength(1);
  for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toMatch(/P2034|write conflict|database is locked|NATIVE_SESSION_CHANGED|Transaction/);
  expect(await events(target.tokens.sessionId)).toHaveLength(1); await expect(refresh(target).then(() => true)).rejects.toThrow("NATIVE_REFRESH_INVALID"); await expect(access(target)).rejects.toThrow("NATIVE_ACCESS_INVALID");
  const row = await db.nativeSession.findUniqueOrThrow({ where: { publicSessionId: target.tokens.sessionId } }); expect(row.tokenVersion).toBe(1); expect(await db.nativeRefreshTokenHistory.count({ where: { sessionId: row.id } })).toBe(0);
});
it("overlapping refresh/revoke cannot leave usable successor credentials or duplicate audit", async () => {
  const token = await grant(admin, target.tokens.sessionId);
  const results = await Promise.allSettled([refresh(target), revoke(admin, target, token)]);
  // Serialization can refuse a participant; only an authorized explicit retry
  // of an uncommitted revoke is allowed. It uses the still-unused grant.
  if (results[1].status === "rejected") await revoke(admin, target, token);
  if (results[0].status === "fulfilled") { await expect(access(target, results[0].value)).rejects.toThrow("NATIVE_ACCESS_INVALID"); await expect(refresh(target, results[0].value).then(() => true)).rejects.toThrow("NATIVE_REFRESH_INVALID"); }
  else expect(String(results[0].reason)).toMatch(/NATIVE_REFRESH_INVALID|P2034|write conflict|database is locked|Transaction/);
  expect(await events(target.tokens.sessionId)).toHaveLength(1); await expect(access(target)).rejects.toThrow("NATIVE_ACCESS_INVALID");
});
it("audit failure rolls back revocation and grant; route responses are private and fail closed", async () => {
  const token = await grant(admin, target.tokens.sessionId);
  // Inject at the real transaction's audit boundary; all other delegates/commit
  // remain real. Never seed an expected audit or revocation.
  const failing = new Proxy(db, { get(client, key) { if (key === "$transaction") return (fn: any, options: any) => client.$transaction(tx => fn(new Proxy(tx, { get(t, k) { if (k === "authSecurityEvent") return { create: async () => { throw Error("PRIVATE_AUDIT_STORAGE_FAILURE"); } }; return Reflect.get(t, k); } })), options); const v = Reflect.get(client, key); return typeof v === "function" ? v.bind(client) : v; } });
  await expect(revokeGovernedNativeSession(failing, admin.web.cookieValue, target.tokens.sessionId, { reason: "SYNTHETIC rollback", stepUpToken: token })).rejects.toThrow("PRIVATE_AUDIT_STORAGE_FAILURE");
  expect((await db.stepUpGrant.findUniqueOrThrow({ where: { id: token.split(".")[0] } })).usedAt).toBeNull(); expect(await events(target.tokens.sessionId)).toHaveLength(0); await access(target);
  harness.cookie = admin.web.cookieValue;
  const call = (body: unknown, origin = "https://synthetic.invalid") => POST(new NextRequest(`https://synthetic.invalid/api/native-auth/sessions/${target.tokens.sessionId}/revoke`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: target.tokens.sessionId }) });
  const body = { reason: "SYNTHETIC rollback", stepUpToken: token };
  expect((await call(body, "https://foreign.invalid")).status).toBe(403); expect((await call({ ...body, role: "SUPER_ADMIN" })).status).toBe(400); expect((await call({ ...body, reason: "x".repeat(33_000) })).status).toBe(413);
  harness.db = failing; const failed = await call(body); expect(failed.status).toBe(500); expect(await failed.text()).not.toContain("PRIVATE_AUDIT_STORAGE_FAILURE"); harness.db = db;
  harness.enabled = false; expect((await call(body)).status).toBe(404); harness.enabled = true;
  const result = await call(body); expect(result.status).toBe(200); expect(await result.json()).toEqual({ status: "REVOKED" }); expect(result.headers.get("cache-control")).toBe("private, no-store"); expect(result.headers.get("x-content-type-options")).toBe("nosniff");
});
});
