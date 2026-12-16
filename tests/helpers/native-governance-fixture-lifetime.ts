import { NativeReferenceFixtureLifetime, type NativeReferenceFixtureContext, type NativeReferenceFixtureScope } from "./native-reference-fixture-lifetime";

type Context = NativeReferenceFixtureContext & { task: object };
/** A thin trace-ownership adapter over the already-qualified body controller.
 * Reuses its ONE existing finish hook/cap; adds no timer, wait or grace window.
 */
export class NativeGovernanceFixtureLifetime {
  private readonly bodies = new NativeReferenceFixtureLifetime();
  private owned: object | null = null;

  assertIdle() {
    this.bodies.assertIdle();
    if (this.owned) throw Error("NATIVE_GOVERNANCE_TRACE_UNSETTLED");
  }
  owns(task: object) { return this.owned === task; }

  run<T>(context: Context, body: (scope: NativeReferenceFixtureScope) => T | Promise<T>, finishOriginalTrace: () => void): Promise<T> {
    this.assertIdle();
    const task = context.task;
    this.owned = task;
    try {
      return this.bodies.run({
        signal: context.signal,
        onTestFinished: wait => context.onTestFinished(async () => {
          await wait(); // Real original body, including its finally cleanup.
          if (this.owned !== task) throw Error("NATIVE_GOVERNANCE_OWNER_CHANGED");
          // Original task/span/result is captured by the caller. If trace close
          // fails, ownership stays retained and later setup/teardown refuses.
          finishOriginalTrace();
          this.owned = null;
        })
      }, body);
    } catch (primary) {
      // The body controller throws synchronously only before invoking a body.
      // Let the original afterEach close this failed registration's own span.
      this.owned = null;
      throw primary;
    }
  }

  close<T>(action: () => T | Promise<T>): Promise<T> {
    this.assertIdle();
    return this.bodies.close(action);
  }
}
