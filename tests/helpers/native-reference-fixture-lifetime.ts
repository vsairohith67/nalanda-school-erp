// Fixed LAST_STARTED marker only, never an active internal call or cause claim.
const PHASES = [
  "UNLABELLED_STEP",
  "ROLE_FIXTURE",
  "ROLE_READBACK",
  "WEB_SESSION",
  "MFA_ENROLLMENT",
  "MFA_READBACK",
  "MFA_CONFIRMATION",
  "NATIVE_REQUEST",
  "NATIVE_AUTHORIZATION",
  "DEVICE_APPROVAL",
  "BEFORE_EXCHANGE",
  "NATIVE_EXCHANGE",
  "REFERENCE_ROUTE",
] as const;
type NativeReferenceFixturePhase = typeof PHASES[number];
export type NativeReferenceFixtureAbortPhase = NativeReferenceFixturePhase | "NOT_STARTED";

/** Own one asynchronous fixture body until it actually settles.
 * Cancellation stops later fixture operations; an already dispatched service
 * call remains owned until its real promise and finally cleanup finish.
 */
export type NativeReferenceFixtureContext = {
  signal: AbortSignal;
  onTestFinished: (callback: () => Promise<void>) => unknown;
};
export type NativeReferenceFixtureScope = {
  checkpoint(): void;
  step<T>(action: () => T | Promise<T>, phase?: NativeReferenceFixturePhase): Promise<T>;
};

export class NativeReferenceFixtureLifetime {
  private pending: Promise<void> | null = null;
  private closed = false;

  assertIdle() {
    if (this.closed) throw Error("NATIVE_REFERENCE_FIXTURE_CLOSED");
    if (this.pending) throw Error("NATIVE_REFERENCE_FIXTURE_BODY_UNSETTLED");
  }

  run<T>(context: NativeReferenceFixtureContext, body: (scope: NativeReferenceFixtureScope) => T | Promise<T>, reportAbort?: (lastStarted: NativeReferenceFixtureAbortPhase) => void): Promise<T> {
    // Claim synchronously, before registration, body invocation or any await.
    this.assertIdle();
    const signal = context.signal;
    let resolve!: () => void;
    const settled = new Promise<void>(done => { resolve = done; });
    this.pending = settled;
    let lastStarted: NativeReferenceFixtureAbortPhase = "NOT_STARTED", reported = false;
    const onAbort = () => {
      if (reported) return;
      reported = true;
      // Never read signal.reason, raw values or dynamic error text. A sink
      // cannot replace the primary outcome or release the original body.
      try { reportAbort?.(lastStarted); } catch { /* preserve primary outcome */ }
    };
    const release = () => { signal.removeEventListener("abort", onAbort); this.pending = null; resolve(); };
    const checkpoint = () => {
      if (signal.aborted) throw Error("NATIVE_REFERENCE_FIXTURE_ABORTED");
    };
    const scope: NativeReferenceFixtureScope = {
      checkpoint,
      async step(action, phase = "UNLABELLED_STEP") {
        checkpoint();
        if (!PHASES.includes(phase)) throw Error("NATIVE_REFERENCE_FIXTURE_PHASE_INVALID");
        lastStarted = phase;
        const value = await action();
        checkpoint();
        return value;
      }
    };
    try {
      // Vitest's existing hook cap owns this wait. No new timer, grace period
      // or promise cancellation is manufactured here.
      context.onTestFinished(() => settled);
      if (reportAbort) {
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }
    } catch (primary) {
      release();
      throw primary;
    }
    return (async () => {
      try {
        checkpoint();
        const value = await body(scope);
        checkpoint();
        return value;
      } finally { release(); }
    })();
  }

  close<T>(action: () => T | Promise<T>): Promise<T> {
    // Never disconnect/remove while a timed-out body still owns the fixture.
    this.assertIdle();
    this.closed = true;
    return (async () => action())();
  }
}
