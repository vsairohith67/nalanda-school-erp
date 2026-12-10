// Source-only synthetic collector controls. No ADB, UI, SDK or process executes.
import { expect, it, vi } from "vitest";
import { Android, appId } from "@/apps/nalanda-cross-platform/tests/native/android";

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const node = (text: string, children = "", options: { className?: string; bounds?: string; clickable?: boolean; id?: string } = {}) => {
  const attrs = {
    package: appId, class: options.className ?? "android.widget.Button", password: "false", focused: "false",
    clickable: String(options.clickable ?? true), enabled: "true", bounds: options.bounds ?? "[300,300][400,400]",
    text, "content-desc": "", "resource-id": options.id ?? "", hint: "",
  };
  return `<node ${Object.entries(attrs).map(([key, value]) => `${key}="${escape(value)}"`).join(" ")}>${children}</node>`;
};
function tree(label: string, mode: "clear" | "covered" | "no-webview" = "clear") {
  const target = node(label);
  // The obstruction covers the target centre, with a unique target-sized clear
  // corridor and safe swipe endpoints. Real tapHit must return COVERED, no tap.
  const blocker = mode === "covered" ? node("Synthetic competing action", "", { bounds: "[0,300][1000,380]" }) : "";
  const content = mode === "no-webview" ? target : node("", target + blocker, { className: "android.webkit.WebView", bounds: "[0,0][1000,1000]", clickable: false });
  return `<hierarchy>${node("", content, { className: "android.widget.FrameLayout", bounds: "[0,0][1000,1000]", clickable: false })}</hierarchy>`;
}
function reportTree() {
  const report = JSON.stringify({ schemaVersion: 1, safeEvents: [
    { occurredAtEpoch: 12, safeErrorCode: "DRAFT_SAVE_REFERENCE_REQUIRED" },
    { occurredAtEpoch: 12, safeErrorCode: "DRAFT_SAVE_ENTERED" },
  ] });
  const field = node(report, "", { className: "android.widget.EditText", bounds: "[100,100][900,900]", clickable: false, id: "native-redacted-diagnostics" });
  return `<hierarchy>${node("", node("", field, { className: "android.webkit.WebView", bounds: "[0,0][1000,1000]", clickable: false }), { className: "android.widget.FrameLayout", bounds: "[0,0][1000,1000]", clickable: false })}</hierarchy>`;
}
async function subject(collectorReads: Array<string | Error>) {
  const a = new Android("source-only-not-an-executable", "emulator-5580", "source-only-workspace");
  const values: Array<string | Error> = [tree("Security"), ...collectorReads]; let cursor = 0;
  const capture = vi.fn(async () => {
    const value = values[cursor++];
    if (value instanceof Error) throw value;
    if (value === undefined) throw Error("UNEXPECTED_EXTRA_CAPTURE");
    return value;
  });
  const run = vi.fn(async (args: string[]) => {
    expect(args.slice(0, 3)).toEqual(["shell", "input", "tap"]);
    return ""; // Fake tap port only. Never delegate to the real process adapter.
  });
  a.run = run; a.captureTreeUsing(capture); a.beginScenario();
  await a.tree(); // Establish actual cached primary state through the real parser.
  const originalError = Error("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");
  a.preserveScenarioFailure(originalError);
  const primary = JSON.parse(JSON.stringify(a.failure(originalError))) as ReturnType<Android["failure"]>;
  expect(primary.state?.controls.SECURITY.count).toBe(1);
  return { a, capture, run, originalError, primary };
}
function unchangedPrimary(s: Awaited<ReturnType<typeof subject>>) {
  const result = s.a.failure(s.originalError);
  const { draftSaveObservation, ...primary } = result;
  expect(primary).toEqual(s.primary);
  expect(result.predicate).toBe(s.primary.predicate);
  expect(result.elapsedMs).toBe(s.primary.elapsedMs);
  for (const forbidden of ["PRIVATE_CAPTURE_CANARY", "<hierarchy", "native-redacted-diagnostics", "Synthetic competing action"]) expect(JSON.stringify(result)).not.toContain(forbidden);
  return draftSaveObservation;
}

it("F-LOC precheck rejection remains not evaluated at the Security tap", async () => {
  const unbranded = `<hierarchy><node package="${appId}" class="android.widget.Button" text="Security" /></hierarchy>`;
  const s = await subject([unbranded]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_UNAVAILABLE", phase: "SECURITY_TAP", lastTapHit: "NOT_EVALUATED", handler: "UNKNOWN" });
  expect(s.capture).toHaveBeenCalledTimes(2); expect(s.run).not.toHaveBeenCalled();
}, 5000);

it("F-LOC evaluated unknown geometry is distinct from a precheck rejection", async () => {
  const s = await subject([tree("Security", "no-webview")]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_UNAVAILABLE", phase: "SECURITY_TAP", lastTapHit: "UNKNOWN" });
  expect(s.capture).toHaveBeenCalledTimes(2); expect(s.run).not.toHaveBeenCalled();
}, 5000);

it("F-LOC covered Security geometry is retained without a reveal or tap", async () => {
  const s = await subject([tree("Security", "covered")]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_UNAVAILABLE", phase: "SECURITY_TAP", lastTapHit: "COVERED" });
  expect(s.capture).toHaveBeenCalledTimes(2); expect(s.run).not.toHaveBeenCalled();
}, 5000);

it("F-LOC capture failure after a clear Security tap retains that preceding hit", async () => {
  const s = await subject([tree("Security"), Error("PRIVATE_CAPTURE_CANARY")]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_UNAVAILABLE", phase: "SECURITY_CAPTURE", lastTapHit: "CLEAR" });
  expect(s.capture).toHaveBeenCalledTimes(3); expect(s.run.mock.calls).toEqual([[["shell", "input", "tap", "350", "350"]]]);
}, 5000);

it("F-LOC covered diagnostic control identifies the second tap without recovery", async () => {
  const s = await subject([tree("Security"), tree("Prepare redacted diagnostics", "covered")]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_UNAVAILABLE", phase: "DIAGNOSTIC_TAP", lastTapHit: "COVERED" });
  expect(s.capture).toHaveBeenCalledTimes(3); expect(s.run.mock.calls).toEqual([[["shell", "input", "tap", "350", "350"]]]);
}, 5000);

it("F-LOC report capture failure stays bounded to two taps and three collector captures", async () => {
  const s = await subject([tree("Security"), tree("Prepare redacted diagnostics"), Error("PRIVATE_CAPTURE_CANARY")]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_UNAVAILABLE", phase: "REPORT_CAPTURE", lastTapHit: "CLEAR" });
  expect(s.capture).toHaveBeenCalledTimes(4); expect(s.run.mock.calls).toEqual([
    [["shell", "input", "tap", "350", "350"]], [["shell", "input", "tap", "350", "350"]],
  ]);
}, 5000);

it("F-LOC completed report projection cannot replace the original failed predicate", async () => {
  const s = await subject([tree("Security"), tree("Prepare redacted diagnostics"), reportTree()]);
  await s.a.observeDraftSaveFailure(s.originalError);
  expect(unchangedPrimary(s)).toMatchObject({ collection: "ONE_SHOT_COMPLETED", phase: "REPORT_PROJECTION", lastTapHit: "CLEAR", status: "COMPLETE", handler: "OBSERVED", outcome: "DRAFT_SAVE_REFERENCE_REQUIRED" });
  expect(s.capture).toHaveBeenCalledTimes(4); expect(s.run.mock.calls).toEqual([
    [["shell", "input", "tap", "350", "350"]], [["shell", "input", "tap", "350", "350"]],
  ]);
}, 5000);
