import {afterEach, expect, it, vi} from "vitest";
import {Location, Stronghold} from "@tauri-apps/plugin-stronghold";
import {VaultSession} from "./native";

// UNIT_OR_CONTRACT: real pinned Stronghold 2.3.1 SDK and Tauri core; only
// window.__TAURI_INTERNALS__.invoke is replaced. No native crypto/platform proof.
const CONTENT = "native-content-key";
const UNAVAILABLE = "Encrypted workspace key is unavailable.";
const NO_CLIENT_DATA = "error loading client data; no data present";
const UNIT_PATH = "unit-contract-only.hold";
const existingBytes = () => Array.from({length: 32}, (_, index) => index + 1);
type Options = {
  snapshotExists?: boolean;
  clientExists?: boolean;
  content?: number[] | null;
  signingPresent?: boolean;
  absenceAsError?: boolean;
  clientFault?: "TRANSIENT" | "ALREADY_LOADED" | "PERMISSION";
  contentFault?: boolean;
  signingFault?: "MISSING" | "TRANSIENT";
  failFirstDerivation?: boolean;
  pauseFirstContentRead?: boolean;
};
function requireContract(value: unknown, code: string): asserts value {
  if (!value) throw Error(code);
}
function object(value: unknown): Record<string, unknown> {
  requireContract(value !== null && typeof value === "object" && !Array.isArray(value), "UNIT_ABI_OBJECT");
  return value as Record<string, unknown>;
}
function byteArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(byte => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255);
}
function location(value: unknown, record: string) {
  const input = object(value), payload = object(input.payload);
  requireContract(input.type === "Generic" && payload.vault === "identity" && payload.record === record, "UNIT_ABI_LOCATION");
}
function fixture(options: Options = {}) {
  const store = new Map<string, number[]>();
  if (options.content !== undefined && options.content !== null) store.set(CONTENT, [...options.content]);
  let clientExists = options.clientExists ?? false, loaded = false, seedPresent = false;
  let publicBytes: number[] | null = options.signingPresent ? existingBytes() : null;
  let firstContentRead = true, failedDerivation = false;
  let enterFirstRead!: () => void, releaseFirstRead!: () => void;
  const firstReadEntered = new Promise<void>(resolve => { enterFirstRead = resolve; });
  const firstReadReleased = new Promise<void>(resolve => { releaseFirstRead = resolve; });
  const keyMutations: string[] = [], derivations: number[][] = [], commands: string[] = [];
  let loadRejections = 0, creates = 0, unloads = 0;
  const invoke = async (command: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    commands.push(command);
    if (command === "unlock_guard_status") return {failedAttempts: 0, retryAfterSeconds: 0};
    if (command === "vault_snapshot_state") return {path: UNIT_PATH, exists: options.snapshotExists ?? false};
    if (command === "unlock_guard_record_failure") return {failedAttempts: 1, retryAfterSeconds: 0};
    if (command === "unlock_guard_clear") return null;
    requireContract(command.startsWith("plugin:stronghold|"), "UNIT_UNEXPECTED_NATIVE_COMMAND");
    requireContract(args.snapshotPath === UNIT_PATH, "UNIT_ABI_SNAPSHOT");
    const operation = command.slice("plugin:stronghold|".length);
    if (operation === "initialize") {
      requireContract(typeof args.password === "string" && /^\d{8,12}$/.test(args.password), "UNIT_ABI_PIN_SHAPE");
      loaded = true;
      return null;
    }
    requireContract(loaded, "UNIT_STRONGHOLD_NOT_LOADED");
    if (operation === "destroy") { loaded = false; unloads++; return null; }
    if (operation === "save") return null;
    requireContract(args.client === "nalanda-native", "UNIT_ABI_CLIENT");
    if (operation === "load_client") {
      if (options.clientFault) throw "UNIT_CLIENT_" + options.clientFault;
      if (!clientExists) {
        loadRejections++;
        if (options.absenceAsError) throw Error(NO_CLIENT_DATA);
        throw NO_CLIENT_DATA;
      }
      return null;
    }
    if (operation === "create_client") {
      // Pinned vendor insert replaces an existing ID. Do not invent a duplicate-ID
      // refusal that could conceal a destructive application admission mistake.
      creates++; keyMutations.push("create-client"); clientExists = true;
      store.clear(); publicBytes = null; seedPresent = false;
      return null;
    }
    requireContract(clientExists, "UNIT_CLIENT_NOT_CREATED");
    if (operation === "get_store_record") {
      requireContract(args.key === CONTENT, "UNIT_ABI_STORE_KEY");
      if (firstContentRead) {
        firstContentRead = false;
        if (options.pauseFirstContentRead) { enterFirstRead(); await firstReadReleased; }
      }
      if (options.contentFault) throw "UNIT_STORE_LOOKUP_FAILED";
      return store.has(CONTENT) ? [...store.get(CONTENT)!] : null;
    }
    if (operation === "save_store_record") {
      requireContract(args.key === CONTENT && byteArray(args.value) && args.value.length === 32, "UNIT_ABI_CONTENT_BYTES");
      keyMutations.push("insert-content"); store.set(CONTENT, [...args.value]);
      return null;
    }
    requireContract(operation === "execute_procedure" && args.vault === "identity", "UNIT_ABI_PROCEDURE");
    const procedure = object(args.procedure), payload = object(procedure.payload);
    if (procedure.type === "PublicKey") {
      requireContract(payload.type === "Ed25519", "UNIT_ABI_KEY_TYPE");
      location(payload.privateKey, "native-signing-key");
      if (options.signingFault || publicBytes === null) throw "UNIT_SIGNING_" + (options.signingFault ?? "MISSING");
      return [...publicBytes];
    }
    if (procedure.type === "SLIP10Generate") {
      location(payload.output, "native-signing-seed");
      keyMutations.push("generate-seed"); seedPresent = true;
      return [];
    }
    requireContract(procedure.type === "SLIP10Derive", "UNIT_ABI_PROCEDURE_TYPE");
    const input = object(payload.input);
    requireContract(input.type === "Seed" && seedPresent, "UNIT_ABI_SEED_INPUT");
    location(input.payload, "native-signing-seed"); location(payload.output, "native-signing-key");
    requireContract(Array.isArray(payload.chain), "UNIT_ABI_CHAIN");
    const chain = payload.chain as unknown[];
    // Independent pinned Rust Ed25519 ABI: every u32 must be hardened. Signed
    // JavaScript bitwise results and unmodified low indices are both refused.
    requireContract(chain.length > 0 && chain.every(index => typeof index === "number" && Number.isInteger(index) && index >= 2 ** 31 && index <= 0xffffffff), "UNIT_ED25519_REQUIRES_UNSIGNED_HARDENED_U32");
    derivations.push([...(chain as number[])]);
    if (options.failFirstDerivation && !failedDerivation) { failedDerivation = true; throw Error("UNIT_DERIVATION_TRANSPORT_FAILED"); }
    keyMutations.push("derive-key"); publicBytes = Array.from({length: 32}, (_, index) => index + 65);
    return [];
  };
  return {invoke, keyMutations, derivations, commands, firstReadEntered, releaseFirstRead,
    content: () => store.has(CONTENT) ? [...store.get(CONTENT)!] : null,
    counts: () => ({loadRejections, creates, unloads})};
}
function install(bridge: ReturnType<typeof fixture>) {
  vi.stubGlobal("window", {__TAURI_INTERNALS__: {invoke: bridge.invoke}});
}
async function open() {
  const session = await VaultSession.unlock(String(9).repeat(8));
  expect(session).not.toBeNull();
  return session!;
}
afterEach(() => vi.unstubAllGlobals());

it.each([
  {chain: [44, 729, 1]},
  {chain: [44 | 0x80000000, 729 | 0x80000000, 1 | 0x80000000]},
])("the real SDK bridge refuses a non-u32-hardened Ed25519 chain: $chain", async ({chain}) => {
  const bridge = fixture(); install(bridge);
  const stronghold = await Stronghold.load(UNIT_PATH, String(9).repeat(8));
  const client = await stronghold.createClient("nalanda-native"), vault = client.getVault("identity");
  const seed = Location.generic("identity", "native-signing-seed");
  await vault.generateSLIP10Seed(seed);
  await expect(vault.deriveSLIP10(chain, "Seed", seed, Location.generic("identity", "native-signing-key"))).rejects.toThrow("UNIT_ED25519_REQUIRES_UNSIGNED_HARDENED_U32");
});

it.each([false, true])("creates a genuinely missing client and serializes an unsigned hardened identity (Error wrapper: %s)", async absenceAsError => {
  const bridge = fixture({absenceAsError}); install(bridge);
  const session = await open();
  await session.initialize();
  expect(bridge.counts()).toMatchObject({loadRejections: 1, creates: 1});
  expect(bridge.derivations).toEqual([[2 ** 31 + 44, 2 ** 31 + 729, 2 ** 31 + 1]]);
  expect(bridge.content()).toHaveLength(32);
  const before = [...bridge.keyMutations];
  await session.initialize();
  expect(bridge.keyMutations).toEqual(before);
});

it.each([true, false])("preserves a successfully loaded identity even when snapshot metadata exists=%s", async snapshotExists => {
  const original = existingBytes(), bridge = fixture({snapshotExists, clientExists: true, content: original, signingPresent: true}); install(bridge);
  const session = await open(), signingBefore = await session.publicSigningJwk();
  await session.initialize();
  expect(Array.from(await session.contentKey())).toEqual(original);
  expect(await session.publicSigningJwk()).toEqual(signingBefore);
  expect(bridge.keyMutations).toEqual([]); expect(bridge.derivations).toEqual([]);
});

it.each(["MISSING", "TRANSIENT"] as const)("refuses an existing signing lookup %s without generating or replacing identity", async signingFault => {
  const original = existingBytes(), bridge = fixture({snapshotExists: true, clientExists: true, content: original, signingPresent: true, signingFault}); install(bridge);
  const session = await open();
  await expect(session.initialize()).rejects.toThrow(UNAVAILABLE);
  expect(bridge.content()).toEqual(original);
  expect(bridge.keyMutations).toEqual([]); expect(bridge.derivations).toEqual([]);
});

it.each(["MISSING", "SHORT", "TRANSIENT"] as const)("refuses an existing content-key lookup %s without inserting replacement bytes", async condition => {
  const original = condition === "MISSING" ? null : condition === "SHORT" ? [1] : existingBytes();
  const bridge = fixture({snapshotExists: true, clientExists: true, content: original, signingPresent: true, contentFault: condition === "TRANSIENT"}); install(bridge);
  const session = await open();
  await expect(session.initialize()).rejects.toThrow(UNAVAILABLE);
  expect(bridge.content()).toEqual(original);
  expect(bridge.keyMutations).toEqual([]); expect(bridge.derivations).toEqual([]);
});

it.each(["TRANSIENT", "ALREADY_LOADED", "PERMISSION"] as const)("does not convert a non-absence client load %s into destructive creation", async clientFault => {
  const original = existingBytes(), bridge = fixture({snapshotExists: false, clientExists: true, content: original, signingPresent: true, clientFault}); install(bridge);
  await expect(VaultSession.unlock(String(9).repeat(8))).rejects.toThrow("APP_UNLOCK_FAILED:");
  expect(bridge.counts()).toMatchObject({creates: 0, unloads: 1});
  expect(bridge.content()).toEqual(original); expect(bridge.keyMutations).toEqual([]);
});

it("does not create a client for an existing snapshot even with the vendor absence error", async () => {
  const bridge = fixture({snapshotExists: true}); install(bridge);
  await expect(VaultSession.unlock(String(9).repeat(8))).rejects.toThrow("APP_UNLOCK_FAILED:");
  expect(bridge.counts()).toMatchObject({loadRejections: 1, creates: 0, unloads: 1});
  expect(bridge.keyMutations).toEqual([]);
});

it("consumes fresh initialization permission on failure instead of regenerating on retry", async () => {
  const bridge = fixture({failFirstDerivation: true}); install(bridge);
  const session = await open();
  await expect(session.initialize()).rejects.toThrow("UNIT_DERIVATION_TRANSPORT_FAILED");
  const before = [...bridge.keyMutations], derivations = [...bridge.derivations];
  await expect(session.initialize()).rejects.toThrow(UNAVAILABLE);
  expect(bridge.keyMutations).toEqual(before); expect(bridge.derivations).toEqual(derivations);
});

it("claims fresh initialization before its first await so concurrent reads cannot regenerate", async () => {
  const bridge = fixture({pauseFirstContentRead: true}); install(bridge);
  const session = await open();
  const settle = (promise: Promise<void>) => promise.then(() => ({status: "fulfilled" as const}), reason => ({status: "rejected" as const, reason}));
  const first = settle(session.initialize()); await bridge.firstReadEntered;
  const second = await settle(session.initialize());
  bridge.releaseFirstRead();
  const completed = await first;
  expect(second.status).toBe("rejected");
  if (second.status === "rejected") expect(second.reason).toEqual(Error(UNAVAILABLE));
  expect(completed.status).toBe("fulfilled");
  expect(bridge.keyMutations.filter(value => value === "insert-content")).toHaveLength(1);
  expect(bridge.keyMutations.filter(value => value === "generate-seed")).toHaveLength(1);
  expect(bridge.derivations).toHaveLength(1);
});
