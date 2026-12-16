// Bounded metadata only: no process/OS/filesystem lookup and no output content.
export type OperationsChildObservation = {
  command: "COMPOSE_VERSION" | "COMPOSE_CONFIG" | "OTHER";
  requestedOperand: "BARE_DOCKER" | "EXPLICIT_OPERAND" | "OTHER";
  resolvedImage: "UNKNOWN"; selectedPlugin: "UNKNOWN";
  startupCode: "ENOENT" | "EACCES" | "OTHER" | null;
  streamLimitBytes: number; stdoutBytes: number; stderrBytes: number;
  stdoutCountCapped: boolean; stderrCountCapped: boolean;
  stdoutEndObserved: boolean; stderrEndObserved: boolean;
  stdoutCloseObserved: boolean; stderrCloseObserved: boolean;
};
const keys = ["command", "requestedOperand", "resolvedImage", "selectedPlugin", "startupCode", "streamLimitBytes", "stdoutBytes", "stderrBytes", "stdoutCountCapped", "stderrCountCapped", "stdoutEndObserved", "stderrEndObserved", "stdoutCloseObserved", "stderrCloseObserved"] as const;
const fail = (): never => { throw Error("OPERATIONS_CHILD_OBSERVATION_INVALID"); };
export function projectOperationsStartupCode(error: unknown): Exclude<OperationsChildObservation["startupCode"], null> {
  try {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    return code === "ENOENT" || code === "EACCES" ? code : "OTHER";
  } catch { return "OTHER"; }
}
export function validateOperationsChildObservation(value: unknown): asserts value is OperationsChildObservation {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  const x = value as OperationsChildObservation;
  if (Object.keys(x).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(x, key))) fail();
  if (!["COMPOSE_VERSION", "COMPOSE_CONFIG", "OTHER"].includes(x.command) || !["BARE_DOCKER", "EXPLICIT_OPERAND", "OTHER"].includes(x.requestedOperand) ||
      x.resolvedImage !== "UNKNOWN" || x.selectedPlugin !== "UNKNOWN" || ![null, "ENOENT", "EACCES", "OTHER"].includes(x.startupCode)) fail();
  if (x.command !== "OTHER" && x.requestedOperand !== "BARE_DOCKER") fail();
  if (!Number.isSafeInteger(x.streamLimitBytes) || x.streamLimitBytes < 1 || x.streamLimitBytes > 1024 * 1024) fail();
  for (const name of ["stdout", "stderr"] as const) {
    const bytes = x[`${name}Bytes`], capped = x[`${name}CountCapped`];
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > x.streamLimitBytes + 1 || typeof capped !== "boolean" || capped && bytes !== x.streamLimitBytes + 1 ||
        typeof x[`${name}EndObserved`] !== "boolean" || typeof x[`${name}CloseObserved`] !== "boolean") fail();
  }
}
export function copyOperationsChildObservation(value: unknown): OperationsChildObservation {
  validateOperationsChildObservation(value);
  return Object.fromEntries(keys.map(key => [key, value[key]])) as OperationsChildObservation;
}
export function projectOperationsChildObservation(input: {
  executable: string; argv: readonly string[]; startupCode: OperationsChildObservation["startupCode"];
  streamLimitBytes: number; stdoutBytes: number; stderrBytes: number;
  stdoutEndObserved: boolean; stderrEndObserved: boolean; stdoutCloseObserved: boolean; stderrCloseObserved: boolean;
}): OperationsChildObservation {
  const version = input.executable === "docker" && input.argv.length === 5 && input.argv.every((arg, index) => arg === ["--context", "default", "compose", "version", "--short"][index]);
  const config = input.executable === "docker" && input.argv[0] === "--context" && input.argv[1] === "default" && input.argv[2] === "compose" &&
    JSON.stringify(input.argv.slice(-4)) === JSON.stringify(["config", "--format", "json", "--no-env-resolution"]);
  // Explicit vs bare is request shape only, never evidence of the OS-selected image.
  const requestedOperand = input.executable === "docker" ? "BARE_DOCKER" : /[\\/]/.test(input.executable) ? "EXPLICIT_OPERAND" : "OTHER";
  const cap = input.streamLimitBytes + 1;
  for (const bytes of [input.stdoutBytes, input.stderrBytes]) if (!Number.isSafeInteger(bytes) || bytes < 0) fail();
  const result: OperationsChildObservation = {
    command: version ? "COMPOSE_VERSION" : config ? "COMPOSE_CONFIG" : "OTHER", requestedOperand,
    resolvedImage: "UNKNOWN", selectedPlugin: "UNKNOWN", startupCode: input.startupCode,
    streamLimitBytes: input.streamLimitBytes, stdoutBytes: Math.min(input.stdoutBytes, cap), stderrBytes: Math.min(input.stderrBytes, cap),
    stdoutCountCapped: input.stdoutBytes > cap, stderrCountCapped: input.stderrBytes > cap,
    stdoutEndObserved: input.stdoutEndObserved, stderrEndObserved: input.stderrEndObserved,
    stdoutCloseObserved: input.stdoutCloseObserved, stderrCloseObserved: input.stderrCloseObserved
  };
  validateOperationsChildObservation(result); return result;
}
