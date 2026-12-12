// Pure request-bound protocol/helper controls. Every process port is a strict fake.
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { AndroidHintReader, hintReaderComponent, hintReaderPackage, nativeHintGuards, parseHintBundle, projectNativeHintRefusal, type HintCaptureFailure } from "@/apps/nalanda-cross-platform/tests/native/android-hint-reader";

const nonce = "0".repeat(32), refusal = "ANDROID_NATIVE_HINT_CAPTURE_REFUSED";
const canary = "PRIVATE_HELPER_CANARY", artifactHash = "a".repeat(64);
const apkPath = "/data/app/synthetic/base.apk";
const xml = '<hierarchy><node package="com.nalandaps.erp" class="android.widget.TextView" password="false" focused="false" clickable="false" enabled="true" bounds="[0,0][100,100]" text="SYNTHETIC_DISPLAY" content-desc="" resource-id="" hint=""/></hierarchy>';
function passFrame(body = xml, request = nonce) {
  const bytes = Buffer.from(body);
  return [
    "INSTRUMENTATION_RESULT: nps_protocol=NPS_NATIVE_HINT_TREE_V1",
    `INSTRUMENTATION_RESULT: nps_nonce=${request}`,
    "INSTRUMENTATION_RESULT: nps_status=PASS",
    `INSTRUMENTATION_RESULT: nps_payload=${bytes.toString("base64")}`,
    `INSTRUMENTATION_RESULT: nps_bytes=${bytes.length}`,
    `INSTRUMENTATION_RESULT: nps_sha256=${createHash("sha256").update(bytes).digest("hex")}`,
    "INSTRUMENTATION_CODE: -1", "",
  ].join("\n");
}
function refusedFrame(guard: string, request = nonce) {
  return [
    "INSTRUMENTATION_RESULT: nps_protocol=NPS_NATIVE_HINT_TREE_V1",
    `INSTRUMENTATION_RESULT: nps_nonce=${request}`,
    "INSTRUMENTATION_RESULT: nps_status=REFUSED",
    `INSTRUMENTATION_RESULT: nps_guard=${guard}`,
    "INSTRUMENTATION_CODE: 0", "",
  ].join("\n");
}
function traceFailure(frame: string) {
  const trace: HintCaptureFailure = { stage: "ADMISSION", guard: "ADMISSION" };
  expect(() => parseHintBundle(frame, nonce, trace)).toThrow(refusal);
  for (const raw of [canary, nonce, apkPath, "<hierarchy", "nps_payload"]) expect(JSON.stringify(trace)).not.toContain(raw);
  return trace;
}
function fixture(options: { instrument?: (request: string) => string; settled?: boolean; badIdentity?: boolean; liveProcess?: boolean } = {}) {
  const requests: string[] = [];
  const run = vi.fn(async (args: string[]) => {
    if (args.slice(0, 3).join(" ") === "shell am instrument") {
      expect(args.slice(3, 7)).toEqual(["-w", "-r", "-e", "nonce"]);
      expect(args[8]).toBe(hintReaderComponent);
      requests.push(args[7]);
      return options.instrument ? options.instrument(args[7]) : passFrame(xml, args[7]);
    }
    if (args.join(" ") === `shell pm path ${hintReaderPackage}`) return options.badIdentity ? canary : `package:${apkPath}`;
    if (args.join(" ") === `shell sha256sum ${apkPath}`) return `${artifactHash}  ${apkPath}`;
    if (args.join(" ") === `shell am force-stop ${hintReaderPackage}`) return "";
    if (args.join(" ") === "shell ps -A -o NAME") return `NAME\n${options.liveProcess ? hintReaderPackage : "synthetic.other"}\n`;
    throw Error("UNEXPECTED_FAKE_HELPER_PORT");
  });
  const reader = new AndroidHintReader(run, () => options.settled ?? true, { apk: "SYNTHETIC_APK_NOT_READ", sha256: artifactHash });
  reader.state.hashVerified = true; // Fixture-only prior installation admission.
  return { reader, run, requests };
}
function privateFree(s: ReturnType<typeof fixture>) {
  const projected = JSON.stringify(s.reader.state);
  for (const value of [canary, apkPath, "SYNTHETIC_APK_NOT_READ", "<hierarchy", "nps_payload", ...s.requests]) expect(projected).not.toContain(value);
}

it("HINT-GUARD projects only known request-bound native refusal categories", () => {
  const expected = ["NONCE", "AUTOMATION", "SERVICE_INFO", "SERVICE_CONFIGURATION", "IDLE_READINESS", "ROOT_OWNERSHIP", "WINDOW_OWNERSHIP", "DISPLAY_REGION", "ROOT_VISIBILITY", "NODE_TREE", "SERIALIZATION"];
  expect([...nativeHintGuards]).toEqual(expected);
  for (const guard of expected) expect(projectNativeHintRefusal(refusedFrame(guard), nonce)).toBe(guard);
});

it("HINT-GUARD rejects malformed foreign duplicate oversized and payload-bearing refusal frames", () => {
  const valid = refusedFrame("IDLE_READINESS");
  const invalid = [
    refusedFrame(canary), refusedFrame("IDLE_READINESS", "1".repeat(32)),
    valid.replace("NPS_NATIVE_HINT_TREE_V1", canary), valid.replace("nps_status=REFUSED", "nps_status=PASS"),
    valid.replace("INSTRUMENTATION_CODE: 0", "INSTRUMENTATION_CODE: -1"),
    valid.replace("INSTRUMENTATION_CODE: 0", "INSTRUMENTATION_RESULT: nps_guard=IDLE_READINESS\nINSTRUMENTATION_CODE: 0"),
    valid + "INSTRUMENTATION_CODE: 0\n", valid + `INSTRUMENTATION_RESULT: nps_payload=${canary}\n`,
    `INSTRUMENTATION_RESULT: nps_payload=${canary}\n` + valid, " ".repeat(1025), passFrame(),
  ];
  for (const frame of invalid) expect(projectNativeHintRefusal(frame, nonce)).toBeNull();
  expect(projectNativeHintRefusal(valid, "invalid")).toBeNull();
});

it("HINT-GUARD a verified native refusal never becomes accepted capture XML", () => {
  const frame = refusedFrame("ROOT_OWNERSHIP");
  expect(projectNativeHintRefusal(frame, nonce)).toBe("ROOT_OWNERSHIP");
  expect(() => parseHintBundle(frame, nonce)).toThrow(refusal);
});

it("HINT-GUARD distinguishes host frame metadata integrity and XML boundaries", () => {
  const frame = passFrame();
  const inputs = [
    [canary, "BUNDLE", "FINAL_FRAME"],
    [frame.replace(/nps_sha256=[a-f0-9]{64}/, "nps_sha256=invalid"), "BUNDLE", "PAYLOAD_METADATA"],
    [frame.replace(/nps_sha256=[a-f0-9]{64}/, `nps_sha256=${"0".repeat(64)}`), "BUNDLE", "PAYLOAD_INTEGRITY"],
    [passFrame(canary), "BUNDLE", "UTF8_XML_FRAME"],
  ];
  for (const [input, stage, guard] of inputs) expect(traceFailure(input)).toEqual({ stage, guard });
});

it("HINT-GUARD retains canonical ownership and password-redaction guard failures", () => {
  expect(traceFailure(passFrame(xml.replace("com.nalandaps.erp", canary)))).toEqual({ stage: "CANONICAL_TREE", guard: "TREE_METADATA" });
  expect(traceFailure(passFrame(xml.replace('password="false"', 'password="true"')))).toEqual({ stage: "CANONICAL_TREE", guard: "TREE_SECRET_REDACTION" });
});

it("HINT-GUARD records admission refusal without issuing an instrumentation request", async () => {
  const s = fixture(); s.reader.state.hashVerified = false;
  await expect(s.reader.capture()).rejects.toMatchObject({ code: "ERR_ASSERTION", message: refusal });
  expect(s.reader.state.captureFailure).toEqual({ stage: "ADMISSION", guard: "ADMISSION" });
  expect(s.run).not.toHaveBeenCalled(); privateFree(s);
}, 5000);

it("HINT-GUARD preserves the original process-error object and fixed instrumentation category", async () => {
  const original = Error("QA_PROCESS_UNAVAILABLE");
  const s = fixture({ instrument: () => { throw original; } });
  await expect(s.reader.capture()).rejects.toBe(original);
  expect(s.reader.state.captureFailure).toEqual({ stage: "INSTRUMENTATION", guard: "INSTRUMENTATION_OPERATION" });
  expect(s.run).toHaveBeenCalledTimes(1); privateFree(s);
}, 5000);

it("HINT-GUARD publishes a verified native tag while preserving fatal refusal and zero captures", async () => {
  const s = fixture({ instrument: request => refusedFrame("IDLE_READINESS", request) });
  await expect(s.reader.capture()).rejects.toThrow(refusal);
  expect(s.reader.state.captureFailure).toEqual({ stage: "INSTRUMENTATION", guard: "NATIVE_REFUSAL", nativeGuard: "IDLE_READINESS" });
  expect(s.reader.state.remote).toBe("UNKNOWN"); expect(s.reader.state.captures).toBe(0);
  expect(s.run).toHaveBeenCalledTimes(1); privateFree(s);
}, 5000);

it("HINT-GUARD unknown native detail remains a host-frame refusal without value export", async () => {
  const s = fixture({ instrument: request => refusedFrame(canary, request) });
  await expect(s.reader.capture()).rejects.toThrow(refusal);
  expect(s.reader.state.captureFailure).toEqual({ stage: "BUNDLE", guard: "FINAL_FRAME" });
  expect(s.run).toHaveBeenCalledTimes(1); privateFree(s);
}, 5000);

it("HINT-GUARD distinguishes host settlement from installed-helper identity failure", async () => {
  const unsettled = fixture({ settled: false });
  await expect(unsettled.reader.capture()).rejects.toThrow(refusal);
  expect(unsettled.reader.state.captureFailure).toEqual({ stage: "RECONCILIATION", guard: "HOST_SETTLEMENT" });
  expect(unsettled.run).toHaveBeenCalledTimes(1); privateFree(unsettled);
  const identity = fixture({ badIdentity: true });
  await expect(identity.reader.capture()).rejects.toThrow(refusal);
  expect(identity.reader.state.captureFailure).toEqual({ stage: "RECONCILIATION", guard: "INSTALLED_IDENTITY" });
  expect(identity.run).toHaveBeenCalledTimes(2); privateFree(identity);
}, 5000);

it("HINT-GUARD retains the process-absence refusal without claiming settled capture", async () => {
  const s = fixture({ liveProcess: true });
  await expect(s.reader.capture()).rejects.toThrow(refusal);
  expect(s.reader.state.captureFailure).toEqual({ stage: "RECONCILIATION", guard: "PROCESS_ABSENCE" });
  expect(s.reader.state.remote).toBe("UNKNOWN"); expect(s.reader.state.captures).toBe(0);
  expect(s.run).toHaveBeenCalledTimes(5); privateFree(s);
}, 5000);

it("HINT-GUARD preserves the successful six-field protocol and one settled capture", async () => {
  expect(passFrame().split("\n").filter(line => line.startsWith("INSTRUMENTATION_RESULT:"))).toHaveLength(6);
  expect(parseHintBundle(passFrame(), nonce)).toBe(xml);
  const s = fixture(); await expect(s.reader.capture()).resolves.toBe(xml);
  expect(s.reader.state.captureFailure).toBeUndefined(); expect(s.reader.state.captures).toBe(1); expect(s.reader.state.remote).toBe("SETTLED");
  expect(s.run).toHaveBeenCalledTimes(5); privateFree(s);
}, 5000);
