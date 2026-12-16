// Real queue and installed Tauri wrapper; fake window IPC, no native backend/process.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DraftSaveEvent } from "@/apps/nalanda-cross-platform/src/draft-save-observation";

const entered: DraftSaveEvent = "DRAFT_SAVE_ENTERED";
const outcome: DraftSaveEvent = "DRAFT_SAVE_REFERENCE_REQUIRED";
const canary = "INVENTED_PRIVATE_NATIVE_ERROR";
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};
type Write = (event: string) => Promise<void>;
async function subject(write: Write = async () => undefined) {
  const saved: string[] = [];
  const invoke = vi.fn(async (command: string, args?: { event?: string }, options?: unknown) => {
    if (options !== undefined) throw Error("UNEXPECTED_NATIVE_OPTIONS");
    if (command === "diagnostic_record" && args && Object.keys(args).length === 1 && typeof args.event === "string") {
      const event = args.event;
      await write(event); saved.push(event); return;
    }
    if (command === "diagnostic_export" && args && Object.keys(args).length === 0) return {
      schemaVersion: 1, appVersion: "0.1.0", platform: "synthetic-port", generatedAtEpoch: 12,
      syncStateCounts: {}, safeEvents: [...saved].reverse().map(safeErrorCode => ({ occurredAtEpoch: 12, safeErrorCode })),
    };
    throw Error("UNEXPECTED_NATIVE_PORT");
  });
  // Installed core.js forwards (command, args = {}, options) to this exact port.
  // Fail every non-diagnostic request; no plugin/Stronghold/backend action runs.
  const nativeWindow = { __TAURI_INTERNALS__: { invoke } };
  vi.stubGlobal("window", nativeWindow);
  const native = await import("@/apps/nalanda-cross-platform/src/native");
  return { native, invoke, saved, nativeWindow };
}
beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("F-OBS queue does not retain browser-preview observations for later native delivery", async () => {
  const s = await subject();
  vi.stubGlobal("window", {});
  for (let i = 0; i < 16; i++) expect(s.native.observeDraftSave(entered)).toBeUndefined();
  vi.stubGlobal("window", s.nativeWindow);
  s.native.observeDraftSave(entered);
  await s.native.exportDiagnostics();
  expect(s.saved).toEqual([entered]);
  expect(s.invoke.mock.calls.filter(([command]) => command === "diagnostic_record")).toEqual([["diagnostic_record", { event: entered }, undefined]]);
}, 5000);

it("F-OBS queue rejects unknown event values before the IPC port", async () => {
  const s = await subject();
  expect(s.native.observeDraftSave(canary as DraftSaveEvent)).toBeUndefined();
  await s.native.exportDiagnostics();
  expect(s.saved).toEqual([]);
  expect(s.invoke.mock.calls).toEqual([["diagnostic_export", {}, undefined]]);
  expect(JSON.stringify(s.invoke.mock.calls)).not.toContain(canary);
}, 5000);

it("F-OBS queue returns immediately preserves FIFO and delays export until prior writes settle", async () => {
  const firstStarted = deferred(), secondStarted = deferred(), firstGate = deferred(), secondGate = deferred();
  const started: string[] = [];
  const s = await subject(async event => {
    started.push(event);
    if (started.length === 1) { firstStarted.resolve(); await firstGate.promise; }
    else { secondStarted.resolve(); await secondGate.promise; }
  });
  expect(s.native.observeDraftSave(entered)).toBeUndefined();
  expect(s.native.observeDraftSave(outcome)).toBeUndefined();
  expect(started).toEqual([]);
  const exported = s.native.exportDiagnostics();
  try {
    await firstStarted.promise;
    expect(started).toEqual([entered]);
    expect(s.invoke.mock.calls.some(([command]) => command === "diagnostic_export")).toBe(false);
    firstGate.resolve(); await secondStarted.promise;
    expect(started).toEqual([entered, outcome]);
    expect(s.invoke.mock.calls.some(([command]) => command === "diagnostic_export")).toBe(false);
    secondGate.resolve();
    expect((await exported).safeEvents.map(row => row.safeErrorCode)).toEqual([outcome, entered]);
    expect(s.invoke.mock.calls.map(([command]) => command)).toEqual(["diagnostic_record", "diagnostic_record", "diagnostic_export"]);
  } finally { firstGate.resolve(); secondGate.resolve(); await exported; }
}, 5000);

it("F-OBS queue contains write failure and continues without exporting exception text", async () => {
  const s = await subject(async event => { if (event === entered) throw Error(canary); });
  s.native.observeDraftSave(entered); s.native.observeDraftSave(outcome);
  const exported = await s.native.exportDiagnostics();
  expect(s.saved).toEqual([outcome]);
  expect(exported.safeEvents.map(row => row.safeErrorCode)).toEqual([outcome]);
  expect(s.invoke.mock.calls).toEqual([["diagnostic_record", { event: entered }, undefined], ["diagnostic_record", { event: outcome }, undefined], ["diagnostic_export", {}, undefined]]);
  expect(JSON.stringify({ exported, calls: s.invoke.mock.calls })).not.toContain(canary);
}, 5000);

it("F-OBS queue caps pending observations at sixteen and releases capacity after settlement", async () => {
  const started = deferred(), gate = deferred(); let attempted = 0;
  const s = await subject(async () => { if (++attempted === 1) { started.resolve(); await gate.promise; } });
  for (let i = 0; i < 18; i++) s.native.observeDraftSave(entered);
  const exported = s.native.exportDiagnostics();
  try {
    await started.promise; expect(attempted).toBe(1); gate.resolve(); await exported;
    expect(s.saved).toHaveLength(16);
    s.native.observeDraftSave(outcome); await s.native.exportDiagnostics();
    expect(s.saved).toHaveLength(17); expect(s.saved[16]).toBe(outcome);
    expect(s.invoke.mock.calls.filter(([command]) => command === "diagnostic_export")).toHaveLength(2);
  } finally { gate.resolve(); await exported; }
}, 5000);

it("F-OBS repeated exports do not replay or manufacture observation writes", async () => {
  const s = await subject();
  s.native.observeDraftSave(entered); s.native.observeDraftSave(outcome);
  const first = await s.native.exportDiagnostics(), second = await s.native.exportDiagnostics();
  expect(first.safeEvents.map(row => row.safeErrorCode)).toEqual([outcome, entered]);
  expect(second).toEqual(first);
  expect(s.saved).toEqual([entered, outcome]);
  expect(s.invoke.mock.calls.map(([command]) => command)).toEqual(["diagnostic_record", "diagnostic_record", "diagnostic_export", "diagnostic_export"]);
}, 5000);
