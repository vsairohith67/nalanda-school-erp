import { expect, it } from "vitest";
import { NativeReferenceFixtureLifetime, type NativeReferenceFixtureContext } from "./helpers/native-reference-fixture-lifetime";

// UNIT/CONTRACT only: real promises and AbortController, no timers, DB, SDK,
// filesystem, child, native process, or replay of the original service case.
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function context() {
  const controller = new AbortController();
  const finished: Array<() => Promise<void>> = [];
  const value: NativeReferenceFixtureContext = {
    signal: controller.signal,
    onTestFinished: callback => { finished.push(callback); }
  };
  return { controller, finished, value };
}

it("fixture lifetime: successful phases and actual finally settle before release", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<number>();
  const events: string[] = [];
  const body = lifetime.run(c.value, async scope => {
    try {
      const value = await scope.step(() => { events.push("phase"); return gate.promise; });
      return value + 1;
    } finally { events.push("finally"); }
  });
  expect(events).toEqual(["phase"]);
  expect(() => lifetime.assertIdle()).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  gate.resolve(4);
  await expect(body).resolves.toBe(5);
  await c.finished[0]();
  expect(events).toEqual(["phase", "finally"]);
  expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture lifetime: external timeout rejection cannot release a late original body", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context();
  const work = deferred<void>(), expiry = deferred<never>(), original = Error("SYNTHETIC_TEST_TIMEOUT");
  const events: string[] = [];
  const body = lifetime.run(c.value, async scope => {
    await scope.step(() => { events.push("in-flight"); return work.promise; });
    await scope.step(() => { events.push("forbidden-next-operation"); });
  });
  const runnerResult = Promise.race([body, expiry.promise]);
  c.controller.abort(original); expiry.reject(original);
  await expect(runnerResult).rejects.toBe(original);
  let nextStarted = false, cleanupStarted = false;
  expect(() => lifetime.run(context().value, () => { nextStarted = true; })).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  expect(() => lifetime.close(() => { cleanupStarted = true; })).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  expect(nextStarted).toBe(false); expect(cleanupStarted).toBe(false);
  work.resolve();
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  await c.finished[0]();
  expect(events).toEqual(["in-flight"]);
  expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture lifetime: cancellation mid-await stops a later independent action", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<string>();
  let following = 0;
  const body = lifetime.run(c.value, async scope => {
    await scope.step(() => gate.promise);
    await scope.step(() => { following++; });
  });
  c.controller.abort(Error("SYNTHETIC_CANCELLED")); gate.resolve("owned result");
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  expect(following).toBe(0); await c.finished[0]();
});

it("fixture lifetime: aborted context starts no preparation or service operation", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(); let started = false;
  c.controller.abort();
  const body = lifetime.run(c.value, () => { started = true; });
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  expect(started).toBe(false); await c.finished[0]();
  expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture lifetime: cancellation between phases prevents dispatch", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(); let dispatched = false;
  const body = lifetime.run(c.value, async scope => {
    await scope.step(() => "first");
    c.controller.abort();
    await scope.step(() => { dispatched = true; });
  });
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  expect(dispatched).toBe(false); await c.finished[0]();
});

it("fixture lifetime: onTestFinished waits for the original promise rather than its wrapper verdict", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<void>();
  const body = lifetime.run(c.value, scope => scope.step(() => gate.promise));
  c.controller.abort();
  let hookFinished = false;
  const hook = c.finished[0](); hook.then(() => { hookFinished = true; });
  await new Promise<void>(done => queueMicrotask(done));
  expect(hookFinished).toBe(false);
  gate.resolve();
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  await hook; expect(hookFinished).toBe(true);
});

it("fixture lifetime: synchronous lease claim rejects a concurrent body before it runs", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<void>();
  const body = lifetime.run(c.value, () => gate.promise); let second = 0;
  expect(() => lifetime.run(context().value, () => { second++; })).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  expect(second).toBe(0); gate.resolve(); await body; await c.finished[0]();
  const fresh = context(); await lifetime.run(fresh.value, () => { second++; }); await fresh.finished[0]();
  expect(second).toBe(1);
});

it("fixture lifetime: owned acquisition and finally cleanup remain tracked after cancellation", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context();
  const acquire = deferred<{ id: string }>(), cleanup = deferred<void>(), cleanupEntered = deferred<void>();
  const removed: string[] = []; let laterOperation = 0;
  const body = lifetime.run(c.value, async scope => {
    scope.checkpoint();
    // Record the acquired resource before the post-await cancellation check.
    const owned = await acquire.promise;
    try {
      scope.checkpoint();
      await scope.step(() => { laterOperation++; });
    } finally {
      cleanupEntered.resolve();
      await cleanup.promise;
      removed.push(owned.id);
    }
  });
  c.controller.abort(); acquire.resolve({ id: "SYNTHETIC_OWNED_ROW" });
  await cleanupEntered.promise;
  let fixtureRemoved = false;
  expect(() => lifetime.close(() => { fixtureRemoved = true; })).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  expect(fixtureRemoved).toBe(false); expect(removed).toEqual([]);
  cleanup.resolve();
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  await c.finished[0]();
  expect(laterOperation).toBe(0); expect(removed).toEqual(["SYNTHETIC_OWNED_ROW"]);
  await lifetime.close(() => { fixtureRemoved = true; }); expect(fixtureRemoved).toBe(true);
});

it("fixture lifetime: an original service failure is not replaced by cancellation", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<void>();
  const primary = Error("SYNTHETIC_SERVICE_FAILURE");
  const body = lifetime.run(c.value, scope => scope.step(() => gate.promise));
  c.controller.abort(); gate.reject(primary);
  await expect(body).rejects.toBe(primary); await c.finished[0]();
  expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture lifetime: synchronous body failure releases ownership and preserves identity", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), primary = Error("SYNTHETIC_BODY_FAILURE");
  const body = lifetime.run(c.value, () => { throw primary; });
  await expect(body).rejects.toBe(primary); await c.finished[0]();
  expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture lifetime: failed hook registration starts no body and leaves no lease", () => {
  const lifetime = new NativeReferenceFixtureLifetime(), primary = Error("SYNTHETIC_REGISTRATION_FAILURE"); let started = false;
  const c: NativeReferenceFixtureContext = { signal: new AbortController().signal, onTestFinished: () => { throw primary; } };
  expect(() => lifetime.run(c, () => { started = true; })).toThrow(primary);
  expect(started).toBe(false); expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture lifetime: cleanup owns closure synchronously and cannot admit another body", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), gate = deferred<void>(); let removed = 0, entered = false;
  const closing = lifetime.close(async () => { removed++; await gate.promise; });
  expect(() => lifetime.run(context().value, () => { entered = true; })).toThrow("NATIVE_REFERENCE_FIXTURE_CLOSED");
  expect(() => lifetime.close(() => { removed++; })).toThrow("NATIVE_REFERENCE_FIXTURE_CLOSED");
  expect(entered).toBe(false); expect(removed).toBe(1); gate.resolve(); await closing;
  expect(() => lifetime.assertIdle()).toThrow("NATIVE_REFERENCE_FIXTURE_CLOSED");
});

it("fixture lifetime: cleanup failure stays primary and the fixture cannot reopen", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), primary = Error("SYNTHETIC_CLEANUP_FAILURE");
  await expect(lifetime.close(() => { throw primary; })).rejects.toBe(primary);
  expect(() => lifetime.run(context().value, () => undefined)).toThrow("NATIVE_REFERENCE_FIXTURE_CLOSED");
});

it("fixture lifetime: a body that aborts after its final await cannot return late success", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context();
  const body = lifetime.run(c.value, async () => { await Promise.resolve(); c.controller.abort(); return "SYNTHETIC_LATE_RESULT"; });
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED"); await c.finished[0]();
});

it("fixture lifetime: replacing a context signal cannot revive the cancelled original body", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<void>();
  let laterOperation = false;
  const body = lifetime.run(c.value, async scope => {
    await scope.step(() => gate.promise);
    await scope.step(() => { laterOperation = true; });
  });
  c.controller.abort();
  c.value.signal = new AbortController().signal;
  expect(c.value.signal.aborted).toBe(false);
  gate.resolve();
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  await c.finished[0]();
  expect(laterOperation).toBe(false);
  expect(() => lifetime.assertIdle()).not.toThrow();
});
it("fixture abort marker: reports fixed last-started MFA once while retaining the late body", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<void>();
  const markers: string[] = []; let later = false;
  const body = lifetime.run(c.value, async scope => {
    await scope.step(() => gate.promise, "MFA_ENROLLMENT");
    await scope.step(() => { later = true; }, "NATIVE_REQUEST");
  }, phase => { markers.push(phase); });
  c.controller.abort({ privateValue: "SYNTHETIC_REASON_NEVER_REPORTED" }); c.controller.abort();
  expect(markers).toEqual(["MFA_ENROLLMENT"]);
  expect(() => lifetime.close(() => undefined)).toThrow("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  gate.resolve(); await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED");
  await c.finished[0](); expect(later).toBe(false); expect(markers).toEqual(["MFA_ENROLLMENT"]);
});

it("fixture abort marker: last-started route supersedes completed role preparation", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), entered = deferred<void>(), gate = deferred<void>();
  const markers: string[] = [];
  const body = lifetime.run(c.value, async scope => {
    await scope.step(() => undefined, "ROLE_FIXTURE");
    await scope.step(() => { entered.resolve(); return gate.promise; }, "REFERENCE_ROUTE");
  }, phase => { markers.push(phase); });
  await entered.promise; c.controller.abort(); expect(markers).toEqual(["REFERENCE_ROUTE"]);
  gate.resolve(); await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED"); await c.finished[0]();
});

it("fixture abort marker: already aborted context emits NOT_STARTED without dispatch", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context();
  const markers: string[] = []; let started = false; c.controller.abort("SYNTHETIC_PRIVATE_REASON");
  const body = lifetime.run(c.value, () => { started = true; }, phase => { markers.push(phase); });
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_ABORTED"); await c.finished[0]();
  expect(started).toBe(false); expect(markers).toEqual(["NOT_STARTED"]);
});

it("fixture abort marker: unknown phase refuses before action and never becomes output", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context();
  const markers: string[] = []; let started = false;
  const body = lifetime.run(c.value, scope => scope.step(() => { started = true; }, "SYNTHETIC_UNKNOWN_VALUE" as never), phase => { markers.push(phase); });
  await expect(body).rejects.toThrow("NATIVE_REFERENCE_FIXTURE_PHASE_INVALID"); await c.finished[0](); c.controller.abort();
  expect(started).toBe(false); expect(markers).toEqual([]);
});

it("fixture abort marker: throwing sink preserves primary service error and settlement", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(), gate = deferred<void>();
  const primary = Error("SYNTHETIC_PRIMARY_SERVICE_FAILURE"); let reports = 0;
  const body = lifetime.run(c.value, scope => scope.step(() => gate.promise, "NATIVE_AUTHORIZATION"), () => { reports++; throw Error("SYNTHETIC_SINK_FAILURE"); });
  expect(() => c.controller.abort()).not.toThrow(); gate.reject(primary);
  await expect(body).rejects.toBe(primary); await c.finished[0]();
  expect(reports).toBe(1); expect(() => lifetime.assertIdle()).not.toThrow();
});

it("fixture abort marker: settlement removes listener before a later context abort", async () => {
  const lifetime = new NativeReferenceFixtureLifetime(), c = context(); const markers: string[] = [];
  await expect(lifetime.run(c.value, scope => scope.step(() => 7, "REFERENCE_ROUTE"), phase => { markers.push(phase); })).resolves.toBe(7);
  await c.finished[0](); c.controller.abort(); expect(markers).toEqual([]);
  expect(() => lifetime.assertIdle()).not.toThrow();
});
