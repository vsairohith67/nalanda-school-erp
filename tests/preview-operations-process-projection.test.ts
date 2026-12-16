import { expect, it } from "vitest";
import { copyOperationsChildObservation, projectOperationsChildObservation, projectOperationsStartupCode, validateOperationsChildObservation } from "../scripts/portable/operations-child-observation";
import { publicProcess } from "./helpers/operations-preparation-observation";
import { QaTrace, validateQaEvent } from "./helpers/qa-reliability";

// Pure metadata contracts only. No child, Compose, filesystem, environment or clock override.
const input = () => ({ executable: "docker", argv: ["--context", "default", "compose", "version", "--short"], startupCode: null,
  streamLimitBytes: 4096, stdoutBytes: 0, stderrBytes: 0,
  stdoutEndObserved: false, stderrEndObserved: false, stdoutCloseObserved: false, stderrCloseObserved: false });
const process = () => ({ exit: null, signal: "SIGTERM" as const, errorCategory: "TIMEOUT" as const, durationMs: 30083.8893, closed: true, settled: "UNKNOWN" as const });
const event = (value: unknown) => ({ seq: 1, elapsedMs: 1, kind: "END", phase: "compose-version", span: 1, attempt: 1, status: "FAIL", durationMs: 1, process: value, digests: null });

it("classifies only the fixed requested Compose operations, without resolving an executable or plugin", () => {
  expect(projectOperationsChildObservation(input())).toMatchObject({ command: "COMPOSE_VERSION", requestedOperand: "BARE_DOCKER", resolvedImage: "UNKNOWN", selectedPlugin: "UNKNOWN" });
  const config = projectOperationsChildObservation({ ...input(), argv: ["--context", "default", "compose", "--project-name", "PRIVATE_PROJECT", "-f", "C:\\PRIVATE\\compose.yml", "config", "--format", "json", "--no-env-resolution"] });
  expect(config.command).toBe("COMPOSE_CONFIG"); expect(JSON.stringify(config)).not.toMatch(/PRIVATE|compose\.yml/);
  expect(projectOperationsChildObservation({ ...input(), executable: "C:\\PRIVATE\\docker.exe" })).toMatchObject({ command: "OTHER", requestedOperand: "EXPLICIT_OPERAND", resolvedImage: "UNKNOWN" });
  expect(projectOperationsChildObservation({ ...input(), argv: ["--context", "other-private-context", "compose", "version", "--short"] }).command).toBe("OTHER");
});
it("projects startup resolution errno without exposing error message, path or unknown code", () => {
  expect(projectOperationsStartupCode({ code: "ENOENT", message: "PRIVATE_PATH" })).toBe("ENOENT");
  expect(projectOperationsStartupCode({ code: "EACCES", path: "PRIVATE_PATH" })).toBe("EACCES");
  expect(projectOperationsStartupCode({ code: "PRIVATE_CUSTOM_CODE", message: "PRIVATE_TEXT" })).toBe("OTHER");
  expect(projectOperationsStartupCode({ get code() { throw Error("PRIVATE_GETTER"); } })).toBe("OTHER");
});
it("keeps zero observed bytes distinct from a completed empty stream", () => {
  const incomplete = projectOperationsChildObservation(input());
  const complete = projectOperationsChildObservation({ ...input(), stdoutEndObserved: true, stdoutCloseObserved: true, stderrEndObserved: true, stderrCloseObserved: true });
  expect(incomplete.stdoutBytes).toBe(0); expect(complete.stdoutBytes).toBe(0);
  expect(incomplete.stdoutEndObserved).toBe(false); expect(complete.stdoutEndObserved).toBe(true);
  expect(incomplete.stderrCloseObserved).toBe(false); expect(complete.stderrCloseObserved).toBe(true);
});
it("bounds metadata counts independently for each stream without changing the original output limit", () => {
  const observed = projectOperationsChildObservation({ ...input(), stdoutBytes: 1_000_000, stderrBytes: 17 });
  expect(observed).toMatchObject({ streamLimitBytes: 4096, stdoutBytes: 4097, stdoutCountCapped: true, stderrBytes: 17, stderrCountCapped: false });
  expect(projectOperationsChildObservation({ ...input(), stdoutBytes: 4097 }).stdoutCountCapped).toBe(false);
  expect(() => projectOperationsChildObservation({ ...input(), stderrBytes: -1 })).toThrow("OPERATIONS_CHILD_OBSERVATION_INVALID");
});
it("rejects private keys, invented image/plugin identity and unbounded count substitutions", () => {
  const child = projectOperationsChildObservation(input());
  for (const bad of [{ ...child, pid: 123 }, { ...child, stdout: "PRIVATE_BYTES" }, { ...child, selectedPlugin: "C:\\PRIVATE\\plugin.exe" },
    { ...child, resolvedImage: "invented-image" }, { ...child, startupCode: "PRIVATE_CODE" }, { ...child, stdoutBytes: 4098 },
    { ...child, stderrCountCapped: true }, { ...child, stderrEndObserved: "UNKNOWN" }]) {
    expect(() => validateOperationsChildObservation(bad)).toThrow("OPERATIONS_CHILD_OBSERVATION_INVALID");
  }
});
it("copies only the validated fixed child shape and preserves timeout settlement refusal", () => {
  const child = projectOperationsChildObservation({ ...input(), stderrBytes: 12, stderrEndObserved: true });
  const privateObservation = { ...process(), child, pid: 999, path: "PRIVATE_PATH", stdout: "PRIVATE_OUTPUT", env: { PRIVATE_KEY: "PRIVATE_VALUE" } };
  const projected = publicProcess(privateObservation);
  expect(projected).toMatchObject({ exit: null, signal: "SIGTERM", errorCategory: "TIMEOUT", closed: true, settled: "UNKNOWN", child });
  expect(copyOperationsChildObservation(child)).toEqual(child); expect(copyOperationsChildObservation(child)).not.toBe(child);
  expect(JSON.stringify(projected)).not.toMatch(/PRIVATE|"pid"|"path"|"stdout"|"env"/);
});
it("keeps legacy six-field journals valid and admits only the new strict optional projection", () => {
  expect(() => validateQaEvent(event(process()))).not.toThrow();
  expect(() => validateQaEvent(event({ ...process(), child: projectOperationsChildObservation(input()) }))).not.toThrow();
  expect(() => validateQaEvent(event({ ...process(), child: undefined }))).toThrow("OPERATIONS_CHILD_OBSERVATION_INVALID");
  expect(() => validateQaEvent(event({ ...process(), arbitraryDiagnostic: "PRIVATE" }))).toThrow("QA_RELIABILITY_SCHEMA_INVALID");
});
it("retains the child snapshot on the existing phase while reusing first-byte and exit/close event names", () => {
  const trace = new QaTrace("operations", "local-single-node");
  const phase = trace.begin("compose-version", 1);
  for (const name of ["compose-spawn", "compose-first-stderr", "compose-exit", "compose-close"] as const) trace.end(trace.begin(name, 1));
  trace.end(phase, "FAIL", publicProcess({ ...process(), child: projectOperationsChildObservation({ ...input(), stderrBytes: 12, stderrEndObserved: true, stderrCloseObserved: true }) }));
  trace.finish("FAIL");
  const end = trace.events.find(value => value.kind === "END" && value.phase === "compose-version")!;
  expect(end).toMatchObject({ attempt: 1, status: "FAIL", process: { settled: "UNKNOWN", child: { stderrBytes: 12, stdoutBytes: 0, stdoutEndObserved: false } } });
  expect(trace.events.filter(value => value.phase === "compose-first-stderr")).toHaveLength(2);
  expect(trace.events.some(value => value.phase === "compose-first-stdout")).toBe(false);
  expect(trace.events.at(-1)?.status).toBe("FAIL"); expect(trace.directory).toBeUndefined();
});
