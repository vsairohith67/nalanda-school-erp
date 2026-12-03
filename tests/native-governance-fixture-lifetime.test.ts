import { expect, it } from "vitest";
import { NativeGovernanceFixtureLifetime } from "./helpers/native-governance-fixture-lifetime";

// UNIT/CONTRACT only: real promises/AbortController, no DB/SDK/child/service
// execution and no replay or attribution of the original 15000ms failure.
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function context() {
  const controller = new AbortController(), finished: Array<() => Promise<void>> = [];
  const task = { result: { state: "run" } };
  const value = { task, signal: controller.signal, onTestFinished: (callback: () => Promise<void>) => { finished.push(callback); } };
  return { controller, finished, task, value };
}

it("governance lifetime: one real finish hook closes trace only after body and actual result", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context();
  const closed: string[] = [];
  const body = owner.run(c.value, scope => scope.step(() => 7), () => { closed.push(c.task.result.state); });
  await expect(body).resolves.toBe(7);
  expect(c.finished).toHaveLength(1); expect(closed).toEqual([]);
  expect(owner.owns(c.task)).toBe(true);
  expect(() => owner.assertIdle()).toThrow("NATIVE_GOVERNANCE_TRACE_UNSETTLED");
  c.task.result.state = "pass"; await c.finished[0]();
  expect(closed).toEqual(["pass"]); expect(owner.owns(c.task)).toBe(false);
  expect(() => owner.assertIdle()).not.toThrow();
});

it("governance lifetime: timed-out late body keeps next setup, cleanup and original trace owned", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context();
  const work = deferred<void>(), expiry = deferred<never>(), primary = Error("SYNTHETIC_OUTER_TIMEOUT");
  const closed: string[] = []; let later = false, next = false, removed = false;
  const body = owner.run(c.value, async scope => {
    await scope.step(() => work.promise);
    await scope.step(() => { later = true; });
  }, () => { closed.push(c.task.result.state); });
  const verdict = Promise.race([body, expiry.promise]);
  c.controller.abort(primary); expiry.reject(primary); c.task.result.state = "fail";
  await expect(verdict).rejects.toBe(primary);
  const finish = c.finished[0]();
  expect(() => owner.run(context().value, () => { next = true; }, () => undefined)).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  expect(() => owner.close(() => { removed = true; })).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  expect(closed).toEqual([]); expect(next).toBe(false); expect(removed).toBe(false);
  work.resolve(); await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED"); await finish;
  expect(later).toBe(false); expect(closed).toEqual(["fail"]);
  await owner.close(() => { removed = true; }); expect(removed).toBe(true);
});

it("governance lifetime: body release cannot admit next setup before its trace hook runs", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context(); let next = false, cleanup = false;
  await owner.run(c.value, () => undefined, () => undefined);
  expect(() => owner.run(context().value, () => { next = true; }, () => undefined)).toThrow("NATIVE_GOVERNANCE_TRACE_UNSETTLED");
  expect(() => owner.close(() => { cleanup = true; })).toThrow("NATIVE_GOVERNANCE_TRACE_UNSETTLED");
  expect(next).toBe(false); expect(cleanup).toBe(false);
  c.task.result.state = "pass"; await c.finished[0]();
  const fresh = context(); await owner.run(fresh.value, () => { next = true; }, () => undefined);
  fresh.task.result.state = "pass"; await fresh.finished[0](); expect(next).toBe(true);
});

it("governance lifetime: original task identity survives mutable context replacement", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context(), gate = deferred<void>();
  const originalTask = c.task, foreignTask = { result: { state: "pass" } }, closed: Array<{ task: object; state: string }> = [];
  const body = owner.run(c.value, scope => scope.step(() => gate.promise), () => { closed.push({ task: originalTask, state: originalTask.result.state }); });
  c.value.task = foreignTask; originalTask.result.state = "fail";
  expect(owner.owns(foreignTask)).toBe(false); expect(owner.owns(originalTask)).toBe(true);
  gate.resolve(); await body; await c.finished[0]();
  expect(closed).toEqual([{ task: originalTask, state: "fail" }]);
});

it("governance lifetime: original rejection remains primary while captured failure trace closes", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context(), primary = Error("SYNTHETIC_SERVICE_FAILURE");
  const closed: string[] = [];
  const body = owner.run(c.value, () => { throw primary; }, () => { closed.push(c.task.result.state); });
  await expect(body).rejects.toBe(primary); c.task.result.state = "fail"; await c.finished[0]();
  expect(closed).toEqual(["fail"]); expect(() => owner.assertIdle()).not.toThrow();
});

it("governance lifetime: failed trace close retains ownership and refuses destructive cleanup", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context(), primary = Error("SYNTHETIC_TRACE_FAILURE"); let cleanup = false;
  await owner.run(c.value, () => undefined, () => { throw primary; }); c.task.result.state = "fail";
  await expect(c.finished[0]()).rejects.toBe(primary);
  expect(owner.owns(c.task)).toBe(true);
  expect(() => owner.close(() => { cleanup = true; })).toThrow("NATIVE_GOVERNANCE_TRACE_UNSETTLED");
  expect(cleanup).toBe(false);
});

it("governance lifetime: failed hook registration invokes no body and leaves afterEach ownership", () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context(), primary = Error("SYNTHETIC_REGISTRATION_FAILURE"); let body = false, trace = false;
  c.value.onTestFinished = () => { throw primary; };
  expect(() => owner.run(c.value, () => { body = true; }, () => { trace = true; })).toThrow(primary);
  expect(body).toBe(false); expect(trace).toBe(false); expect(owner.owns(c.task)).toBe(false);
  expect(() => owner.assertIdle()).not.toThrow();
});

it("governance lifetime: owned finally work finishes before the original failure trace", async () => {
  const owner = new NativeGovernanceFixtureLifetime(), c = context(), work = deferred<void>(), cleanup = deferred<void>(), entered = deferred<void>();
  const events: string[] = [];
  const body = owner.run(c.value, async scope => {
    try { await scope.step(() => work.promise); }
    finally { entered.resolve(); await cleanup.promise; events.push("owned-finally"); }
  }, () => { events.push("trace-" + c.task.result.state); });
  c.controller.abort(); c.task.result.state = "fail"; work.resolve(); await entered.promise;
  const finish = c.finished[0](); expect(events).toEqual([]);
  expect(() => owner.close(() => undefined)).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  cleanup.resolve(); await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED"); await finish;
  expect(events).toEqual(["owned-finally", "trace-fail"]);
});

it("governance lifetime: closed fixture cannot admit another body or trace owner", async () => {
  const owner = new NativeGovernanceFixtureLifetime(); let started = false;
  await owner.close(() => undefined);
  expect(() => owner.run(context().value, () => { started = true; }, () => undefined)).toThrow("NATIVE_REFERENCE_FIXTURE_CLOSED");
  expect(started).toBe(false);
});
