// UNIT_OR_CONTRACT: pure protocol/manifest parsing and mocked ADB ownership controls.
// Only owned temporary dummy bytes touch disk. No SDK, Java, Python, device, DB or child executes.
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { control, navigationSwipe, nodes } from "./android";
import { processRecorder } from "./execute";
import { androidInputFields } from "./diagnostics";
import type { ProducerProcessObservation, ProducerProcessObserver } from "../../../../scripts/portable/producer-process";
import { AndroidHintReader, helperInputBinding, verifyOwnedHelperApk, hintReaderComponent, hintReaderPackage, ownedHelperCertificate, parseHintBundle, validateHelperManifest, type HelperStage } from "./android-hint-reader";

const NONCE = "a1".repeat(16);
const CAPTURE_REFUSED = "ANDROID_NATIVE_HINT_CAPTURE_REFUSED";
const MANIFEST_REFUSED = "ANDROID_HINT_READER_MANIFEST_REFUSED";
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const baseAttributes: Record<string, string> = {
  package: "com.nalandaps.erp", class: "android.view.View", password: "false",
  focused: "false", clickable: "false", enabled: "true", bounds: "[0,0][100,100]",
  text: "", "content-desc": "", "resource-id": "", hint: "",
};
// Attribute values are raw escaped XML fixtures, independent of the parser's encoder.
function node(overrides: Record<string, string | undefined> = {}, children?: string) {
  const attributes = Object.entries({ ...baseAttributes, ...overrides })
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}='${value}'`).join(" ");
  return children === undefined ? `<node ${attributes}/>` : `<node ${attributes}>${children}</node>`;
}
const tree = (body = node()) => `<hierarchy>${body}</hierarchy>`;
const secretNode = (children?: string) => node({ password: "true", class: "android.widget.EditText", text: undefined, "content-desc": undefined, "resource-id": undefined, hint: undefined }, children);
function bundle(raw: string | Buffer, nonce = NONCE) {
  const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  return [
    "INSTRUMENTATION_RESULT: nps_protocol=NPS_NATIVE_HINT_TREE_V1",
    `INSTRUMENTATION_RESULT: nps_nonce=${nonce}`,
    "INSTRUMENTATION_RESULT: nps_status=PASS",
    `INSTRUMENTATION_RESULT: nps_payload=${bytes.toString("base64")}`,
    `INSTRUMENTATION_RESULT: nps_bytes=${bytes.length}`,
    `INSTRUMENTATION_RESULT: nps_sha256=${digest(bytes)}`,
    "INSTRUMENTATION_CODE: -1", "",
  ].join("\n");
}
function field(output: string, key: string, value: string) {
  return output.split("\n").map(line => line.startsWith(`INSTRUMENTATION_RESULT: ${key}=`) ? `INSTRUMENTATION_RESULT: ${key}=${value}` : line).join("\n");
}
function parseFailure(xml: string | Buffer) {
  expect(() => parseHintBundle(bundle(xml), NONCE)).toThrow(CAPTURE_REFUSED);
}

describe("request-bound helper bundle and actual node/field consumers", () => {
  it("roundtrips Unicode, numeric entities and single quotes through nodes and hint-only selection", () => {
    const xml = tree(node({}, node({ class: "android.widget.EditText", text: "नमस्ते &amp; &#128640; &apos;quoted&apos;", hint: "Amount (&#x20B9;)" })));
    const canonical = parseHintBundle(bundle(xml), NONCE);
    const parsed = nodes(canonical);
    expect(parsed).toHaveLength(2);
    const selected = androidInputFields(parsed, "DRAFT_AMOUNT");
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ text: "नमस्ते & 🚀 'quoted'", hint: "Amount (₹)", "resource-id": "" });
    expect(canonical).toContain('hint="Amount (₹)"');
    expect(canonical).not.toContain("&#");
  });
  it("keeps typed text ineligible for field identity after the real roundtrip", () => {
    const parsed = nodes(parseHintBundle(bundle(tree(node({ class: "android.widget.EditText", text: "Amount (&#x20b9;)" }))), NONCE));
    expect(parsed[0].text).toBe("Amount (₹)");
    expect(androidInputFields(parsed, "DRAFT_AMOUNT")).toEqual([]);
  });
  it("accepts reordered complete fields and CRLF without relaxing final framing", () => {
    const lines = bundle(tree()).trimEnd().split("\n");
    const output = [...lines.slice(0, 6).reverse(), lines[6], ""].join("\r\n");
    expect(nodes(parseHintBundle(output, NONCE))).toHaveLength(1);
  });
  it("preserves password ancestry while exposing no value attributes", () => {
    const parsed = nodes(parseHintBundle(bundle(tree(secretNode(secretNode()))), NONCE));
    expect(parsed).toHaveLength(2);
    for (const row of parsed) {
      expect(row.password).toBe("true");
      for (const name of ["text", "content-desc", "resource-id", "hint"]) expect(Object.hasOwn(row, name)).toBe(false);
    }
    expect(androidInputFields(parsed, "DRAFT_PURPOSE")).toEqual([]);
  });

  const malformedXml: [string, () => string][] = [
    ["missing node close", () => tree(node({}, "")).replace("</node>", "")],
    ["stray node close", () => tree(node() + "</node>")],
    ["wrong closing element", () => tree(node({}, "")).replace("</node>", "</view>")],
    ["closing attributes", () => tree(node({}, "")).replace("</node>", "</node password='false'>")],
    ["noncanonical closing tag", () => tree(node({}, "")).replace("</node>", "</node >")],
    ["unclosed hierarchy", () => tree().replace("</hierarchy>", "")],
    ["extra hierarchy close", () => tree() + "</hierarchy>"],
    ["multiple roots", () => tree(node() + node())],
    ["nested hierarchy", () => tree(node({}, tree()))],
    ["unknown element", () => tree(node().replace("<node ", "<view "))],
    ["text between nodes", () => tree(node({}, "HARNESS_ONLY_RAW_TEXT"))],
    ["comment", () => tree(node({}, "<!--fixture-->"))],
    ["DTD", () => "<!DOCTYPE hierarchy>" + tree()],
    ["processing instruction", () => "<?fixture?>" + tree()],
    ["unknown attribute", () => tree(node({ "unknown-metadata": "fixture" }))],
    ["duplicate attribute", () => tree(node().replace("hint=''", "hint='' hint='again'"))],
    ["mixed-quote duplicate", () => tree(node().replace("hint=''", "hint='' hint=\"again\""))],
    ["missing metadata", () => tree(node({ enabled: undefined }))],
    ["missing nonpassword value", () => tree(node({ hint: undefined }))],
    ["foreign package", () => tree(node({ package: "fixture.foreign.app" }))],
    ["nonboolean metadata", () => tree(node({ focused: "yes" }))],
    ["negative bounds", () => tree(node({ bounds: "[-1,0][1,1]" }))],
    ["malformed bounds", () => tree(node({ bounds: "[0,0] [1,1]" }))],
    ["unquoted attribute", () => tree(node().replace("enabled='true'", "enabled=true"))],
    ["unclosed attribute", () => tree(node().replace("hint=''", "hint='"))],
    ["bare ampersand", () => tree(node({ text: "fixture & private" }))],
    ["unknown entity", () => tree(node({ text: "&fixture;" }))],
    ["zero entity", () => tree(node({ text: "&#0;" }))],
    ["surrogate entity", () => tree(node({ text: "&#xD800;" }))],
    ["above Unicode range", () => tree(node({ text: "&#1114112;" }))],
    ["noncharacter entity", () => tree(node({ text: "&#xFFFE;" }))],
    ["control character", () => tree(node({ text: String.fromCharCode(1) }))],
    ["nonsecret child of password", () => tree(secretNode(node({ text: "HARNESS_ONLY_PRIVATE_VALUE" })))],
  ];
  it.each(malformedXml)("rejects a correctly hashed malformed XML bundle: %s", (_name, make) => parseFailure(make()));
  it.each(["text", "content-desc", "resource-id", "hint"])("rejects a password node carrying %s", key => {
    const xml = tree(secretNode().replace("/>", ` ${key}='HARNESS_ONLY_PRIVATE_VALUE'/>`));
    parseFailure(xml);
  });
  it("rejects correctly hashed invalid UTF-8 instead of accepting replacement characters", () => {
    const [before, after] = tree(node({ text: "INVALID_UTF8_HERE" })).split("INVALID_UTF8_HERE");
    parseFailure(Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]));
  });
  it("accepts the exact payload limit and rejects the next byte with its genuine digest", () => {
    const empty = tree(node());
    const make = (bytes: number) => tree(node({ text: "x".repeat(bytes - Buffer.byteLength(empty)) }));
    const exact = make(65536);
    expect(Buffer.byteLength(exact)).toBe(65536);
    expect(Buffer.byteLength(parseHintBundle(bundle(exact), NONCE))).toBe(65536);
    parseFailure(make(65537));
  });
  it("bounds nested ancestry without accepting an unbalanced tree", () => {
    const open = node().slice(0, -2) + ">";
    const nested = (depth: number) => tree(open.repeat(depth) + "</node>".repeat(depth));
    expect(nodes(parseHintBundle(bundle(nested(129)), NONCE))).toHaveLength(129);
    parseFailure(nested(130));
  });
  it("rejects an excessive complete tree even when all bundle hashes and lengths are correct", () => {
    parseFailure(tree(node({}, node().repeat(1001))));
  });
  it.each([
    ["protocol", "nps_protocol", "OTHER_PROTOCOL"], ["nonce", "nps_nonce", "b2".repeat(16)],
    ["failed status", "nps_status", "FAIL"], ["zero size", "nps_bytes", "0"],
    ["leading zero size", "nps_bytes", "01"], ["mismatched size", "nps_bytes", "1"],
    ["bad digest", "nps_sha256", "0".repeat(64)], ["uppercase digest", "nps_sha256", "A".repeat(64)],
    ["non-base64", "nps_payload", "%%%"], ["empty payload", "nps_payload", ""],
  ])("rejects wrong bundle %s", (_name, key, value) => {
    expect(() => parseHintBundle(field(bundle(tree()), key, value), NONCE)).toThrow(CAPTURE_REFUSED);
  });
  it("requires canonical base64 padding for bytes with an otherwise matching digest", () => {
    const xml = ["x", "xx", "xxx"].map(text => tree(node({ text }))).find(xml => Buffer.byteLength(xml) % 3 !== 0)!;
    const encoded = Buffer.from(xml).toString("base64");
    expect(encoded.endsWith("=")).toBe(true);
    expect(() => parseHintBundle(field(bundle(xml), "nps_payload", encoded.replace(/=+$/, "")), NONCE)).toThrow(CAPTURE_REFUSED);
  });
  it.each(["A1".repeat(16), "a1", "g1".repeat(16)])("refuses malformed request nonce %s", nonce => {
    expect(() => parseHintBundle(bundle(tree(), nonce), nonce)).toThrow(CAPTURE_REFUSED);
  });
  it.each([
    ["missing field", (s: string) => s.split("\n").filter(line => !line.startsWith("INSTRUMENTATION_RESULT: nps_bytes=")).join("\n")],
    ["duplicate field", (s: string) => s.replace("INSTRUMENTATION_CODE: -1", `INSTRUMENTATION_RESULT: nps_nonce=${NONCE}\nINSTRUMENTATION_CODE: -1`)],
    ["unknown field", (s: string) => s.replace("INSTRUMENTATION_CODE: -1", "INSTRUMENTATION_RESULT: nps_other=fixture\nINSTRUMENTATION_CODE: -1")],
    ["missing finish", (s: string) => s.replace("INSTRUMENTATION_CODE: -1\n", "")],
    ["wrong finish", (s: string) => s.replace("INSTRUMENTATION_CODE: -1", "INSTRUMENTATION_CODE: 0")],
    ["duplicate finish", (s: string) => s + "INSTRUMENTATION_CODE: -1\n"],
    ["field after finish", (s: string) => s + `INSTRUMENTATION_RESULT: nps_nonce=${NONCE}\n`],
    ["status chatter", (s: string) => "INSTRUMENTATION_STATUS_CODE: 0\n" + s],
    ["output bound", (s: string) => s + "x".repeat(100001)],
  ] as const)("refuses incomplete or ambiguous instrumentation framing: %s", (_name, mutate) => {
    expect(() => parseHintBundle(mutate(bundle(tree())), NONCE)).toThrow(CAPTURE_REFUSED);
  });
});

const literal = (value: string) => `"${value}" (Raw: "${value}")`;
const goodManifest = [
  "N: android=http://schemas.android.com/apk/res/android", "E: manifest (line=1)",
  `  A: package=${literal(hintReaderPackage)}`,
  "  E: uses-sdk (line=2)", "    A: android:minSdkVersion=(type 0x10)0x1c", "    A: android:targetSdkVersion=(type 0x10)0x23",
  "  E: instrumentation (line=3)", `    A: android:name=${literal(hintReaderPackage + ".SnapshotInstrumentation")}`,
  `    A: android:targetPackage=${literal(hintReaderPackage)}`,
  "  E: application (line=4)", "    A: android:debuggable=(type 0x12)0xffffffff", "    A: android:testOnly=(type 0x12)0xffffffff", "    A: android:allowBackup=(type 0x12)0x0", "",
].join("\n");
describe("self-targeted permission-free binary manifest contract", () => {
  it("accepts the exact helper manifest and CRLF dump", () => {
    expect(() => validateHelperManifest(goodManifest)).not.toThrow();
    expect(() => validateHelperManifest(goodManifest.replaceAll("\n", "\r\n"))).not.toThrow();
  });
  it.each([
    ["foreign package", (s: string) => s.replace(`A: package=${literal(hintReaderPackage)}`, `A: package=${literal("fixture.foreign")}`)],
    ["product instrumentation target", (s: string) => s.replace(`android:targetPackage=${literal(hintReaderPackage)}`, `android:targetPackage=${literal("com.nalandaps.erp")}`)],
    ["foreign instrumentation", (s: string) => s.replace(literal(hintReaderPackage + ".SnapshotInstrumentation"), literal("fixture.OtherInstrumentation"))],
    ["permissions", (s: string) => s + "  E: uses-permission (line=5)\n    A: android:name=\"android.permission.INTERNET\" (Raw: \"android.permission.INTERNET\")\n"],
    ["extra activity", (s: string) => s + "  E: activity (line=5)\n"],
    ["extra service", (s: string) => s + "  E: service (line=5)\n"],
    ["extra receiver", (s: string) => s + "  E: receiver (line=5)\n"],
    ["extra provider", (s: string) => s + "  E: provider (line=5)\n"],
    ["nested instrumentation", (s: string) => s.replace("  E: instrumentation", "    E: instrumentation")],
    ["missing application", (s: string) => s.slice(0, s.indexOf("  E: application"))],
    ["duplicate element", (s: string) => s.replace("  E: uses-sdk", "  E: application")],
    ["duplicate package", (s: string) => s.replace("  E: uses-sdk", `  A: package=${literal(hintReaderPackage)}\n  E: uses-sdk`)],
    ["unknown attribute", (s: string) => s + "    A: android:permission=\"fixture\" (Raw: \"fixture\")\n"],
    ["backup enabled", (s: string) => s.replace("android:allowBackup=(type 0x12)0x0", "android:allowBackup=(type 0x12)0xffffffff")],
    ["not test-only", (s: string) => s.replace("android:testOnly=(type 0x12)0xffffffff", "android:testOnly=(type 0x12)0x0")],
    ["not debuggable", (s: string) => s.replace("android:debuggable=(type 0x12)0xffffffff", "android:debuggable=(type 0x12)0x0")],
    ["minimum SDK", (s: string) => s.replace("android:minSdkVersion=(type 0x10)0x1c", "android:minSdkVersion=(type 0x10)0x1b")],
    ["target SDK", (s: string) => s.replace("android:targetSdkVersion=(type 0x10)0x23", "android:targetSdkVersion=(type 0x10)0x22")],
    ["missing target", (s: string) => s.split("\n").filter(line => !line.includes("android:targetPackage")).join("\n")],
    ["unknown dump row", (s: string) => s + "fixture unexpected output\n"],
    ["dump size bound", (s: string) => s + "\n".repeat(32769)],
  ] as const)("refuses manifest %s", (_name, mutate) => {
    expect(() => validateHelperManifest(mutate(goodManifest))).toThrow(MANIFEST_REFUSED);
  });
});

type MockCall = { args: string[]; stage?: HelperStage; rejectStderr?: boolean };
type Intercept = (call: MockCall) => string | undefined | Promise<string | undefined>;
const ownedRoots = new Set<string>();
const tempBase = realpathSync.native(tmpdir());
afterEach(() => {
  for (const root of ownedRoots) {
    const resolved = realpathSync.native(root);
    expect(path.dirname(resolved)).toBe(tempBase);
    expect(path.basename(resolved).startsWith("nps-hint-reader-unit-")).toBe(true);
    expect(lstatSync(resolved).isSymbolicLink()).toBe(false);
    rmSync(resolved, { recursive: true, force: true });
    ownedRoots.delete(root);
  }
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function mockedReader() {
  const root = realpathSync.native(mkdtempSync(path.join(tempBase, "nps-hint-reader-unit-")));
  ownedRoots.add(root);
  const apk = path.join(root, "dummy-test-only.apk");
  const bytes = Buffer.from("HARNESS_ONLY_DUMMY_BYTES_NOT_AN_APK");
  writeFileSync(apk, bytes, { flag: "wx", mode: 0o600 });
  const artifact = { apk, sha256: digest(bytes) };
  const installedPath = "/data/app/fixture-owned/base.apk";
  const calls: MockCall[] = [];
  const control: {
    present: boolean; remoteSha: string; hostSettled: boolean; ps: string;
    pathOutput?: string; captureError?: Error; captureOutput?: (nonce: string) => string;
    intercept?: Intercept;
  } = { present: false, remoteSha: artifact.sha256, hostSettled: true, ps: "NAME\ninit\ncom.nalandaps.erp\n" };
  const run = vi.fn(async (args: string[], stage?: HelperStage, rejectStderr?: boolean): Promise<string> => {
    const call = { args: [...args], stage, rejectStderr }; calls.push(call);
    const override = await control.intercept?.(call);
    if (override !== undefined) return override;
    if (args.join("|") === ["shell", "pm", "list", "packages", hintReaderPackage].join("|")) return control.present ? `package:${hintReaderPackage}\n` : "";
    if (args[0] === "install") { control.present = true; return "Success\n"; }
    if (args.join("|") === ["shell", "pm", "path", hintReaderPackage].join("|")) return control.pathOutput ?? `package:${installedPath}\n`;
    if (args[0] === "shell" && args[1] === "sha256sum") return `${control.remoteSha}  ${args[2]}\n`;
    if (args.slice(0, 3).join("|") === "shell|am|instrument") {
      if (control.captureError) throw control.captureError;
      const nonce = args[args.indexOf("nonce") + 1];
      return control.captureOutput?.(nonce) ?? bundle(tree(), nonce);
    }
    if (args.join("|") === ["shell", "am", "force-stop", hintReaderPackage].join("|")) return "";
    if (args.join("|") === ["shell", "ps", "-A", "-o", "NAME"].join("|")) return control.ps;
    if (args[0] === "uninstall" && args[1] === hintReaderPackage) { control.present = false; return "Success\n"; }
    throw Error("HARNESS_UNEXPECTED_ADB_COMMAND");
  });
  const reader = new AndroidHintReader(run, () => control.hostSettled, artifact);
  const stops = () => calls.filter(call => call.args.slice(0, 3).join("|") === "shell|am|force-stop");
  const uninstalls = () => calls.filter(call => call.args[0] === "uninstall");
  const mutations = () => calls.filter(call => call.args[0] === "install" || call.args[0] === "uninstall" || call.args.slice(0, 3).join("|") === "shell|am|force-stop");
  return { reader, run, calls, control, artifact, apk, stops, uninstalls, mutations };
}

describe("mocked ADB helper ownership and settlement", () => {
  it("performs one owned install/capture/cleanup with exact helper scope", async () => {
    const f = mockedReader();
    await f.reader.install();
    expect(f.reader.state.hashVerified).toBe(true);
    expect(nodes(await f.reader.capture())).toHaveLength(1);
    expect(f.reader.state).toMatchObject({ captures: 1, remote: "SETTLED" });
    await f.reader.cleanup();
    expect(f.reader.state.cleanup).toBe("VERIFIED");
    expect(f.control.present).toBe(false);
    expect(f.calls.filter(call => call.args[0] === "install")).toEqual([expect.objectContaining({ args: ["install", "-t", f.apk], stage: "android-helper-install" })]);
    expect(f.uninstalls()).toEqual([expect.objectContaining({ args: ["uninstall", hintReaderPackage], stage: "android-helper-uninstall" })]);
    expect(f.calls.find(call => call.args.slice(0, 3).join("|") === "shell|am|instrument")?.args.at(-1)).toBe(hintReaderComponent);
    expect(f.calls.find(call => call.args.slice(0, 2).join("|") === "shell|ps")?.rejectStderr).toBe(true);
    for (const call of f.stops()) expect(call.args).toEqual(["shell", "am", "force-stop", hintReaderPackage]);
  });
  it.each([`package:${hintReaderPackage}\n`, "package:fixture.foreign\n", "unrecognized package-manager output"])("refuses a nonempty initial package readback without destructive calls: %s", async initial => {
    const f = mockedReader();
    f.control.intercept = call => call.args.slice(0, 4).join("|") === "shell|pm|list|packages" ? initial : undefined;
    await expect(f.reader.install()).rejects.toThrow("ANDROID_HINT_READER_PREEXISTING_PACKAGE_REFUSED");
    await f.reader.cleanup();
    expect(f.mutations()).toEqual([]);
    expect(f.reader.state).toMatchObject({ absent: false, installAttempts: 0, installed: false, cleanup: "NOT_EXECUTED" });
  });
  it("claims one-use installation synchronously before the first await", async () => {
    const f = mockedReader(); const gate = deferred<string>();
    f.control.intercept = call => call.args.slice(0, 4).join("|") === "shell|pm|list|packages" && !f.control.present ? gate.promise : undefined;
    const first = f.reader.install();
    const second = f.reader.install();
    await expect(second).rejects.toThrow("ANDROID_HINT_READER_INSTALL_ONCE_REFUSED");
    expect(f.calls).toHaveLength(1);
    gate.resolve(""); await first;
    expect(f.reader.state).toMatchObject({ installAttempts: 1, installed: true, hashVerified: true });
    expect(f.calls.filter(call => call.args[0] === "install")).toHaveLength(1);
  });
  it("never retries installation after a failed artifact admission", async () => {
    const f = mockedReader(); writeFileSync(f.apk, "SUBSTITUTED_DUMMY_BYTES");
    await expect(f.reader.install()).rejects.toThrow("ANDROID_HINT_READER_ARTIFACT_CHANGED");
    const count = f.calls.length;
    await expect(f.reader.install()).rejects.toThrow("ANDROID_HINT_READER_INSTALL_ONCE_REFUSED");
    await f.reader.cleanup();
    expect(f.calls).toHaveLength(count);
    expect(f.mutations()).toEqual([]);
  });
  it("binds an immutable copy of the admitted artifact descriptor", async () => {
    const f = mockedReader(); const original = { ...f.artifact };
    f.artifact.apk = path.join(path.dirname(f.apk), "never-created.apk"); f.artifact.sha256 = "0".repeat(64);
    await f.reader.install();
    expect(f.calls.find(call => call.args[0] === "install")?.args[2]).toBe(original.apk);
    expect(f.reader.state.hashVerified).toBe(true);
  });
  it.each(["package:/sdcard/foreign/base.apk\n", "package:/data/app/a/base.apk\npackage:/data/app/b/base.apk\n", "package:/data/app/a/not-base.apk\n"])("refuses an unbound installed path: %s", async output => {
    const f = mockedReader(); f.control.pathOutput = output;
    await expect(f.reader.install()).rejects.toThrow("ANDROID_HINT_READER_INSTALLED_PATH_REFUSED");
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");
    expect(f.stops()).toEqual([]); expect(f.uninstalls()).toEqual([]);
  });
  it("refuses a substituted installed hash before any force-stop or uninstall", async () => {
    const f = mockedReader(); await f.reader.install(); f.control.remoteSha = "0".repeat(64);
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");
    expect(f.stops()).toEqual([]); expect(f.uninstalls()).toEqual([]);
    expect(f.reader.state.cleanup).toBe("UNRECONCILED");
  });
  it("rechecks artifact identity between force-stop and uninstall", async () => {
    const f = mockedReader(); await f.reader.install();
    f.control.intercept = call => {
      if (call.args.slice(0, 3).join("|") === "shell|am|force-stop") f.control.remoteSha = "0".repeat(64);
      return undefined;
    };
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");
    expect(f.stops()).toHaveLength(1); expect(f.uninstalls()).toEqual([]);
    expect(f.reader.state.cleanup).toBe("UNRECONCILED");
  });
  it("does not force-stop after a hash mismatch during capture reconciliation", async () => {
    const f = mockedReader(); await f.reader.install(); f.control.remoteSha = "0".repeat(64);
    await expect(f.reader.capture()).rejects.toThrow(CAPTURE_REFUSED);
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");
    expect(f.stops()).toEqual([]); expect(f.uninstalls()).toEqual([]);
    expect(f.reader.state).toMatchObject({ captures: 0, remote: "UNKNOWN", cleanup: "UNRECONCILED" });
  });
  it("preserves a real transport failure through successful owned cleanup", async () => {
    const f = mockedReader(); await f.reader.install();
    const primary = Error("QA_PROCESS_TIMEOUT"); f.control.captureError = primary;
    const operation = (async () => { try { return await f.reader.capture(); } finally { await f.reader.cleanup(); } })();
    await expect(operation).rejects.toBe(primary);
    expect(f.reader.state).toMatchObject({ captures: 0, cleanup: "VERIFIED", remote: "SETTLED" });
    expect(f.uninstalls()).toHaveLength(1);
  });
  it("redacts unknown capture errors while retaining failure after cleanup", async () => {
    const f = mockedReader(); await f.reader.install();
    f.control.captureError = Error("HARNESS_ONLY_PRIVATE_CAPTURE_VALUE");
    const operation = (async () => { try { return await f.reader.capture(); } finally { await f.reader.cleanup(); } })();
    const failure = await operation.then(() => undefined, error => error as Error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toBe(CAPTURE_REFUSED);
    expect(String(failure)).not.toContain("HARNESS_ONLY_PRIVATE_CAPTURE_VALUE");
    expect(JSON.stringify(failure)).not.toContain("HARNESS_ONLY_PRIVATE_CAPTURE_VALUE");
    expect(f.reader.state.cleanup).toBe("VERIFIED");
  });
  it("refuses cleanup when the host process owner is unsettled", async () => {
    const f = mockedReader(); await f.reader.install(); f.control.hostSettled = false;
    const count = f.calls.length;
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");
    expect(f.calls).toHaveLength(count); expect(f.stops()).toEqual([]); expect(f.uninstalls()).toEqual([]);
    expect(f.reader.state.cleanup).toBe("UNRECONCILED");
  });
  it("refuses concurrent cleanup/capture without consuming later legitimate cleanup", async () => {
    const f = mockedReader(); await f.reader.install(); const gate = deferred<string>(); let nonce = "";
    f.control.intercept = call => {
      if (call.args.slice(0, 3).join("|") === "shell|am|instrument") { nonce = call.args[call.args.indexOf("nonce") + 1]; return gate.promise; }
      return undefined;
    };
    const capture = f.reader.capture();
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_CONCURRENCY_REFUSED");
    await expect(f.reader.capture()).rejects.toThrow(CAPTURE_REFUSED);
    gate.resolve(bundle(tree(), nonce)); await capture;
    await f.reader.cleanup(); expect(f.reader.state.cleanup).toBe("VERIFIED");
  });
  it.each([
    ["empty output", ""], ["wrong header", "USER PID NAME\ninit\n"], ["header only", "NAME\n"],
    ["helper present", `NAME\ninit\n${hintReaderPackage}\n`],
    ["helper subprocess", `NAME\ninit\n${hintReaderPackage}:worker\n`],
    ["truncated helper", `NAME\ninit\n${hintReaderPackage}+\n`],
    ["other truncated name", "NAME\ninit\nsystem_server+\n"],
    ["multiple columns", "NAME\ninit\nsystem server\n"],
    ["overlong name", `NAME\n${"x".repeat(257)}\n`],
    ["row bound", `NAME\n${Array.from({ length: 1000 }, (_, i) => "fixture" + i).join("\n")}\n`],
  ])("retains UNKNOWN settlement and refuses uninstall for ps %s", async (_name, output) => {
    const f = mockedReader(); await f.reader.install(); f.control.ps = output;
    await expect(f.reader.capture()).rejects.toThrow(CAPTURE_REFUSED);
    expect(f.reader.state).toMatchObject({ captures: 0, remote: "UNKNOWN" });
    await expect(f.reader.cleanup()).rejects.toThrow("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");
    expect(f.uninstalls()).toEqual([]);
    expect(f.reader.state.cleanup).toBe("UNRECONCILED");
  });
  it("accepts a complete NAME table at the bound without treating a prefix sibling as this helper", async () => {
    const f = mockedReader(); await f.reader.install();
    f.control.ps = ["NAME", hintReaderPackage + "x", ...Array.from({ length: 998 }, (_, i) => "fixture" + i)].join("\n");
    await f.reader.capture();
    expect(f.reader.state.remote).toBe("SETTLED");
    await f.reader.cleanup(); expect(f.reader.state.cleanup).toBe("VERIFIED");
  });
});


// Public synthetic Node.js v24.19.0 certificate-only test fixtures; no private keys.
// https://github.com/nodejs/node/tree/v24.19.0/test/fixtures/keys (Node.js MIT license).
const ownedCertFixture="-----BEGIN CERTIFICATE-----\nMIID6DCCAtCgAwIBAgIUFH02wcL3Qgben6tfIibXitsApCYwDQYJKoZIhvcNAQEL\nBQAwejELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYDVQQHDAJTRjEPMA0G\nA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQwwCgYDVQQDDANjYTExIDAe\nBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMCAXDTIyMDkwMzIxNDAzN1oY\nDzIyOTYwNjE3MjE0MDM3WjB9MQswCQYDVQQGEwJVUzELMAkGA1UECAwCQ0ExCzAJ\nBgNVBAcMAlNGMQ8wDQYDVQQKDAZKb3llbnQxEDAOBgNVBAsMB05vZGUuanMxDzAN\nBgNVBAMMBmFnZW50MTEgMB4GCSqGSIb3DQEJARYRcnlAdGlueWNsb3Vkcy5vcmcw\nggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDUVjIK+yDTgnCT3CxChO0E\n37q9VuHdrlKeKLeQzUJW2yczSfNzX/0zfHpjY+zKWie39z3HCJqWxtiG2wxiOI8c\n3WqWOvzVmdWADlh6EfkIlg+E7VC6JaKDA+zabmhPvnuu3JzogBMnsWl68lCXzuPx\ndeQAmEwNtqjrh74DtM+Ud0ulb//Ixjxo1q3rYKu+aaexSramuee6qJta2rjrB4l8\nB/bU+j1mDf9XQQfSjo9jRnp4hiTFdBl2k+lZzqE2L/rhu6EMjA2IhAq/7xA2MbLo\n9cObVUin6lfoo5+JKRgT9Fp2xEgDOit+2EA/S6oUfPNeLSVUqmXOSWlXlwlb9Nxr\nAgMBAAGjYTBfMF0GCCsGAQUFBwEBBFEwTzAjBggrBgEFBQcwAYYXaHR0cDovL29j\nc3Aubm9kZWpzLm9yZy8wKAYIKwYBBQUHMAKGHGh0dHA6Ly9jYS5ub2RlanMub3Jn\nL2NhLmNlcnQwDQYJKoZIhvcNAQELBQADggEBAMM0mBBjLMt9pYXePtUeNO0VTw9y\nFWCM8nAcAO2kRNwkJwcsispNpkcsHZ5o8Xf5mpCotdvziEWG1hyxwU6nAWyNOLcN\nG0a0KUfbMO3B6ZYe1GwPDjXaQnv75SkAdxgX5zOzca3xnhITcjUUGjQ0fbDfwFV5\nix8mnzvfXjDONdEznVa7PFcN6QliFUMwR/h8pCRHtE5+a10OSPeJSrGG+FtrGnRW\nG1IJUv6oiGF/MvWCr84REVgc1j78xomGANJIu2hN7bnD1nEMON6em8IfnDOUtynV\n9wfWTqiQYD5Zifj6WcGa0aAHMuetyFG4lIfMAHmd3gaKpks7j9l26LwRPvI=\n-----END CERTIFICATE-----\n";
const foreignCertFixture="-----BEGIN CERTIFICATE-----\nMIIDgzCCAmsCFF3cqhUsBYLNh3bCVatENxZcoY7rMA0GCSqGSIb3DQEBCwUAMH0x\nCzAJBgNVBAYTAlVTMQswCQYDVQQIDAJDQTELMAkGA1UEBwwCU0YxDzANBgNVBAoM\nBkpveWVudDEQMA4GA1UECwwHTm9kZS5qczEPMA0GA1UEAwwGYWdlbnQyMSAwHgYJ\nKoZIhvcNAQkBFhFyeUB0aW55Y2xvdWRzLm9yZzAgFw0yMjA5MDMxNDQ2NTFaGA8y\nMjk2MDYxNzE0NDY1MVowfTELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYD\nVQQHDAJTRjEPMA0GA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQ8wDQYD\nVQQDDAZhZ2VudDIxIDAeBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMIIB\nIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvqt/4KDehQLLDH+I2KXOxg4G\nWfNBISWmKlExPBfz9i1LY/rwoRwryv3Lpr40M05Dx+Rt4LMC+If7NGvrV8hdNSOz\njW7P7R6upVdNXpeZDmHvhq+G/xv+x/Hdv3+Sdm/JC8TD2HRYcHSSWsirRbfA9eJe\nL0ADh1mJGNpWS+9FNXtbR3LRWsRwNjP1Lb39tXIsfHiWrJ/F6yAhWOU+ZZvvjazp\nbZX7Kes0lxVtyWCzLFpnzYa/gajGLdGJwTrfKXsSz2wk6szKlbO0mzX0aHviPRPT\nftUVs91qORJ8tkAU4u78bpV0eCM8tVJh/N/oSm7ysLUjxhJrfNxHmmkGyaRL/QID\nAQABMA0GCSqGSIb3DQEBCwUAA4IBAQA+94z0pI0JEU1dX4bHGkhP6hwmv5tu7KlA\nR0hK33pF+boiagbySHrXW/y119VLp+o1FjuOlS4ETgAjcIjN2dDmJc0JEj6jnXyc\n4IYhRMDg4INAnmXX9bdCmpYuvhw/73cuxkdkMxH8p4O7v5HSqfpwjTEX8tWtpeMI\nIZ4+H/ddOKyvF3SO8lfrYJ7TXyypWfxzEiBuJnhZgpMG7zpZMGIzTkcN9VFTCv8d\nDCW0Lr2Ix/GY7nf/R9zDFnEZTW6IIkRp9UsUdOrgqgfSxp/C48foFv7gqMO/9PD8\nE8uE8986AFd5cK67imYPspHXv5UycySifwsSixi0hI9lDZqUIoWH\n-----END CERTIFICATE-----\n";

describe("fresh helper owned certificate identity", () => {
  const der=(pem:string)=>Buffer.from(pem.replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s/g,""),"base64");
  const owned=der(ownedCertFixture),foreign=der(foreignCertFixture);
  const pem=(bytes:Buffer)=>"-----BEGIN CERTIFICATE-----\n"+bytes.toString("base64").match(/.{1,64}/g)!.join("\n")+"\n-----END CERTIFICATE-----";
  const group=(prefix="Signer #1",bytes=owned)=>[
    prefix+" certificate DN: fixture-private-value",
    prefix+" certificate SHA-256 digest: ignored-informational-value",
    prefix+" certificate SHA-1 digest: ignored-informational-value",
    prefix+" certificate MD5 digest: ignored-informational-value",pem(bytes),
  ].join("\n");
  const range=(min:number,max:number)=>`Signer (minSdkVersion=${min}, maxSdkVersion=${max})`;
  const ordinary=group(),ranged=group(range(28,32))+"\n"+group(range(33,2147483647));
  it.each([ordinary,ordinary+"\n",ordinary.replaceAll("\n","\r\n"),ordinary.replaceAll("SHA-256 digest","different human metadata label")])("binds ordinary PEM DER instead of human fingerprint values", output => {
    expect(ownedHelperCertificate(output,owned)).toMatchObject({printedCertificates:1,scope:"FRESH_ONE_ALIAS_NONROTATION_HELPER"});
  });
  it("checks every distinct ranged group against the same owned identity", () => {
    const one=ownedHelperCertificate(ordinary,owned),two=ownedHelperCertificate(ranged,owned);
    expect(two).toEqual({...one,printedCertificates:2});
  });
  it("supports the documented development-range header without trusting a different cert", () => {
    expect(ownedHelperCertificate(group("Signer (minSdkVersion=33 (dev release=true), maxSdkVersion=2147483647)"),owned).printedCertificates).toBe(1);
  });
  it("bounds and checks eight distinct same-owned ranges", () => {
    expect(ownedHelperCertificate(Array.from({length:8},(_,i)=>group(range(i,i))).join("\n"),owned).printedCertificates).toBe(8);
  });
  it.each([
    ["missing groups",""],
    ["unframed PEM",pem(owned)],
    ["foreign certificate",group("Signer #1",foreign)],
    ["foreign second range",group(range(28,32))+"\n"+group(range(33,2147483647),foreign)],
    ["extra ordinary signer",ordinary+"\n"+group("Signer #2")],
    ["duplicate ordinary signer",ordinary+"\n"+ordinary],
    ["duplicate range",group(range(28,32))+"\n"+group(range(28,32))],
    ["mixed ordinary and ranges",ordinary+"\n"+group(range(33,2147483647))],
    ["source stamp",group("Source Stamp Signer")],
    ["unknown header",group("Signer fixture-unknown")],
    ["orphan marker in DN",ordinary.replace("fixture-private-value","-----BEGIN CERTIFICATE-----")],
    ["missing PEM",ordinary.slice(0,ordinary.indexOf("-----BEGIN"))],
    ["unfinished trailing certificate",ordinary+"\n"+group(range(28,32)).split("-----BEGIN")[0]],
    ["interrupted metadata",ordinary.replace("-----BEGIN CERTIFICATE-----",group(range(28,32)).split("-----BEGIN")[0]+"-----BEGIN CERTIFICATE-----")],
    ["missing metadata",ordinary.replace("Signer #1 certificate MD5 digest: ignored-informational-value\n","")],
    ["nested PEM",ordinary.replace("-----END CERTIFICATE-----","-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----")],
    ["missing end",ordinary.replace("-----END CERTIFICATE-----","")],
    ["extra end",ordinary+"\n-----END CERTIFICATE-----"],
    ["unknown PEM type",ordinary.replaceAll("CERTIFICATE","PUBLIC KEY")],
    ["private PEM type",ordinary.replaceAll("CERTIFICATE","PRIVATE KEY")],
    ["bad base64",ordinary.replace("-----BEGIN CERTIFICATE-----\n","-----BEGIN CERTIFICATE-----\n!\n")],
    ["DER trailing bytes",group("Signer #1",Buffer.concat([owned,Buffer.from([0])]))],
    ["multiple DER certificates",group("Signer #1",Buffer.concat([owned,owned]))],
    ["orphan metadata",ordinary+"\nfixture-private-path fixture-private-environment"],
    ["bare CR",ordinary.replace("\n","\r")],
    ["control character",ordinary+"\u0000"],
    ["too much output",ordinary+"x".repeat(65536)],
    ["too many ranges",Array.from({length:9},(_,i)=>group(range(i,i))).join("\n")],
    ["invalid range bounds",group(range(2147483647,2147483648))],
    ["reversed range",group(range(33,28))],
  ])("refuses %s without emitting verifier data", (_name,output) => {
    try {ownedHelperCertificate(output,owned);throw Error("FIXTURE_EXPECTED_REFUSAL");}
    catch(error) {
      expect(error).toBeInstanceOf(Error);const message=(error as Error).message;
      expect(message).toMatch(/^ANDROID_HINT_READER_CERTIFICATE_(?:EXPECTED_DER|STREAM|GROUP|PEM|IDENTITY)_REFUSED$/);
      for(const value of ["fixture-private-value","fixture-private-path","fixture-private-environment",owned.toString("base64"),foreign.toString("base64")])expect(message).not.toContain(value);
    }
  });
  it.each([Buffer.alloc(0),Buffer.alloc(16385),Buffer.from("fixture-private-value"),Buffer.concat([owned,Buffer.from([0])]),foreign])("requires complete expected owned DER", expected => {
    expect(()=>ownedHelperCertificate(ordinary,expected)).toThrow(/^ANDROID_HINT_READER_CERTIFICATE_(?:EXPECTED_DER|IDENTITY)_REFUSED$/);
  });
});


it.each(["android-helper-export-cert","android-helper-verify","android-helper-api-javac","android-helper-api-verify"])("omits %s raw streams independently of repository visibility", stage => {
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),"helper-certificate-recorder-")));
  try {
    const recorder=processRecorder(root);
    recorder.observe({stage,stdout:Buffer.from("fixture-private-certificate-value"),stderr:Buffer.from("fixture-private-path fixture-private-environment"),exit:0,signal:null,timedOut:false,cancelled:false,startupFailed:false,outputLimit:false,terminationFailed:false,closed:true,durationMs:1});
    expect(readdirSync(root)).toEqual(["process-1.json"]);
    const metadata=JSON.parse(readFileSync(path.join(root,"process-1.json"),"utf8"));
    expect(metadata).toMatchObject({stage,exit:0,rawRetention:"OMITTED_UI_BOUNDARY",closed:true});
    expect(recorder.failure()).toBeNull();expect(recorder.retained(stage)).toBe(true);
    for(const value of ["fixture-private-certificate-value","fixture-private-path","fixture-private-environment"])expect(JSON.stringify(metadata)).not.toContain(value);
  } finally {rmSync(root,{recursive:true,force:true});}
});


// UNIT_OR_CONTRACT: process observations are fixtures. No Java/SDK/crypto is executed.
const API_PASS="NPS_HELPER_APK_VERIFY_V1 PASS\n";
const apiFail=(reason:string)=>`NPS_HELPER_APK_VERIFY_V1 FAIL ${reason}\n`;
const API_PROTOCOL_REFUSED="ANDROID_HINT_READER_API_PROTOCOL_REFUSED";
function apiOutcome(change:Partial<ProducerProcessObservation>={}):ProducerProcessObservation {
  return {stage:"android-helper-api-verify",stdout:Buffer.from(API_PASS),stderr:Buffer.alloc(0),exit:0,signal:null,timedOut:false,cancelled:false,startupFailed:false,outputLimit:false,terminationFailed:false,closed:true,durationMs:1,...change};
}
function observedApi(outcome:ProducerProcessObservation,rejection?:Error,returned=outcome.stdout.toString("utf8")) {
  return vi.fn(async (observe:ProducerProcessObserver)=>{
    await observe(outcome);
    if(rejection)throw rejection;
    return returned;
  });
}

describe("mandatory CLI and source-bound structured ownership transport",()=>{
  it("consumes a real observed PASS only after CLI and before any owned installation",async()=>{
    const f=mockedReader(),events:string[]=[];
    const cli=vi.fn(async()=>{events.push("cli");return "human CLI text grants no identity";});
    const api=observedApi(apiOutcome());
    const observe=vi.fn(()=>{events.push("observe");});
    await verifyOwnedHelperApk(cli,api,()=>{events.push("bound");},observe);
    expect(cli).toHaveBeenCalledTimes(1);expect(api).toHaveBeenCalledTimes(1);expect(observe).toHaveBeenCalledTimes(1);
    expect(events.indexOf("cli")).toBeLessThan(events.indexOf("observe"));
    expect(f.calls).toEqual([]);await f.reader.install();expect(f.reader.state.hashVerified).toBe(true);
  });
  it("preserves CLI rejection and never invokes API or installation",async()=>{
    const f=mockedReader(),primary=Error("QA_PROCESS_FAILED_OR_CANCELLED"),api=observedApi(apiOutcome());
    const operation=verifyOwnedHelperApk(async()=>{throw primary;},api,()=>{}).then(()=>f.reader.install());
    await expect(operation).rejects.toBe(primary);expect(api).not.toHaveBeenCalled();expect(f.calls).toEqual([]);
  });
  it.each(["INPUT","EXPECTED_DER","VERIFY","ERRORS","WARNINGS","SIGNER_SET","IDENTITY","LINEAGE","IGNORED_V1","STAMP","API_UNAVAILABLE","API_EXCEPTION"])("translates only consumed natural exit1 FAIL %s into a fixed refusal",async reason=>{
    const f=mockedReader(),observer=vi.fn();
    const api=observedApi(apiOutcome({stdout:Buffer.from(apiFail(reason)),exit:1}),Error("QA_PROCESS_FAILED_OR_CANCELLED"));
    const operation=verifyOwnedHelperApk(async()=>"",api,()=>{},observer).then(()=>f.reader.install());
    await expect(operation).rejects.toThrow(`ANDROID_HINT_READER_API_${reason}_REFUSED`);
    expect(observer).toHaveBeenCalledTimes(1);expect(f.calls).toEqual([]);
  });
  it("refuses a FAIL frame with a successful process exit",async()=>{
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome({stdout:Buffer.from(apiFail("WARNINGS"))})),()=>{})).rejects.toThrow(API_PROTOCOL_REFUSED);
  });
  it("never converts a PASS frame on exit1 into ownership",async()=>{
    const primary=Error("QA_PROCESS_FAILED_OR_CANCELLED");
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome({exit:1}),primary),()=>{})).rejects.toBe(primary);
  });
  const malformed:[string,Buffer][]=[
    ["empty",Buffer.alloc(0)],["missing newline",Buffer.from(API_PASS.slice(0,-1))],
    ["CRLF",Buffer.from(API_PASS.replace("\n","\r\n"))],["leading whitespace",Buffer.from(" "+API_PASS)],
    ["trailing blank line",Buffer.from(API_PASS+"\n")],["duplicated PASS",Buffer.from(API_PASS+API_PASS)],
    ["unknown FAIL",Buffer.from(apiFail("HARNESS_ONLY_PRIVATE_CANARY"))],
    ["unknown protocol",Buffer.from(API_PASS.replace("_V1","_V2"))],
    ["human warning",Buffer.from("WARNING: HARNESS_ONLY_PRIVATE_CANARY\n"+API_PASS)],
    ["certificate payload",Buffer.from("-----BEGIN CERTIFICATE-----\nHARNESS_ONLY_PRIVATE_CANARY\n")],
    ["DN payload",Buffer.from("Signer #1 certificate DN: HARNESS_ONLY_PRIVATE_CANARY\n")],
    ["NUL",Buffer.from(API_PASS+"\0")],["non-ASCII",Buffer.concat([Buffer.from(API_PASS),Buffer.from([0xff])])],
    ["over128",Buffer.from(API_PASS+"x".repeat(129))],
  ];
  const masked=Buffer.from(API_PASS);masked[0]|=128;malformed.push(["ASCII masking spoof",masked]);
  it.each(malformed)("rejects %s observed bytes even when the runner returns a separate forged PASS",async(_name,stdout)=>{
    const f=mockedReader();
    const operation=verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome({stdout}),undefined,API_PASS),()=>{}).then(()=>f.reader.install());
    const error=await operation.then(()=>undefined,error=>error as Error);
    expect(error?.message).toBe(API_PROTOCOL_REFUSED);expect(f.calls).toEqual([]);
    expect(String(error)).not.toContain("HARNESS_ONLY_PRIVATE_CANARY");expect(JSON.stringify(error)).not.toContain("HARNESS_ONLY_PRIVATE_CANARY");
  });
  it.each(malformed)("never exposes %s failed bytes through detailed public refusal",async(_name,stdout)=>{
    const primary=Error("QA_PROCESS_FAILED_OR_CANCELLED");
    const error=await verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome({stdout,exit:1}),primary),()=>{}).then(()=>undefined,error=>error);
    expect(error).toBe(primary);expect(String(error)).not.toContain("HARNESS_ONLY_PRIVATE_CANARY");
  });
  it("rejects a valid observed PASS when returned stdout disagrees",async()=>{
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome(),undefined,API_PASS+"HARNESS_ONLY_PRIVATE_CANARY"),()=>{})).rejects.toThrow(API_PROTOCOL_REFUSED);
  });
  it("rejects stdout PASS and private stderr without exposing that stderr",async()=>{
    const error=await verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome({stderr:Buffer.from("HARNESS_ONLY_PRIVATE_CANARY")})),()=>{}).then(()=>undefined,error=>error as Error);
    expect(error?.message).toBe(API_PROTOCOL_REFUSED);expect(String(error)).not.toContain("HARNESS_ONLY_PRIVATE_CANARY");
  });
  it.each([
    ["unclosed",{closed:false}],["timeout",{timedOut:true}],["cancel",{cancelled:true}],
    ["startup",{startupFailed:true}],["output limit",{outputLimit:true}],["termination",{terminationFailed:true}],
    ["signal",{signal:"SIGTERM"}],["wrong stage",{stage:"android-helper-verify"}],
    ["missing exit",{exit:null}],["stderr",{stderr:Buffer.from("HARNESS_ONLY_PRIVATE_CANARY")}],
  ] as const)("preserves original %s error despite a valid-looking finite FAIL",async(_name,flags)=>{
    const f=mockedReader(),primary=Error("QA_PROCESS_FAILED_OR_CANCELLED");
    const outcome=apiOutcome({stdout:Buffer.from(apiFail("WARNINGS")),exit:1,...flags});
    const operation=verifyOwnedHelperApk(async()=>"",observedApi(outcome,primary),()=>{}).then(()=>f.reader.install());
    await expect(operation).rejects.toBe(primary);expect(f.calls).toEqual([]);
  });
  it("does not promote natural FAIL evidence over a distinct retention error",async()=>{
    const retention=Error("QA_PROCESS_RETENTION_FAILED");
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome({stdout:Buffer.from(apiFail("WARNINGS")),exit:1}),retention),()=>{})).rejects.toBe(retention);
  });
  it("forwards an observer once and preserves its producer retention failure",async()=>{
    const retention=Error("QA_PROCESS_RETENTION_FAILED"),original=vi.fn(()=>{throw Error("HARNESS_ONLY_PRIVATE_CANARY");});
    const api=async(observe:ProducerProcessObserver)=>{try {await observe(apiOutcome({stdout:Buffer.from(apiFail("WARNINGS")),exit:1}));}catch {throw retention;}throw Error("HARNESS_UNREACHABLE");};
    await expect(verifyOwnedHelperApk(async()=>"",api,()=>{},original)).rejects.toBe(retention);expect(original).toHaveBeenCalledTimes(1);
  });
  it("copies the pre-forwarding tuple and refuses observer attempts to repair it",async()=>{
    const outcome=apiOutcome({timedOut:true,stdout:Buffer.from("HARNESS_ONLY_PRIVATE_CANARY")});
    const original=vi.fn((row:ProducerProcessObservation)=>{row.timedOut=false;row.stdout=Buffer.from(API_PASS);});
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(outcome,undefined,API_PASS),()=>{},original)).rejects.toThrow(API_PROTOCOL_REFUSED);
    expect(original).toHaveBeenCalledTimes(1);
  });
  it("rejects duplicate callbacks without forwarding the original observer twice",async()=>{
    const original=vi.fn(),retention=Error("QA_PROCESS_RETENTION_FAILED");
    const api=async(observe:ProducerProcessObserver)=>{try {await observe(apiOutcome());await observe(apiOutcome());}catch {throw retention;}return API_PASS;};
    await expect(verifyOwnedHelperApk(async()=>"",api,()=>{},original)).rejects.toBe(retention);expect(original).toHaveBeenCalledTimes(1);
  });
  it("does not admit before an async original observer has settled",async()=>{
    const gate=deferred<void>();let pending:Promise<void>|undefined;
    const api=async(observe:ProducerProcessObserver)=>{pending=Promise.resolve(observe(apiOutcome()));return API_PASS;};
    const original=async()=>{await gate.promise;};
    await expect(verifyOwnedHelperApk(async()=>"",api,()=>{},original)).rejects.toThrow(API_PROTOCOL_REFUSED);
    gate.resolve(undefined);await pending;
  });
  it.each([{closed:false},{timedOut:true},{signal:"SIGTERM" as const}])("rejects contradictory resolved PASS process tuple %o",async flags=>{
    const f=mockedReader();
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome(flags)),()=>{}).then(()=>f.reader.install())).rejects.toThrow(API_PROTOCOL_REFUSED);
    expect(f.calls).toEqual([]);
  });
  it("cannot reuse a preceding call's observed PASS",async()=>{
    await verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome()),()=>{});
    await expect(verifyOwnedHelperApk(async()=>"",async()=>API_PASS,()=>{})).rejects.toThrow(API_PROTOCOL_REFUSED);
  });
  it("keeps concurrent invocations' finite evidence separate",async()=>{
    const gate=deferred<void>();
    const rejected=verifyOwnedHelperApk(async()=>"",async observe=>{await gate.promise;await observe(apiOutcome({stdout:Buffer.from(apiFail("IDENTITY")),exit:1}));throw Error("QA_PROCESS_FAILED_OR_CANCELLED");},()=>{});
    await verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome()),()=>{});gate.resolve(undefined);
    await expect(rejected).rejects.toThrow("ANDROID_HINT_READER_API_IDENTITY_REFUSED");
  });
  it.each(["apk","jar","source","class","expectedDer","tool"])("rejects changed %s bytes after API observation and before installation",async name=>{
    const f=mockedReader(),file=path.join(path.dirname(f.apk),name+".fixture");writeFileSync(file,"HARNESS_ONLY_ORIGINAL");
    const binding=helperInputBinding({[name]:{file,max:name==="expectedDer"?16384:5000000}});
    const operation=verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome()),binding.assertUnchanged,()=>{writeFileSync(file,"HARNESS_ONLY_CHANGED");}).then(()=>f.reader.install());
    await expect(operation).rejects.toThrow("ANDROID_HINT_READER_INPUT_CHANGED");expect(f.calls).toEqual([]);
  });
  it("rejects mutation during mandatory CLI verification before API starts",async()=>{
    const f=mockedReader(),binding=helperInputBinding({apk:{file:f.apk}}),api=observedApi(apiOutcome());
    await expect(verifyOwnedHelperApk(async()=>{writeFileSync(f.apk,"HARNESS_ONLY_CHANGED");return "";},api,binding.assertUnchanged)).rejects.toThrow("ANDROID_HINT_READER_INPUT_CHANGED");
    expect(api).not.toHaveBeenCalled();expect(f.calls).toEqual([]);
  });
  it.each(["builder","source","copy","expectedDer","keystore"])("refuses an initial %s baseline that differs from its earlier trusted byte anchor",name=>{
    const f=mockedReader(),file=path.join(path.dirname(f.apk),name+"-anchor.fixture"),trusted=Buffer.from("HARNESS_ONLY_TRUSTED_BYTES");
    writeFileSync(file,"HARNESS_ONLY_CHANGED_BEFORE_CAPTURE");
    const error=(()=>{try {helperInputBinding({[name]:{file,expectedSha256:digest(trusted)}});}catch(error){return error as Error;}return undefined;})();
    expect(error?.message).toBe("ANDROID_HINT_READER_INPUT_CHANGED");expect(f.calls).toEqual([]);
    for(const text of [file,"HARNESS_ONLY_TRUSTED_BYTES","HARNESS_ONLY_CHANGED_BEFORE_CAPTURE",digest(trusted)]) {
      expect(String(error)).not.toContain(text);expect(JSON.stringify(error)).not.toContain(text);
    }
  });
  it("accepts an exact initial anchor and continues to enforce it after observation",async()=>{
    const f=mockedReader(),file=path.join(path.dirname(f.apk),"matching-anchor.fixture"),trusted=Buffer.from("HARNESS_ONLY_TRUSTED_BYTES");
    writeFileSync(file,trusted);const binding=helperInputBinding({source:{file,expectedSha256:digest(trusted)}});
    expect(binding.hashes.source).toBe(digest(trusted));
    await verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome()),binding.assertUnchanged);
    await expect(verifyOwnedHelperApk(async()=>"",observedApi(apiOutcome()),binding.assertUnchanged,()=>{writeFileSync(file,"HARNESS_ONLY_CHANGED");})).rejects.toThrow("ANDROID_HINT_READER_INPUT_CHANGED");
    expect(f.calls).toEqual([]);
  });
  it("refuses a malformed private anchor without serializing its value",()=>{
    const f=mockedReader();const error=(()=>{try {helperInputBinding({source:{file:f.apk,expectedSha256:"HARNESS_ONLY_PRIVATE_ANCHOR"}});}catch(error){return error as Error;}return undefined;})();
    expect(error?.message).toBe("ANDROID_HINT_READER_INPUT_CHANGED");expect(String(error)).not.toContain("HARNESS_ONLY_PRIVATE_ANCHOR");expect(JSON.stringify(error)).not.toContain("HARNESS_ONLY_PRIVATE_ANCHOR");
  });
  it("retains the 16KiB expected-DER file boundary on every recheck",()=>{
    const f=mockedReader(),file=path.join(path.dirname(f.apk),"public-der-bound.fixture");writeFileSync(file,Buffer.alloc(16384,1));
    const binding=helperInputBinding({expectedDer:{file,max:16384}});expect(()=>binding.assertUnchanged()).not.toThrow();
    writeFileSync(file,Buffer.alloc(16385,1));expect(()=>binding.assertUnchanged()).toThrow("ANDROID_HINT_READER_FILE_REFUSED");
  });
});


// UNIT_OR_CONTRACT: synthetic Bundle -> canonical XML -> real nodes/geometry.
// No gesture, SDK, Java, native process, DB or device is executed by these cases.
const NAV_WEBVIEW = "android.webkit.WebView";
const NAV_CANARY = "HARNESS_ONLY_NAV_PRIVATE_CANARY";
type NavigationRows = ReturnType<typeof nodes>;
const navView = (overrides: Record<string, string | undefined> = {}, children?: string) =>
  node({ class: NAV_WEBVIEW, bounds: "[0,0][200,400]", ...overrides }, children);
function navigationCapture(body = navView({}, node({
  class: "android.widget.TextView", bounds: "[10,20][190,380]", text: "HARNESS_ONLY_NAV_CHILD",
}))) {
  return nodes(parseHintBundle(bundle(tree(body)), NONCE));
}
function expectNoNavigation(rows: NavigationRows) {
  expect(navigationSwipe(rows, "forward")).toBeNull();
  expect(navigationSwipe(rows, "reverse")).toBeNull();
}

describe("complete captured ancestry grants geometry only", () => {
  it("roundtrips Unicode and entities while preserving every public attribute and hiding provenance", () => {
    const rows = navigationCapture(navView({ text: NAV_CANARY }, node({
      class: "android.widget.EditText", bounds: "[10,20][190,80]",
      text: "नमस्ते &#128640; &apos;quoted&apos;", hint: "Amount (&#x20B9;)",
    })));
    const before = rows.map(row => ({ ...row }));
    const arrayKeys = Reflect.ownKeys(rows), nodeKeys = rows.map(row => Reflect.ownKeys(row));
    const amount = androidInputFields(rows, "DRAFT_AMOUNT");
    expect(amount).toEqual([rows[1]]);
    expect(rows[1]).toMatchObject({ text: "नमस्ते 🚀 'quoted'", hint: "Amount (₹)" });
    const forward = navigationSwipe(rows, "forward"), reverse = navigationSwipe(rows, "reverse");
    expect(forward).toEqual(["shell", "input", "swipe", "100", "300", "100", "100", "300"]);
    expect(reverse).toEqual(["shell", "input", "swipe", "100", "100", "100", "300", "300"]);
    expect(rows).toEqual(before);
    expect(Reflect.ownKeys(rows)).toEqual(arrayKeys);
    rows.forEach((row, index) => {
      expect(Reflect.ownKeys(row)).toEqual(nodeKeys[index]);
      expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      expect(Object.isFrozen(row)).toBe(false);
    });
    expect(Object.isFrozen(rows)).toBe(false);
    expect(androidInputFields(rows, "DRAFT_AMOUNT")).toEqual(amount);
    for (const value of [NAV_CANARY, "नमस्ते", "Amount", "com.nalandaps.erp", NAV_WEBVIEW]) {
      expect(JSON.stringify([forward, reverse])).not.toContain(value);
    }
  });

  it("uses the common contained region of a nested chain across a non-WebView ancestor", () => {
    const rows = navigationCapture(node({ bounds: "[0,0][400,800]" },
      navView({ bounds: "[20,40][380,760]" },
        node({ bounds: "[40,80][360,720]" },
          navView({ bounds: "[60,120][340,680]" })))));
    expect(navigationSwipe(rows, "forward")).toEqual(["shell", "input", "swipe", "200", "540", "200", "260", "300"]);
    expect(navigationSwipe(rows, "reverse")).toEqual(["shell", "input", "swipe", "200", "260", "200", "540", "300"]);
  });

  it("keeps a single owned WebView distinct from its larger native wrapper", () => {
    const rows = navigationCapture(node({ bounds: "[0,0][400,800]" }, navView({ bounds: "[20,40][380,760]" })));
    expect(navigationSwipe(rows, "forward")).toEqual(["shell", "input", "swipe", "200", "580", "200", "220", "300"]);
  });

  it.each([
    ["zero origin with the smallest distinct quarter points", "[0,0][2,4]", ["1", "3", "1", "1"]],
    ["translated origin", "[10,20][210,420]", ["110", "320", "110", "120"]],
  ] as const)("accepts %s without placing either endpoint on a boundary", (_name, bounds, points) => {
    const rows = navigationCapture(navView({ bounds }));
    const args = navigationSwipe(rows, "forward");
    expect(args).toEqual(["shell", "input", "swipe", ...points, "300"]);
    const [left, top, right, bottom] = bounds.match(/\d+/g)!.map(Number);
    const [x, from, xAgain, to] = args!.slice(3, 7).map(Number);
    expect(x).toBe(xAgain);
    for (const at of [x, xAgain]) { expect(at).toBeGreaterThan(left!); expect(at).toBeLessThan(right!); }
    for (const at of [from, to]) { expect(at).toBeGreaterThan(top!); expect(at).toBeLessThan(bottom!); }
    expect(from).not.toBe(to);
  });

  it("never promotes an ancestor label or hint to a control or input field", () => {
    const rows = navigationCapture(navView({
      text: "Unlock app", hint: "Amount (&#x20B9;)", clickable: "false",
    }, node({ class: "android.widget.Button", text: "", clickable: "true", bounds: "[20,30][180,80]" })
      + node({ class: "android.widget.EditText", text: "", hint: "", bounds: "[20,90][180,140]" })));
    const before = rows.map(row => ({ ...row }));
    expect(navigationSwipe(rows, "forward")).not.toBeNull();
    expect(() => control(rows, "Unlock app")).toThrow("ANDROID_CONTROL_NOT_UNIQUE");
    expect(androidInputFields(rows, "DRAFT_AMOUNT")).toEqual([]);
    expect(rows[1]!.text).toBe("");
    expect(rows[2]!.hint).toBe("");
    expect(rows).toEqual(before);
  });

  const membershipCases: Array<[string, (rows: NavigationRows) => NavigationRows]> = [
    ["manual objects", rows => rows.map(row => ({ ...row }))],
    ["cloned array", rows => [...rows]],
    ["filtered array", rows => rows.filter((_row, index) => index === 0)],
    ["in-place shortened array", rows => { rows.pop(); return rows; }],
    ["in-place reordered array", rows => rows.reverse()],
    ["one cloned member", rows => { rows[1] = { ...rows[1]! }; return rows; }],
    ["mixed capture member", rows => { rows[1] = navigationCapture()[1]!; return rows; }],
    ["extra duplicate member", rows => { rows.push(rows[0]!); return rows; }],
  ];
  it.each(membershipCases)("refuses %s without guessing a viewport", (_name, mutate) => {
    const rows = navigationCapture();
    expect(navigationSwipe(rows, "forward")).not.toBeNull();
    expectNoNavigation(mutate(rows));
  });

  it("does not let in-place omission hide an embedded sibling WebView", () => {
    const rows = navigationCapture(navView({}, navView({ bounds: "[0,0][90,400]" })
      + navView({ bounds: "[110,0][200,400]" })));
    expect(rows).toHaveLength(3);
    expectNoNavigation(rows);
    rows.splice(2, 1);
    expect(rows).toHaveLength(2);
    expectNoNavigation(rows);
  });

  it("does not let a class edit remove a sibling from the private candidate inventory", () => {
    const rows = navigationCapture(navView({}, navView({ bounds: "[0,0][90,400]" })
      + navView({ bounds: "[110,0][200,400]" })));
    expectNoNavigation(rows);
    rows[2]!.class = "android.view.View";
    expectNoNavigation(rows);
  });

  const changedMetadata: Array<[string, string]> = [
    ["package", "fixture.foreign.app"], ["class", "android.view.View"],
    ["password", "true"], ["enabled", "false"], ["bounds", "[1,1][199,399]"],
  ];
  it.each(changedMetadata)("refuses mutation of captured %s on both viewport and nonviewport members", (key, value) => {
    for (const index of [0, 1]) {
      const rows = navigationCapture();
      expect(navigationSwipe(rows, "forward")).not.toBeNull();
      rows[index]![key] = value;
      expectNoNavigation(rows);
    }
  });

  const ambiguousTrees: Array<[string, () => string]> = [
    ["sibling WebViews", () => node({ bounds: "[0,0][400,800]" },
      navView({ bounds: "[0,0][200,400]" }) + navView({ bounds: "[200,0][400,400]" }))],
    ["embedded sibling WebViews", () => navView({}, navView({ bounds: "[0,0][90,400]" })
      + navView({ bounds: "[110,0][200,400]" }))],
    ["disjoint nested bounds", () => node({ bounds: "[0,0][400,800]" },
      navView({ bounds: "[10,10][190,390]" }, navView({ bounds: "[210,10][390,390]" })))],
    ["nested bounds cross an ancestor edge", () => navView({}, navView({ bounds: "[10,10][210,390]" }))],
    ["WebView escapes native root", () => node({ bounds: "[0,0][100,100]" },
      navView({ bounds: "[0,0][200,400]" }))],
    ["disabled viewport", () => navView({ enabled: "false" })],
    ["disabled inner WebView", () => navView({}, navView({ enabled: "false", bounds: "[10,10][190,390]" }))],
    ["no WebView", () => node({ bounds: "[0,0][200,400]" }, node())],
    ["lookalike class", () => navView({ class: "android.webkit.WebViewExtra" })],
  ];
  it.each(ambiguousTrees)("refuses %s from a genuine complete canonical capture", (_name, make) => {
    expectNoNavigation(navigationCapture(make()));
  });

  it.each([
    "[0,0][0,400]", "[20,0][10,400]", "[0,10][200,10]", "[0,20][200,10]",
    "[0,0][1,400]", "[0,0][200,1]", "[0,0][200,2]", "[0,0][200,3]",
    "[0,0][9007199254740992,400]", "[0,0][200,9007199254740992]",
  ])("refuses invalid or noninterior geometry %s after real canonicalization", bounds => {
    expectNoNavigation(navigationCapture(navView({ bounds })));
  });

  it.each([
    ["password viewport", () => node({
      class: NAV_WEBVIEW, bounds: "[0,0][200,400]", password: "true",
      text: undefined, "content-desc": undefined, "resource-id": undefined, hint: undefined,
    })],
    ["password descendant", () => navView({}, secretNode())],
    ["password nonviewport ancestor", () => secretNode(node({
      class: NAV_WEBVIEW, bounds: "[10,10][90,90]", password: "true",
      text: undefined, "content-desc": undefined, "resource-id": undefined, hint: undefined,
    }))],
  ] as const)("never grants a gesture across %s", (_name, make) => {
    const rows = navigationCapture(make());
    expect(rows.some(row => row.password === "true")).toBe(true);
    expectNoNavigation(rows);
    for (const row of rows.filter(row => row.password === "true")) {
      for (const key of ["text", "content-desc", "resource-id", "hint"]) expect(Object.hasOwn(row, key)).toBe(false);
    }
  });

  const untrustedStructures: Array<[string, () => string]> = [
    ["missing close", () => tree(navView({}, node())).replace("</node>", "")],
    ["stray close", () => tree(navView() + "</node>")],
    ["multiple hierarchy roots", () => tree(navView() + navView())],
    ["foreign ancestor", () => tree(node({ package: "fixture.foreign.app", bounds: "[0,0][200,400]" }, navView()))],
    ["foreign descendant", () => tree(navView({}, node({ package: "fixture.foreign.app" })))],
    ["unknown element", () => tree("<unknown>" + navView() + "</unknown>")],
    ["duplicate attribute", () => tree(navView()).replace("enabled='true'", "enabled='true' enabled='true'")],
    ["missing required metadata", () => tree(navView({ password: undefined }))],
    ["unowned attribute", () => tree(navView({ "fixture-unknown": "HARNESS_ONLY_NAV_UNKNOWN" }))],
    ["trailing nonmarkup", () => tree(navView()) + "HARNESS_ONLY_NAV_TRAILING"],
  ];
  it.each(untrustedStructures)("does not grant geometry to legacy attrs from %s", (_name, make) => {
    const raw = make();
    expect(() => parseHintBundle(bundle(raw), NONCE)).toThrow(CAPTURE_REFUSED);
    // Deliberately bypass the failed transport only to exercise the legacy node API.
    // These are synthetic double-quoted fixtures, never an acquired device tree.
    const legacy = nodes(raw.replaceAll("'", "\""));
    expect(legacy.length).toBeGreaterThan(0);
    expectNoNavigation(legacy);
  });

  it("does not rebaseline a mutated capture through a later valid capture", () => {
    const first = navigationCapture();
    first[1]!.bounds = "[1,1][199,399]";
    const later = navigationCapture();
    expectNoNavigation(first);
    expect(navigationSwipe(later, "forward")).not.toBeNull();
    expectNoNavigation(first);
  });
});


// Legacy flat parsing remains usable past navigation's resource bounds.
it("refuses navigation authority for a balanced legacy capture with over 1000 nodes", () => {
  const xml = tree(navView({}, Array.from({ length: 1000 }, () =>
    node({ bounds: "[0,0][200,400]" })).join(""))).replaceAll("'", "\"");
  expect(xml.length).toBeLessThan(2_000_000);
  const rows = nodes(xml);
  expect(rows).toHaveLength(1001);
  expect(rows[0]).toMatchObject({ package: baseAttributes.package, class: NAV_WEBVIEW, bounds: "[0,0][200,400]" });
  expect(rows[1000]).toMatchObject({ package: baseAttributes.package, class: baseAttributes.class, bounds: "[0,0][200,400]" });
  expectNoNavigation(rows);
});

it("refuses navigation authority for a balanced legacy capture beyond 129 levels", () => {
  let body = navView();
  for (let level = 0; level < 130; level++) body = node({ bounds: "[0,0][200,400]" }, body);
  const xml = tree(body).replaceAll("'", "\"");
  expect(xml.length).toBeLessThan(2_000_000);
  const rows = nodes(xml);
  expect(rows).toHaveLength(131);
  expect(rows[0]).toMatchObject({ package: baseAttributes.package, class: baseAttributes.class, bounds: "[0,0][200,400]" });
  expect(rows[130]).toMatchObject({ package: baseAttributes.package, class: NAV_WEBVIEW, bounds: "[0,0][200,400]" });
  expectNoNavigation(rows);
});
