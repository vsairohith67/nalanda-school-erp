// UNIT_OR_CONTRACT: real Node child/process-owner lifecycle only, no operational imports.
// This standalone collection has no prepareOperations/observation/Prisma/SDK/DB dependency.
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OperationsProcessError, OperationsProcessOwner } from "../scripts/portable/operations-preparation-process";

const env = { NODE_ENV: "test" as const, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
const options = { cwd: process.cwd(), env, timeoutMs: 3000, maxBuffer: 4096 };
async function failure(pending: ReturnType<OperationsProcessOwner["run"]>) {
  try { await pending; throw Error("EXPECTED_HARNESS_FAILURE"); }
  catch (error) { expect(error).toBeInstanceOf(OperationsProcessError); return error as OperationsProcessError; }
}

describe.sequential("standalone process deadline and child-written retention contracts (HARNESS_ONLY)", () => {
  it("preserves the original 300ms timeout and uncertain Windows settlement", async () => {
    const owner = new OperationsProcessOwner();
    const pending = owner.run(process.execPath, ["-e", "setTimeout(()=>process.exit(0),5000)"], { ...options, timeoutMs: 300 });
    const error = await failure(pending);
    expect(error.observation).toMatchObject({ errorCategory: "TIMEOUT", closed: true });
    expect(error.observation.settled).toBe(process.platform === "win32" ? "UNKNOWN" : "PASS");
    expect(owner.settled).toBe(process.platform !== "win32");
  });
  it("retains the real child-written partial file after write acknowledgement and cancellation", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "nalanda-operations-process-")));
    const file = path.join(root, "partial.json");
    const owner = new OperationsProcessOwner();
    const controller = new AbortController();
    let acknowledged = false, actualClose = false;
    try {
      // The controlled child has exactly one stdout write, strictly after writeFileSync returns.
      // Its existing 5s keepalive is not awaited; actual stdout acknowledgement triggers cancellation.
      const code = `require('fs').writeFileSync(${JSON.stringify(file)},'{');process.stdout.write('NPS_PARTIAL_FILE_READY');setTimeout(()=>process.exit(0),5000)`;
      const pending = owner.run(process.execPath, ["-e", code], {
        ...options, signal: controller.signal,
        onEvent: event => {
          if (event.stage === "first-stdout") { acknowledged = true; controller.abort(); }
          if (event.stage === "close") actualClose = true;
        }
      });
      const error = await failure(pending);
      expect(acknowledged).toBe(true);
      expect(actualClose).toBe(true);
      expect(controller.signal.aborted).toBe(true);
      expect(error.observation).toMatchObject({ errorCategory: "CANCELLED", closed: true });
      expect(await readFile(file, "utf8")).toBe("{");
      expect(error.observation.settled).toBe(process.platform === "win32" ? "UNKNOWN" : "PASS");
      expect(owner.settled).toBe(process.platform !== "win32");
    } finally {
      // This fixed child has no descendants. Only actual close permits this harness's own cleanup;
      // the production owner still retains UNKNOWN on Windows. Missing close retains the fixture.
      if (actualClose) await rm(root, { recursive: true });
    }
  });
});
