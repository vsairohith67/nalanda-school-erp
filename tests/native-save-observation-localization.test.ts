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

// Synthetic F waits use the real parser and state projection with fake capture and command ports.
const refusalText = "Connect once and download current reference data before creating an offline draft.";
const display = (text: string, id = "") => node(text, "", { className: "android.widget.TextView", clickable: false, id });
const field = (id: string, text = "PRIVATE_FIELD_CANARY") => node(text, "", { className: "android.widget.EditText", clickable: false, id });
const frame = (body: string) => {
  const viewport = { clickable: false, bounds: "[0,0][1000,1000]" };
  const view = node("", body, { ...viewport, className: "android.webkit.WebView" });
  return `<hierarchy>${node("", view, { ...viewport, className: "android.widget.FrameLayout" })}</hierarchy>`;
};
const emptyWindow = {
  firstEvaluated: null, lastEvaluated: null, completedReveals: 0, everKnownNotices: [], everNoticeElementObserved: false,
};
const reverseCommand = ["shell", "input", "swipe", "500", "250", "500", "750", "300"];

function refusalSubject(reads: Array<string | Error | (() => string)>, rejectSwipe = 0) {
  const a = new Android("source-only-not-an-executable", "emulator-5580", "source-only-workspace");
  let index = 0, swipes = 0;
  const capture = vi.fn(async () => {
    const read = reads[index++];
    if (read === undefined) throw Error("UNEXPECTED_EXTRA_CAPTURE");
    if (read instanceof Error) throw read;
    return typeof read === "function" ? read() : read;
  });
  const run = vi.fn(async (args: string[]) => {
    if (args[2] === "swipe" && ++swipes === rejectSwipe) throw Error("QA_PROCESS_GROUP_UNRECONCILED");
    return "";
  });
  a.run = run; a.captureTreeUsing(capture); a.beginScenario();
  return { a, capture, run };
}
async function refused(a: Android, label = refusalText) {
  return a.text(label).then(() => { throw Error("UNEXPECTED_WAIT_PASS"); }, (error: unknown) => ({ error, primary: a.failure(error) }));
}

it("F-WINDOW compares evaluated endpoints and excludes a late exact capture", async () => {
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    const before = field("draft-purpose") + field("draft-amount") + node("Save encrypted draft")
      + display("Enter a valid positive amount.", "native-app-notice");
    const after = display("No remote server is configured.") + display("Recent drafts") + display("0 items");
    const f = refusalSubject([frame(before), frame(after), () => { now = 60_000; return frame(display(refusalText)); }]);
    const { primary } = await refused(f.a);
    expect(primary).toMatchObject({
      predicate: "STATE_REFERENCE_REFUSAL_WAIT", cause: "ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY", kind: "ASSERTION",
      elapsedMs: 60_000, state: { states: { REFERENCE_REFUSAL: true } },
      waitObservation: { completed: false, successfulTrees: 3, negativeObservations: 2, acquisitionFailures: 0 },
    });
    expect(primary.waitObservation?.refusalWindow).toEqual({
      firstEvaluated: { afterReveals: 0, noticeElementObserved: true, exactKnownNotices: ["VALIDATION_AMOUNT"],
        purpose: "ONE", amount: "ONE", save: "ONE_ENABLED_ACTIONABLE", noRemoteBanner: false, queueCount: "UNKNOWN" },
      lastEvaluated: { afterReveals: 1, noticeElementObserved: false, exactKnownNotices: [],
        purpose: "NONE", amount: "NONE", save: "NONE", noRemoteBanner: true, queueCount: "ZERO" },
      everKnownNotices: ["VALIDATION_AMOUNT"], everNoticeElementObserved: true, completedReveals: 2,
    });
    expect(f.run.mock.calls).toEqual([[reverseCommand], [reverseCommand]]);
    expect(f.capture).toHaveBeenCalledTimes(3);
  } finally { clock.mockRestore(); }
}, 5000);

it("F-WINDOW bounds three reveals and preserves only known transient categories", async () => {
  const middle = display("Choose an allowed draft type.", "native-app-notice") + display("PRIVATE_NOTICE_CANARY") +
    display("Unlock the encrypted app workspace first.") + display("Choose an allowed draft type.");
  const f = refusalSubject([frame(""), frame(middle), frame(""), frame(""), Error("ANDROID_NATIVE_HINT_CAPTURE_REFUSED")]);
  const { primary } = await refused(f.a);
  expect(primary.cause).toBe("ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
  expect(primary.waitObservation).toMatchObject({ successfulTrees: 4, negativeObservations: 4,
    refusalWindow: {
      firstEvaluated: { afterReveals: 0, exactKnownNotices: [], noticeElementObserved: false },
      lastEvaluated: { afterReveals: 3, exactKnownNotices: [], noticeElementObserved: false },
      everKnownNotices: ["VALIDATION_TYPE", "VAULT_UNAVAILABLE"], everNoticeElementObserved: true, completedReveals: 3,
    } });
  expect(f.run.mock.calls).toEqual([[reverseCommand], [reverseCommand], [reverseCommand]]);
  expect(f.capture).toHaveBeenCalledTimes(5);
  expect(JSON.stringify(primary)).not.toContain("PRIVATE_NOTICE_CANARY");
}, 5000);

it("F-WINDOW counts only settled reveals and preserves the failed command", async () => {
  const f = refusalSubject([frame(""), frame(display("Recent drafts") + display("6 items"))], 2);
  const { primary } = await refused(f.a);
  expect(primary).toMatchObject({ predicate: "STATE_REFERENCE_REFUSAL_WAIT_REVEAL", kind: "CHILD_PROCESS",
    cause: "CHILD_GROUP_UNRECONCILED", waitObservation: { negativeObservations: 2, acquisitionFailures: 0,
      refusalWindow: { completedReveals: 1, lastEvaluated: { afterReveals: 1, queueCount: "NONZERO" } } } });
  expect(f.run.mock.calls).toEqual([[reverseCommand], [reverseCommand]]);
  expect(f.capture).toHaveBeenCalledTimes(2);
}, 5000);

it("F-WINDOW refuses stale cached state when acquisition fails before evaluation", async () => {
  const f = refusalSubject([frame(display("Choose an allowed draft type.", "native-app-notice")), Error("ANDROID_NATIVE_HINT_CAPTURE_REFUSED")]);
  await f.a.tree();
  const { primary } = await refused(f.a);
  expect(primary.state?.draftSaveNotice.noticeElementObserved).toBe(true);
  expect(primary.waitObservation?.refusalWindow).toEqual(emptyWindow);
  expect(f.capture).toHaveBeenCalledTimes(2); expect(f.run).not.toHaveBeenCalled();
}, 5000);

it("F-WINDOW cannot join fragments or export identifiers, local values or control geometry", async () => {
  const conflict = field("draft-amount").replace('hint=""', 'hint="Student, vendor or purpose"');
  const pieces = display("Connect once and download current") + display("reference data before creating an offline draft.");
  const body = pieces + conflict + field("native-app-notice", "Enter a valid positive amount.")
    + node("Save encrypted draft") + node("Save encrypted draft") + display("Recent drafts") + display("0 items") + display("6 items");
  const f = refusalSubject([frame(body)], 1);
  const { primary } = await refused(f.a);
  const first = primary.waitObservation?.refusalWindow?.firstEvaluated;
  expect(first).toEqual({ afterReveals: 0, exactKnownNotices: [], noticeElementObserved: false,
    purpose: "CONFLICT", amount: "CONFLICT", save: "MULTIPLE", noRemoteBanner: false, queueCount: "AMBIGUOUS" });
  for (const forbidden of ["PRIVATE_FIELD_CANARY", "draft-amount", "native-app-notice", "Connect once", "6 items", "Enter a valid",
    appId, "[300,300]", "<hierarchy"]) expect(JSON.stringify(primary)).not.toContain(forbidden);
  expect(f.capture).toHaveBeenCalledTimes(1); expect(f.run.mock.calls).toEqual([[reverseCommand]]);
}, 5000);

it("F-WINDOW leaves an ineligible exact target terminal and unevaluated", async () => {
  const f = refusalSubject([frame(field("draft-purpose", refusalText))]);
  const { primary } = await refused(f.a);
  expect(primary.cause).toBe("ANDROID_TEXT_TARGET_INELIGIBLE");
  expect(primary.waitObservation?.refusalWindow).toEqual(emptyWindow);
  expect(f.capture).toHaveBeenCalledTimes(1); expect(f.run).not.toHaveBeenCalled();
}, 5000);

it("F-WINDOW leaves the next exact queue check strict and separately scoped", async () => {
  const f = refusalSubject([frame(display(refusalText)), frame(display("Recent drafts") + display("6 items"))]);
  const accepted = await f.a.text(refusalText);
  expect(f.a.has(accepted, refusalText)).toBe(true);
  const { primary } = await refused(f.a, "0 items");
  expect(primary.cause).toBe("ANDROID_EMPTY_QUEUE_NOT_ZERO");
  expect(primary.waitObservation).not.toHaveProperty("refusalWindow");
  expect(f.capture).toHaveBeenCalledTimes(2); expect(f.run).not.toHaveBeenCalled();
}, 5000);

it("F-WINDOW keeps primary evidence across covered secondary diagnostics and clears it for a new scenario", async () => {
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    const f = refusalSubject([frame(node("Save encrypted draft", "", { clickable: false })),
      () => { now = 60_000; return frame(""); }, tree("Security"), tree("Prepare redacted diagnostics", "covered")]);
    const { primary, error } = await refused(f.a);
    const saved = JSON.parse(JSON.stringify(primary));
    expect(saved.waitObservation.refusalWindow.firstEvaluated.save).toBe("ONE_OTHER");
    await f.a.observeDraftSaveFailure(error);
    const { draftSaveObservation, ...preserved } = f.a.failure(error);
    expect(preserved).toEqual(saved);
    expect(draftSaveObservation).toMatchObject({ phase: "DIAGNOSTIC_TAP", lastTapHit: "COVERED", handler: "UNKNOWN", outcome: "UNKNOWN" });
    expect(f.run.mock.calls).toEqual([[reverseCommand], [["shell", "input", "tap", "350", "350"]]]);
    expect(f.capture).toHaveBeenCalledTimes(4);
    f.a.beginScenario();
    expect(f.a.failure(Error("NEW_SCENARIO")).waitObservation).toBeNull();
  } finally { clock.mockRestore(); }
}, 5000);
