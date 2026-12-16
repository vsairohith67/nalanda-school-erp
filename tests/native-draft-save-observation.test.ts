// Pure synthetic controls only. No UI, SDK, app handler, process or device runs.
import { expect, it } from "vitest";
import { draftSaveFailure, type DraftSaveStage } from "@/apps/nalanda-cross-platform/src/draft-save-observation";
import { androidDraftNotice, androidDraftSaveReport, androidState } from "@/apps/nalanda-cross-platform/tests/native/diagnostics";

const app = "com.nalandaps.erp";
const canary = "INVENTED_PRIVATE_VALUE_DO_NOT_EXPORT";
const fieldLabel = "Opt-in diagnostic report (contains no draft payload)";
const entered = "DRAFT_SAVE_ENTERED", refused = "DRAFT_SAVE_REFERENCE_REQUIRED";
const event = (safeErrorCode: string) => ({ occurredAtEpoch: 12, safeErrorCode });
const report = (codes: string[]) => ({ schemaVersion: 1, safeEvents: codes.map(event) });
const field = (raw: string, extra: Record<string, string> = {}): Record<string, string> => ({
  package: app, class: "android.widget.EditText", password: "false",
  "resource-id": "native-redacted-diagnostics", text: raw, ...extra,
});
const project = (codes: string[]) => androidDraftSaveReport([field(JSON.stringify(report(codes)))]);
const noPrivateOutput = (value: unknown) => {
  const encoded = JSON.stringify(value);
  for (const forbidden of [canary, "occurredAtEpoch", "safeEvents", "native-redacted-diagnostics", "<hierarchy", "C:\\private"]) expect(encoded).not.toContain(forbidden);
};

it("F-OBS classifier maps validation errors to fixed categories without exporting values", () => {
  const cases = [
    ["Choose an allowed draft type.", "DRAFT_SAVE_VALIDATION_TYPE"],
    ["Enter a short summary between 3 and 120 characters.", "DRAFT_SAVE_VALIDATION_SUMMARY"],
    ["Enter a valid positive amount.", "DRAFT_SAVE_VALIDATION_AMOUNT"],
    [canary, "DRAFT_SAVE_VALIDATION_OTHER"],
  ] as const;
  for (const [message, expected] of cases) {
    const actual = draftSaveFailure("VALIDATION", Error(message));
    expect(actual).toBe(expected); noPrivateOutput(actual);
  }
  expect(draftSaveFailure("VALIDATION", canary)).toBe("DRAFT_SAVE_VALIDATION_OTHER");
});

it("F-OBS classifier keeps contract reference vault storage and completion outcomes distinct", () => {
  const cases: Array<[DraftSaveStage, string]> = [
    ["CONTRACT", "DRAFT_SAVE_CONTRACT_ERROR"],
    ["REFERENCE_REQUIRED", refused],
    ["VAULT_UNAVAILABLE", "DRAFT_SAVE_VAULT_UNAVAILABLE"],
    ["STORAGE", "DRAFT_SAVE_STORAGE_ERROR"],
    ["COMPLETION", "DRAFT_SAVE_OTHER_ERROR"],
  ];
  for (const [stage, expected] of cases) {
    const actual = draftSaveFailure(stage, Error(canary));
    expect(actual).toBe(expected); noPrivateOutput(actual);
  }
});

it("F-OBS report accepts one entered event followed by a newer fixed outcome", () => {
  const actual = project([refused, entered]);
  expect(actual).toEqual({ status: "COMPLETE", handler: "OBSERVED", outcome: refused, entered: 1, outcomes: 1 });
  noPrivateOutput(actual);
});

it("F-OBS report requires an exact source field identity in each supported channel", () => {
  const raw = JSON.stringify(report(["DRAFT_SAVE_LOCAL_SAVED", entered]));
  const channels: Array<Record<string, string>> = [
    { "resource-id": "native-redacted-diagnostics" },
    { "resource-id": "", hint: fieldLabel },
    { "resource-id": "", "content-desc": fieldLabel },
  ];
  for (const extra of channels) expect(androidDraftSaveReport([field(raw, extra)])).toMatchObject({ status: "COMPLETE", outcome: "DRAFT_SAVE_LOCAL_SAVED" });
  expect(androidDraftSaveReport([field(raw, { "resource-id": "", hint: `${fieldLabel} extra` })])).toMatchObject({ status: "UNAVAILABLE", handler: "UNKNOWN" });
});

it("F-OBS empty report means not observed rather than proof of non-execution", () => {
  expect(project([])).toEqual({ status: "AVAILABLE_NO_EVENTS", handler: "NOT_OBSERVED", outcome: "UNKNOWN", entered: 0, outcomes: 0 });
});

it("F-OBS entered-only report preserves incomplete outcome evidence", () => {
  expect(project([entered])).toEqual({ status: "INCOMPLETE", handler: "OBSERVED", outcome: "UNKNOWN", entered: 1, outcomes: 0 });
});

it("F-OBS duplicate terminal-only and reversed traces remain ambiguous", () => {
  for (const codes of [[refused], [entered, refused], [refused, entered, entered], [refused, refused, entered]]) {
    const actual = project(codes);
    expect(actual).toMatchObject({ status: "AMBIGUOUS", handler: "UNKNOWN", outcome: "UNKNOWN" });
    noPrivateOutput(actual);
  }
});

it("F-OBS malformed and unknown Save event rows fail closed", () => {
  const invalid = [
    { schemaVersion: 2, safeEvents: [] },
    { schemaVersion: 1, safeEvents: {} },
    { schemaVersion: 1, safeEvents: [null] },
    { schemaVersion: 1, safeEvents: [{ ...event(entered), privateValue: canary }] },
    { schemaVersion: 1, safeEvents: [{ safeErrorCode: entered, occurredAtEpoch: -1 }] },
    { schemaVersion: 1, safeEvents: [{ safeErrorCode: entered, occurredAtEpoch: "12" }] },
    { schemaVersion: 1, safeEvents: [event(`DRAFT_SAVE_${canary}`)] },
  ];
  for (const value of invalid) {
    const actual = androidDraftSaveReport([field(JSON.stringify(value))]);
    expect(actual).toMatchObject({ status: "SCHEMA_REFUSED", handler: "UNKNOWN", outcome: "UNKNOWN" }); noPrivateOutput(actual);
  }
  expect(androidDraftSaveReport([field(`{${canary}`)])).toMatchObject({ status: "SCHEMA_REFUSED" });
});

it("F-OBS report enforces existing text and event bounds", () => {
  expect(androidDraftSaveReport([field("")])).toMatchObject({ status: "UNAVAILABLE" });
  expect(androidDraftSaveReport([field(" ".repeat(65537))])).toMatchObject({ status: "UNAVAILABLE" });
  expect(project(Array.from({ length: 501 }, () => "VAULT_LOCKED"))).toMatchObject({ status: "SCHEMA_REFUSED" });
  expect(project(Array.from({ length: 500 }, () => "VAULT_LOCKED"))).toMatchObject({ status: "AVAILABLE_NO_EVENTS" });
});

it("F-OBS foreign password unidentified and duplicate fields are not read", () => {
  let reads = 0;
  const unreadable = (extra: Record<string, string>) => {
    const row = field("", extra);
    Object.defineProperty(row, "text", { get() { reads++; throw Error(canary); } });
    return row;
  };
  for (const row of [
    unreadable({ package: "foreign.app" }),
    unreadable({ password: "true" }),
    unreadable({ "resource-id": "unrelated-json", hint: canary }),
  ]) expect(androidDraftSaveReport([row])).toMatchObject({ status: "UNAVAILABLE", handler: "UNKNOWN" });
  expect(androidDraftSaveReport([unreadable({}), unreadable({})])).toMatchObject({ status: "UNAVAILABLE" });
  expect(reads).toBe(0);
});

it("F-OBS notice projection excludes editable foreign and unknown content", () => {
  const display = (text: string, extra: Record<string, string> = {}) => ({ package: app, class: "android.widget.TextView", text, ...extra });
  const actual = androidDraftNotice([
    display("Connect once and download current reference data before creating an offline draft.", { "resource-id": "native-app-notice" }),
    display("Enter a valid positive amount.", { package: "foreign.app" }),
    display("Choose an allowed draft type.", { class: "android.widget.EditText" }),
    display("Unlock the encrypted app workspace first.", { password: "true" }),
    display(canary), display("Enter a valid positive amount. extra"),
  ]);
  expect(actual).toEqual({ noticeElementObserved: true, exactKnownNotices: ["REFERENCE_REQUIRED"], absenceMeans: "NOT_OBSERVED_NOT_PROOF_OF_NOT_RENDERED" });
  noPrivateOutput(actual);
  expect(androidDraftNotice([])).toEqual({ noticeElementObserved: false, exactKnownNotices: [], absenceMeans: "NOT_OBSERVED_NOT_PROOF_OF_NOT_RENDERED" });
});

it("F-OBS finite Android state carries notice evidence without raw report content", () => {
  const actual = androidState([
    { package: app, class: "android.widget.TextView", text: "Workspace", clickable: "true", enabled: "true" },
    { package: app, class: "android.widget.TextView", text: "Enter a valid positive amount.", "resource-id": "native-app-notice" },
    field(JSON.stringify({ ...report([refused, entered]), ignoredMetadata: canary })),
  ]);
  expect(actual.controls.WORKSPACE.count).toBe(1);
  expect(actual.draftSaveNotice).toEqual({ noticeElementObserved: true, exactKnownNotices: ["VALIDATION_AMOUNT"], absenceMeans: "NOT_OBSERVED_NOT_PROOF_OF_NOT_RENDERED" });
  noPrivateOutput(actual);
});
