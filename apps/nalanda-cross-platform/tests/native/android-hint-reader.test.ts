// UNIT_OR_CONTRACT: pure protocol/manifest parsing and mocked ADB ownership controls.
// Only owned temporary dummy bytes touch disk. No SDK, Java, Python, device, DB or child executes.
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nodes } from "./android";
import { androidInputFields } from "./diagnostics";
import { AndroidHintReader, hintReaderComponent, hintReaderPackage, parseHintBundle, validateHelperManifest, type HelperStage } from "./android-hint-reader";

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
