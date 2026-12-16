import { draftSaveEvents } from "../../src/draft-save-observation";
// Narrow projections for the existing native process/scenario evidence; no raw text escapes.
export const nativeScenarios = ["A-clean-launch", "B-invalid-pin", "C-local-vault-empty", "F-remote-reference-draft-refusal", "D-explicit-lock-and-os-background", "E-cold-restart-wrong-pin", "G-reset-cancel-confirm", "H-platform-accessibility-layout"] as const;
export const controlLabels = {
  UNLOCK: "Unlock app", WORKSPACE: "Workspace", SECURITY: "Security", LOCK: "Lock",
  RESET: "Reset app data", CANCEL: "Cancel", REMOTE: "No remote server configured",
  REFERENCE: "Download encrypted reference data", SAVE: "Save encrypted draft", ERASE: "Erase this app's local data",
} as const;
export const stateLabels = {
  LOCKED: "Welcome back", NO_REMOTE_PROFILE: "NO REMOTE SERVER CONFIGURED", VERSION: "App 0.1.0",
  WORKSPACE: "Workspace", RECENT_DRAFTS: "Recent drafts", EMPTY_QUEUE: "0 items",
  NO_REMOTE_BANNER: "No remote server is configured.", OFFLINE_BANNER: "You are offline.",
  ONLINE: "Network available", OFFLINE: "Offline", NO_REMOTE_CONTROL: "No remote server configured",
  REFERENCE_REFUSAL: "Connect once and download current reference data before creating an offline draft.",
  WRONG_PIN: "App PIN was not accepted.", RESET: "Reset app data",
} as const;
export function controlKey(label: string): string {
  return Object.entries(controlLabels).find(([, value]) => value === label)?.[0] ?? "UNKNOWN_CONTROL";
}
export function stateKey(label: string): string {
  return Object.entries(stateLabels).find(([, value]) => value === label)?.[0] ?? "UNKNOWN_STATE";
}
const bound = (value: number) => Math.max(0, Math.min(1000, Math.trunc(value)));
type UiNode = Record<string, string>;
// Fixed product labels only. Editable text is a value, never a field identity.
const androidInputCatalog = {
  DRAFT_PURPOSE: {id: "draft-purpose", name: "Student, vendor or purpose", hint: "Student, vendor or purpose e.g. April fee · NPS-1042", placeholder: "e.g. April fee · NPS-1042"},
  DRAFT_AMOUNT: {id: "draft-amount", name: "Amount (₹)", hint: "Amount (₹) 0.00", placeholder: "0.00"},
  RESET_CONFIRMATION: {id: "reset-confirmation", name: "Type ERASE LOCAL DRAFTS", hint: null, placeholder: null},
} as const;
export type AndroidInputKind = keyof typeof androidInputCatalog;
export type AndroidInputLabel = (typeof androidInputCatalog)[AndroidInputKind]["name"];
export function androidInputKey(label: string): AndroidInputKind|"UNKNOWN_INPUT" {
  return Object.entries(androidInputCatalog).find(([,field])=>field.name===label)?.[0] as AndroidInputKind|undefined ?? "UNKNOWN_INPUT";
}
function androidNamedInputRows(tree: readonly UiNode[]) {
  return tree.filter(n=>n.package==="com.nalandaps.erp" && n.class==="android.widget.EditText" && n.password!=="true");
}
function androidInputIdentities(node: UiNode): AndroidInputKind[] {
  // Genuine HTML ids are forwarded by Chromium as native view resource ids.
  // Keep exact product-owned ids; no package-prefix, suffix or typed-text fallback.
  // Chromium may expose the complete source-defined name+placeholder as one hint.
  // Do not join nodes, match substrings, or use typed text to identify a control.
  return (Object.keys(androidInputCatalog) as AndroidInputKind[]).filter(kind=>{
    const field=androidInputCatalog[kind];
    return node["resource-id"]===field.id || node["content-desc"]===field.name || node.hint===field.name || (field.hint!==null && node.hint===field.hint);
  });
}
// Legacy placeholders never select a field, but a different known field's
// placeholder contradicts an otherwise accepted name on the same node.
function androidInputConflictKinds(node: UiNode): AndroidInputKind[] {
  const accepted=androidInputIdentities(node);
  return (Object.keys(androidInputCatalog) as AndroidInputKind[]).filter(kind=>{
    const placeholder=androidInputCatalog[kind].placeholder;
    return accepted.includes(kind) || (placeholder!==null && (node["content-desc"]===placeholder || node.hint===placeholder));
  });
}
export function androidInputFields(tree: readonly UiNode[], kind: AndroidInputKind|"PIN"|"UNKNOWN_INPUT") {
  if(kind==="PIN")return tree.filter(n=>n.package==="com.nalandaps.erp" && n.class==="android.widget.EditText" && n.password==="true");
  if(kind==="UNKNOWN_INPUT")return [];
  const rows=androidNamedInputRows(tree).map(node=>({node,identities:androidInputIdentities(node)}));
  if(rows.some(row=>{const kinds=androidInputConflictKinds(row.node);return kinds.length>1 && kinds.includes(kind);}))return [];
  return rows.filter(row=>row.identities.length===1 && row.identities[0]===kind).map(row=>row.node);
}
// Channel presence and exact source-known resemblance are observations only.
// Editable text never enters androidInputIdentities or selector decisions.
function androidInputChannels(tree: readonly UiNode[]) {
  const rows=androidNamedInputRows(tree);
  const channel=(key:string)=>({attributes:bound(rows.filter(n=>Object.hasOwn(n,key)).length),nonempty:bound(rows.filter(n=>typeof n[key]==="string" && n[key].length>0).length)});
  return {fields:bound(rows.length),text:channel("text"),description:channel("content-desc"),hint:channel("hint"),resourceId:channel("resource-id")};
}
function androidInputMatches(tree: readonly UiNode[]) {
  const rows=androidNamedInputRows(tree);
  return Object.fromEntries((Object.keys(androidInputCatalog) as AndroidInputKind[]).map(kind=>{
    const field=androidInputCatalog[kind];
    const conflicts=rows.filter(n=>{const kinds=androidInputConflictKinds(n);return kinds.length>1 && kinds.includes(kind);}).length;
    const count=androidInputFields(tree,kind).length;
    const legacyPlaceholderOnly=field.placeholder===null?0:rows.filter(n=>androidInputIdentities(n).length===0 && (n["content-desc"]===field.placeholder || n.hint===field.placeholder)).length;
    const resourceIdMatches=rows.filter(n=>n["resource-id"]===field.id).length;
    const textResemblance=rows.filter(n=>n.text===field.name || (field.hint!==null && n.text===field.hint) || (field.placeholder!==null && n.text===field.placeholder)).length;
    return [kind,{matches:bound(count),category:conflicts>0?"CONFLICT":count===0?"NONE":count===1?"ONE":"MULTIPLE",conflicts:bound(conflicts),legacyPlaceholderOnly:bound(legacyPlaceholderOnly),textResemblance:bound(textResemblance),resourceIdMatches:bound(resourceIdMatches)}];
  }));
}

// Only source-defined display states escape. Absence of a known label is UNKNOWN,
// not a successful unlock or a diagnosis of the native vault operation.
function androidUnlockView(display: readonly UiNode[]) {
  const readable = display.filter(node => ["android.widget.TextView", "android.widget.Button", "android.view.View"].includes(node.class) && node.editable !== "true");
  const labels = readable.flatMap(node => [node.text, node["content-desc"]]).filter((value): value is string => typeof value === "string");
  const busyObserved = labels.includes("Unlocking…");
  const exactErrors = {
    VAULT_UNLOCK_CANCELLED: "CANCELLED",
    APP_UNLOCK_CLEANUP_FAILED: "CLEANUP_FAILED",
    "Native secret storage is unavailable.": "STORAGE_UNAVAILABLE",
    "Unlock failed.": "UNLOCK_FAILED_GENERIC",
    "Encrypted workspace key is unavailable.": "WORKSPACE_KEY_UNAVAILABLE",
    "App lock could not finish. Close the app and contact the owner before unlocking again.": "LOCK_FAILED",
  } as const;
  type ErrorCategory = typeof exactErrors[keyof typeof exactErrors] | "PIN_REJECTED" | "BACKOFF";
  const errors = new Set<ErrorCategory>();
  for (const label of labels) {
    for (const [message, category] of Object.entries(exactErrors)) if (label === message) errors.add(category);
    if (/^App PIN was not accepted\. [0-5] attempts remain before a timed lock\.$/.test(label)) errors.add("PIN_REJECTED");
    if (/^Too many failed attempts\. Try again in (?:0|[1-9][0-9]{0,5}) seconds\.$/.test(label)) errors.add("BACKOFF");
  }
  const observedErrorCategory = errors.size > 1 || (busyObserved && errors.size > 0) ? "AMBIGUOUS" : errors.size === 1 ? [...errors][0] : "UNKNOWN";
  return {busyObserved, observedErrorCategory};
}
// A queue count is one complete static label in the same fresh tree as its heading.
// Never join nodes, parse private text as a number, or expose the count itself.
export function androidQueueCount(tree: readonly UiNode[]): "UNKNOWN"|"ZERO"|"NONZERO"|"AMBIGUOUS" {
  const readable = tree.filter(n => n.package === "com.nalandaps.erp" && ["android.widget.TextView", "android.view.View"].includes(n.class) && n.editable !== "true" && n.password !== "true");
  const labels = readable.flatMap(n => [n.text, n["content-desc"]]).filter((value): value is string => typeof value === "string");
  if (!labels.includes("Recent drafts")) return "UNKNOWN";
  const counts = new Set(labels.filter(value => /^(?:0|[1-9][0-9]*) items$/.test(value)));
  return counts.size === 0 ? "UNKNOWN" : counts.size > 1 ? "AMBIGUOUS" : counts.has("0 items") ? "ZERO" : "NONZERO";
}

// No raw notice/report text leaves these exact-label and fixed-enum projections.
const draftNotices = {
  VALIDATION_TYPE: "Choose an allowed draft type.",
  VALIDATION_SUMMARY: "Enter a short summary between 3 and 120 characters.",
  VALIDATION_AMOUNT: "Enter a valid positive amount.",
  REFERENCE_REQUIRED: "Connect once and download current reference data before creating an offline draft.",
  VAULT_UNAVAILABLE: "Unlock the encrypted app workspace first.",
  LOCAL_SAVED: "Draft saved locally. It is not a receipt or server-posted transaction.",
} as const;
export function androidDraftNotice(tree: readonly UiNode[]) {
  const display=tree.filter(n=>n.package === "com.nalandaps.erp" && n.password !== "true" && n.class !== "android.widget.EditText");
  return {
    noticeElementObserved: display.some(n=>n["resource-id"] === "native-app-notice"),
    exactKnownNotices: Object.entries(draftNotices).filter(([,label])=>display.some(n=>n.text === label || n["content-desc"] === label)).map(([key])=>key),
    absenceMeans: "NOT_OBSERVED_NOT_PROOF_OF_NOT_RENDERED" as const,
  };
}
export function androidDraftSaveReport(tree: readonly UiNode[]) {
  const unknown={status:"UNAVAILABLE",handler:"UNKNOWN",outcome:"UNKNOWN",entered:0,outcomes:0} as {status:string;handler:string;outcome:string;entered:number;outcomes:number};
  const label="Opt-in diagnostic report (contains no draft payload)";
  const candidates=tree.filter(n=>n.package === "com.nalandaps.erp" && n.class === "android.widget.EditText" && n.password === "false" && (n["resource-id"] === "native-redacted-diagnostics" || n.hint === label || n["content-desc"] === label));
  if(candidates.length !== 1) return unknown;
  const raw=candidates[0].text;
  if(typeof raw !== "string" || raw.length === 0 || raw.length > 65536) return unknown;
  try {
    const report=JSON.parse(raw);
    if(report?.schemaVersion !== 1 || !Array.isArray(report.safeEvents) || report.safeEvents.length > 500) return {...unknown,status:"SCHEMA_REFUSED"};
    const observed: string[]=[];
    for(const row of report.safeEvents) {
      if(!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== 2 || !Object.hasOwn(row,"occurredAtEpoch") || !Object.hasOwn(row,"safeErrorCode") || !Number.isSafeInteger(row.occurredAtEpoch) || row.occurredAtEpoch < 0 || typeof row.safeErrorCode !== "string") return {...unknown,status:"SCHEMA_REFUSED"};
      if(row.safeErrorCode.startsWith("DRAFT_SAVE_")) {
        if(!(draftSaveEvents as readonly string[]).includes(row.safeErrorCode)) return {...unknown,status:"SCHEMA_REFUSED"};
        observed.push(row.safeErrorCode);
      }
    }
    const entered=observed.filter(code=>code === "DRAFT_SAVE_ENTERED").length,outcomes=observed.length-entered;
    // Existing Rust export orders by descending insertion sequence, not timestamp.
    if(observed.length === 2 && entered === 1 && outcomes === 1 && observed[1] === "DRAFT_SAVE_ENTERED") return {status:"COMPLETE",handler:"OBSERVED",outcome:observed[0],entered,outcomes};
    if(observed.length === 1 && entered === 1) return {status:"INCOMPLETE",handler:"OBSERVED",outcome:"UNKNOWN",entered,outcomes};
    if(observed.length === 0) return {...unknown,status:"AVAILABLE_NO_EVENTS",handler:"NOT_OBSERVED"};
    return {...unknown,status:"AMBIGUOUS",entered,outcomes};
  } catch { return {...unknown,status:"SCHEMA_REFUSED"}; }
}

export function androidState(tree: readonly UiNode[]) {
  const own = tree.filter(n => n.package === "com.nalandaps.erp");
  // Input text/content descriptions can contain credentials, even if they resemble a known label.
  const display = own.filter(n => n.class !== "android.widget.EditText" && n.password !== "true");
  const matches = (n: UiNode, label: string) => n.text === label || n["content-desc"] === label;
  const controls = Object.fromEntries(Object.entries(controlLabels).map(([key, label]) => {
    const rows = display.filter(n => matches(n, label));
    return [key, {count: bound(rows.length), actionable: bound(rows.filter(n => n.clickable === "true").length), enabled: bound(rows.filter(n => n.enabled === "true").length)}];
  }));
  const queueCount = androidQueueCount(tree);
  const states = Object.fromEntries(Object.entries(stateLabels).map(([key, label]) => [key, key === "EMPTY_QUEUE" ? queueCount === "ZERO" : display.some(n => n.text?.includes(label) || n["content-desc"]?.includes(label))]));
  const appUi={nodes:bound(own.length),webViews:bound(own.filter(n=>n.class==="android.webkit.WebView").length),editableFields:bound(own.filter(n=>n.class==="android.widget.EditText").length),focusedEditableFields:bound(own.filter(n=>n.class==="android.widget.EditText"&&n.focused==="true").length)};
  return {controls, states, appUi, queueCount, draftSaveNotice:androidDraftNotice(tree), inputMatches:androidInputMatches(tree), inputChannels:androidInputChannels(tree), unlockView:androidUnlockView(display), passwordFields: bound(own.filter(n => n.class === "android.widget.EditText" && n.password === "true").length), focusedPasswordFields: bound(own.filter(n => n.class === "android.widget.EditText" && n.password === "true" && n.focused === "true").length), network: states.ONLINE && !states.OFFLINE ? "ONLINE" : states.OFFLINE && !states.ONLINE ? "OFFLINE" : "UNKNOWN"};
}

const processCauses = new Set(["CHILD_STARTUP_FAILED", "CHILD_GROUP_UNRECONCILED", "CHILD_TIMEOUT", "CHILD_CANCELLED", "CHILD_OUTPUT_LIMIT", "CHILD_EXIT_FAILED", "PRIVATE_RETENTION_FAILED"]);
const assertionCauses = new Set(["ANDROID_INPUT_VALUE_NOT_CONFIRMED","ANDROID_CONTROL_HIT_UNKNOWN","ANDROID_CONTROL_CENTRE_COVERED","ANDROID_EMPTY_QUEUE_NOT_ZERO","ANDROID_TEXT_NOT_UNIQUE","ANDROID_TEXT_TARGET_INELIGIBLE","ANDROID_NATIVE_HINT_CAPTURE_REFUSED", "ANDROID_ACCESSIBILITY_TREE_INVALID", "ANDROID_UI_ACQUISITION_EXHAUSTED", "ANDROID_CONTROL_BOUNDS_INVALID", "ANDROID_CONTROL_NOT_VISIBLE", "ANDROID_CONTROL_NOT_UNIQUE", "ANDROID_CONTROL_DISABLED", "ANDROID_APP_WEBVIEW_MISSING", "ANDROID_INPUT_NOT_UNIQUE", "ANDROID_TEST_INPUT_INVALID", "ANDROID_ACTIVITY_LAUNCH_REFUSED", "ANDROID_LOCKED_CONTENT_LEAK", "ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY", "ANDROID_SOFTWARE_KEYBOARD_NOT_SHOWN", "ANDROID_ORIGINAL_SETTING_INVALID", "ANDROID_SETTING_RESTORE_FAILED"]);
export function androidCause(error: unknown): string {
  const message = error instanceof Error ? error.message.split(/\r?\n/,1)[0] : "";
  const setupCauses=new Set(["ANDROID_EXACT_EMULATOR_NOT_READY","ANDROID_EMULATOR_OWNERSHIP_REFUSED","ANDROID_BOOT_NOT_COMPLETED","ANDROID_RUNTIME_API_OR_ABI_REFUSED","ANDROID_PACKAGE_RUNTIME_MISMATCH","ANDROID_PACKAGE_ABI_SCOPE_REFUSED","ANDROID_PACKAGE_MANAGER_NOT_RESPONSIVE","ANDROID_EXISTING_APP_SANDBOX_REFUSED","ANDROID_INSTALL_ATTEMPT_LIMIT","ANDROID_INSTALL_FAILED","ANDROID_PACKAGE_ID_VERSION_OR_DEBUG_PROFILE_REFUSED"]);
  if (assertionCauses.has(message) || processCauses.has(message) || setupCauses.has(message)) return message;
  if (message === "QA_PROCESS_RETENTION_FAILED" || message === "NATIVE_PRIVATE_PROCESS_RETENTION_FAILED") return "PRIVATE_RETENTION_FAILED";
  if (message === "QA_PROCESS_UNAVAILABLE") return "CHILD_STARTUP_FAILED";
  if (message === "QA_PROCESS_CANCELLED") return "CHILD_CANCELLED";
  if (message === "QA_PROCESS_GROUP_UNRECONCILED") return "CHILD_GROUP_UNRECONCILED";
  if (message === "QA_PROCESS_FAILED_OR_CANCELLED") return "CHILD_EXECUTION_FAILED";
  return "ASSERTION_OR_OPERATION_UNKNOWN";
}
// Finite NodeJS.Signals catalog; an unrecognized signal never becomes free-form public text.
const signals = new Set(["SIGABRT","SIGALRM","SIGBUS","SIGCHLD","SIGCONT","SIGFPE","SIGHUP","SIGILL","SIGINT","SIGIO","SIGIOT","SIGKILL","SIGPIPE","SIGPOLL","SIGPROF","SIGPWR","SIGQUIT","SIGSEGV","SIGSTKFLT","SIGSTOP","SIGSYS","SIGTERM","SIGTRAP","SIGTSTP","SIGTTIN","SIGTTOU","SIGUNUSED","SIGURG","SIGUSR1","SIGUSR2","SIGVTALRM","SIGWINCH","SIGXCPU","SIGXFSZ","SIGBREAK","SIGLOST","SIGINFO"]);
export function processMetadata(r: {exit: number|null; signal: string|null; durationMs: number; timedOut: boolean; cancelled: boolean; startupFailed: boolean; outputLimit: boolean; terminationFailed: boolean; closed: boolean}) {
  const integer = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null;
  return {exit: r.exit === null ? null : integer(r.exit, 4294967295), signal: r.signal === null ? null : signals.has(r.signal) ? r.signal : "UNKNOWN", durationMs: integer(r.durationMs, 1_000_000_000), timedOut: r.timedOut === true, cancelled: r.cancelled === true, startupFailed: r.startupFailed === true, outputLimit: r.outputLimit === true, terminationFailed: r.terminationFailed === true, closed: r.closed === true};
}
export function childCause(r: Parameters<typeof processMetadata>[0]) {
  return r.startupFailed ? "CHILD_STARTUP_FAILED" : r.terminationFailed ? "CHILD_GROUP_UNRECONCILED" : r.timedOut ? "CHILD_TIMEOUT" : r.cancelled ? "CHILD_CANCELLED" : r.outputLimit ? "CHILD_OUTPUT_LIMIT" : r.exit !== 0 ? "CHILD_EXIT_FAILED" : null;
}
export const androidInstallCodes=["INSTALL_FAILED_INSUFFICIENT_STORAGE","INSTALL_FAILED_NO_MATCHING_ABIS","INSTALL_FAILED_OLDER_SDK","INSTALL_FAILED_TEST_ONLY","INSTALL_FAILED_INVALID_APK","INSTALL_FAILED_USER_RESTRICTED"] as const;
export function androidInstallProjection(stdout:Buffer,stderr:Buffer) {
  const modes=new Set<string>(),failures=new Set<typeof androidInstallCodes[number]>();let reportedSuccess=false;
  for(const stream of [stdout,stderr])for(const line of stream.toString("utf8").split(/\r?\n/)) {
    const mode=/^Performing (Streamed|Incremental|Push) Install$/.exec(line);
    if(mode)modes.add(mode[1].toUpperCase());
    if(line==="Success")reportedSuccess=true;
    for(const code of androidInstallCodes)if(new RegExp(`\\b${code}\\b`).test(line))failures.add(code);
  }
  // Only fixed operational markers escape. They do not prove package admission,
  // command success, upload completion, launch, or the cause of a later timeout.
  return {mode:modes.size===1?[...modes][0]:modes.size>1?"AMBIGUOUS":"UNKNOWN",reportedSuccess,knownFailureCodes:androidInstallCodes.filter(code=>failures.has(code))};
}

export const swiftSource = "apps/nalanda-cross-platform/tests/native/NativeJourney.swift";
export const appleProjectSource = "apps/nalanda-cross-platform/tests/native/NativeJourney.xcodeproj/project.pbxproj";
const appleInputCatalog = {
 SWIFT_SOURCE:{source:swiftSource,target:"NativeJourney",kind:"REPOSITORY_SOURCE",name:"NativeJourney.swift"},
 COMPILED_APP_EXECUTABLE:{source:appleProjectSource,target:"CompiledNalanda",kind:"OWNED_DERIVED_PRODUCT",name:"Nalanda School.app/Nalanda School"},
 COMPILED_APP_PLIST:{source:appleProjectSource,target:"CompiledNalanda",kind:"OWNED_DERIVED_PRODUCT",name:"Nalanda School.app/Info.plist"},
} as const;
export type AppleInputBinding = {absolutePath:string;identity:keyof typeof appleInputCatalog};
export type PublicSource = {absolutePath: string; relativePath: typeof swiftSource; lineCount: number; inputs?:readonly AppleInputBinding[]};
function appleMissingInput(message:string,source:PublicSource) {
 // Extract only this diagnostic's path, then require an exact source-validated input binding.
 // Unknown filenames, arbitrary target names and the rest of the compiler message never escape.
 const at=/^Build input file cannot be found: '([^'\r\n]+)'(?:\..*)?$/.exec(message);
 if(!at)return null;
 const matches=source.inputs?.filter(binding=>binding.absolutePath===at[1]&&Object.hasOwn(appleInputCatalog,binding.identity))??[];
 if(matches.length!==1)return null;
 const known=appleInputCatalog[matches[0].identity];
 const target=/\(in target '([^'\r\n]+)' from project '([^'\r\n]+)'\)$/.exec(message);
 if(!target||target[1]!==known.target||target[2]!=="NativeJourney")return null;
 return {identity:matches[0].identity,...known};
}
const copySteps = ["SOURCE", "DESTINATION", "DIRECTORY", "COPY"] as const;
type BuildStage = "UNKNOWN"|"SWIFT_COMPILE"|"SWIFT_MODULE"|"LINK"|"COPY_SCRIPT"|"PLIST"|"TARGET_VALIDATION"|"SIGNING"|"DESTINATION_OR_CONFIGURATION";
function buildStage(line: string, current: BuildStage): BuildStage {
  if (/^SwiftCompile\s/.test(line)) return "SWIFT_COMPILE";
  if (/^SwiftEmitModule\s/.test(line)) return "SWIFT_MODULE";
  if (/^Ld\s/.test(line)) return "LINK";
  if (/^PhaseScriptExecution\s/.test(line)) return "COPY_SCRIPT";
  if (/^ProcessInfoPlistFile\s/.test(line)) return "PLIST";
  if (/^Validate\s/.test(line)) return "TARGET_VALIDATION";
  if (/^CodeSign\s/.test(line)) return "SIGNING";
  if (/^xcodebuild: error:/.test(line)) return "DESTINATION_OR_CONFIGURATION";
  return current;
}
// These patterns classify reviewed diagnostic grammar. They NEVER substitute/scrub message text.
function compilerCategory(message: string): string {
  const knownSwift = {XCTContext:"XCTCONTEXT",XCTestCase:"XCTESTCASE",XCUIApplication:"XCUIAPPLICATION",XCUIElement:"XCUIELEMENT",XCUIDevice:"XCUIDEVICE",NSPredicate:"NSPREDICATE",StaticString:"STATICSTRING",UInt:"UINT",String:"STRING",Int:"INT"} as const;
  if (message === "no such module 'XCTest'") return "SWIFT_XCTEST_MODULE_UNAVAILABLE";
  for(const [symbol,code] of Object.entries(knownSwift))if(message===`cannot find '${symbol}' in scope` || message===`cannot find type '${symbol}' in scope`)return `SWIFT_${code}_SYMBOL_UNAVAILABLE`;
  if (/^no such module '[^'\r\n]+'$/.test(message)) return "SWIFT_MODULE_UNAVAILABLE";
  if (/^cannot find (?:type )?'[^'\r\n]+' in scope$/.test(message)) return "SWIFT_SYMBOL_UNAVAILABLE";
  if (/^(?:value of )?type '[^'\r\n]+' has no member '[^'\r\n]+'$/.test(message)) return "SWIFT_MEMBER_UNAVAILABLE";
  if (/^cannot convert value of type '[^'\r\n]+' to expected argument type '[^'\r\n]+'$/.test(message)) return "SWIFT_ARGUMENT_TYPE_MISMATCH";
  if (/^missing argument for parameter '[^'\r\n]+' in call$/.test(message)) return "SWIFT_ARGUMENT_MISSING";
  if (/^extra argument '[^'\r\n]+' in call$/.test(message)) return "SWIFT_ARGUMENT_EXTRA";
  if (/^ambiguous use of '[^'\r\n]+'$/.test(message)) return "SWIFT_OVERLOAD_AMBIGUOUS";
  if (message === "Command PhaseScriptExecution failed with a nonzero exit code") return "COPY_SCRIPT_NONZERO";
  if (/^Undefined symbols for architecture (?:arm64|x86_64):$/.test(message)) return "LINK_UNDEFINED_SYMBOLS";
  if (/^linker command failed with exit code [0-9]+ \(use -v to see invocation\)$/.test(message)) return "LINK_COMMAND_FAILED";
  if (/^Build input file cannot be found: /.test(message)) return "BUILD_INPUT_UNAVAILABLE";
  if (/^Multiple commands produce /.test(message)) return "DUPLICATE_BUILD_OUTPUT";
  if (/^Unable to find a destination matching the provided destination specifier:/.test(message)) return "DESTINATION_UNAVAILABLE";
  if (/^Cannot process Info\.plist at path .+ since this file does not exist$/.test(message)) return "PLIST_INPUT_UNAVAILABLE";
  if (message === "Cannot code sign because the target does not have an Info.plist file and one is not being generated automatically.") return "SIGNING_PLIST_UNAVAILABLE";
  return "UNKNOWN";
}
export function appleDeviceQuerySupport(stdout:Buffer,stderr:Buffer) {
  if(stdout.length+stderr.length>65_536)return false;
  return /Usage:\s*simctl\s+list\b[^\r\n]*(?:--json|-j)\b[^\r\n]*search term/i.test(stdout.toString("utf8")+"\n"+stderr.toString("utf8"));
}
export function appleCause(error: unknown) {
  const message=error instanceof Error?error.message.split(/\r?\n/,1)[0]:"";
  const known=new Set(["IOS_NUMERIC_VERSION_UNAVAILABLE","IOS_INVENTORY_SCHEMA_REFUSED","IOS_OWNED_STATE_UNVERIFIED","IOS_DEVICE_QUERY_SCOPE_REFUSED","IOS_DEVICE_QUERY_UNSUPPORTED","IOS_CREATED_TARGET_STATE_REFUSED","IOS_OWNED_BOOT_STATE_REFUSED","IOS_APPEARANCE_READ_UNAVAILABLE","IOS_APPEARANCE_READBACK_MISMATCH","IOS_PUBLIC_INPUT_SOURCE_BINDING_REFUSED","IOS_TEST_TARGET_PACKAGE_SUBSTITUTED","IOS_REQUIRED_SCENARIO_EVIDENCE_MISSING","IOS_FINAL_CAPTURE_READINESS_TIMEOUT","IOS_OWNED_TARGET_ID_INVALID","IOS_SIMULATOR_PACKAGE_METADATA_REFUSED","IOS_SIMULATOR_ARCHITECTURE_REFUSED","IOS_SUPPORTED_RUNTIME_OR_DEVICE_TYPE_UNAVAILABLE","NATIVE_PRIVATE_OUTPUT_WRITE_FAILED","NATIVE_PRIVATE_PROCESS_RETENTION_FAILED","QA_PROCESS_RETENTION_FAILED","NATIVE_PACKAGE_HASH_MISMATCH"]);
  if(known.has(message))return message;
  if(/^IOS_XCODE_STAGE_FAILED:(?:ios-build-ui-runner|ios-real-ui-journey|ios-dark-locked-layout)$/.test(message))return "IOS_XCODE_STAGE_FAILED";
  if(/^NATIVE_OPERATION_FAILED:IOS_(?:SDK_VERSION|DEVICE_QUERY_SUPPORT|CREATE_OWNED_TARGET|CREATED_READBACK|BOOT|BOOT_READINESS|TARGET_READBACK|THEME(?:_READ|_READBACK)?|DARK_THEME(?:_READ|_READBACK)?|FINAL_LOCKED_LAUNCH|FINAL_CAPTURE)$/.test(message))return "IOS_CHILD_OPERATION_FAILED";
  return "IOS_LOCAL_OPERATION_UNKNOWN";
}
export function appleStream(stream: Buffer, source: PublicSource) {
  let stage: BuildStage = "UNKNOWN";
  let first: {stage: BuildStage; category: string; location: {path: typeof swiftSource; line: number; column: number|null}|null;errorCode?:"XCODE_BUILD_INPUT_FILE_NOT_FOUND";input?:ReturnType<typeof appleMissingInput>}|null = null;
  const copy: {step: typeof copySteps[number]; status: "BEGIN"|"PASS"|"FAIL"}[] = [];
  for (const raw of stream.toString("utf8").split(/\r?\n/)) {
    stage = buildStage(raw, stage);
    const marker = /^NALANDA_NATIVE_COPY:(BEGIN|PASS|FAIL):(SOURCE|DESTINATION|DIRECTORY|COPY)$/.exec(raw);
    if (marker) {
      if (copy.length < 12) copy.push({step: marker[2] as typeof copySteps[number], status: marker[1] as "BEGIN"|"PASS"|"FAIL"});
      if (marker[1] === "FAIL" && !first) first = {stage: "COPY_SCRIPT", category: `COPY_${marker[2]}_FAILED`, location: null};
      continue;
    }
    const at = /^(.+?):([0-9]+):(?:([0-9]+):)?\s*(?:fatal )?error:\s*(.*)$/.exec(raw);
    const generic = /^(?:xcodebuild: |ld: |clang: |<unknown>:0: )?(?:fatal )?error:\s*(.*)$/.exec(raw);
    const link = /^Undefined symbols for architecture (?:arm64|x86_64):$/.test(raw);
    const script = raw === "Command PhaseScriptExecution failed with a nonzero exit code";
    if (!first && (at || generic || link || script)) {
      let location: {path: typeof swiftSource; line: number; column: number|null}|null = null;
      if (at && source.relativePath === swiftSource && at[1] === source.absolutePath && Number.isSafeInteger(source.lineCount) && source.lineCount > 0 && Number(at[2]) >= 1 && Number(at[2]) <= source.lineCount) {
        const column = at[3] && Number.isSafeInteger(Number(at[3])) && Number(at[3]) >= 1 && Number(at[3]) <= 10000 ? Number(at[3]) : null;
        location = {path: swiftSource, line: Number(at[2]), column};
      }
      const message=at?.[4]??generic?.[1]??raw,category=compilerCategory(message);
      first = {stage, category, location,...(category==="BUILD_INPUT_UNAVAILABLE"?{errorCode:"XCODE_BUILD_INPUT_FILE_NOT_FOUND" as const,input:appleMissingInput(message,source)}:{})};
    }
  }
  return {firstDiagnostic: first, copy};
}
export function appleBuild(stdout: Buffer, stderr: Buffer, source: PublicSource) {
  const out = appleStream(stdout, source), err = appleStream(stderr, source);
  return {ordering: out.firstDiagnostic && err.firstDiagnostic ? "PER_STREAM_ONLY" : "SINGLE_STREAM_OR_NONE", stdout: out, stderr: err};
}

// Constant markers can preserve partial execution, but never replace the XCTest process verdict.
export function appleScenarioMarkers(stdout: Buffer, stderr: Buffer, processPassed: boolean) {
  const parse = (stream: Buffer) => stream.toString("utf8").split(/\r?\n/).filter(line => /^NALANDA_NATIVE_SCENARIO:/.test(line));
  const out = parse(stdout), err = parse(stderr);
  if (out.length && err.length) return {status: "UNAVAILABLE_CROSS_STREAM_ORDER", scenarios: []};
  const lines = out.length ? out : err;
  if (lines.length > nativeScenarios.length * 2) return {status: "INVALID_PROTOCOL", scenarios: []};
  const rows: {scenario: typeof nativeScenarios[number]; assertion: "PASS"|"NOT_COMPLETED"}[] = [];
  let next = 0, active = false;
  for (const line of lines) {
    const id = nativeScenarios[next];
    if (!id) return {status: "INVALID_PROTOCOL", scenarios: []};
    if (!active && line === `NALANDA_NATIVE_SCENARIO:BEGIN:${id}`) active = true;
    else if (active && line === `NALANDA_NATIVE_SCENARIO:PASS:${id}`) {rows.push({scenario: id, assertion: "PASS"}); active = false; next++;}
    else return {status: "INVALID_PROTOCOL", scenarios: []};
  }
  if (active) rows.push({scenario: nativeScenarios[next], assertion: "NOT_COMPLETED"});
  if (processPassed && (active || next !== nativeScenarios.length)) return {status: "MISSING_REQUIRED_MARKERS", scenarios: rows};
  return {status: lines.length ? "OBSERVED" : "UNAVAILABLE", scenarios: rows};
}
// Finite observations from the existing bounded child buffers. These are NOT a
// process verdict or a cause replacement, and never expose raw messages/paths.
export function appleJourneyDiagnostic(stdout:Buffer,stderr:Buffer,source:PublicSource,processPassed:boolean) {
  type Diagnostic={category:string;context:"A-clean-launch"|"UNKNOWN";state:"LOCKED"|"NO_REMOTE_PROFILE"|"VERSION"|"UNKNOWN";sourceBound:boolean};
  const empty=(status:string)=>({stage:"ios-real-ui-journey" as const,status,ordering:"SINGLE_STREAM_OR_NONE",scenarioObservation:"UNKNOWN",lastCleanLaunchStep:"UNKNOWN" as const,welcomeWaitResult:"UNKNOWN" as const,welcomeIssueType:"UNKNOWN" as const,welcomeReturnEvidence:"UNKNOWN" as const,sourceAssertionPresence:"UNKNOWN" as const,protocolStatus:"NOT_EVALUATED",stdout:{firstKnownDiagnostic:null as Diagnostic|null},stderr:{firstKnownDiagnostic:null as Diagnostic|null}});
  if(processPassed)return empty("NOT_APPLICABLE_PROCESS_PASSED");
  if(stdout.length+stderr.length>64*1024*1024)return empty("UNAVAILABLE_OUTPUT_LIMIT");
  if(source.relativePath!==swiftSource || !Number.isSafeInteger(source.lineCount) || source.lineCount<1 || source.lineCount>10000 || !/^(?:\/|[A-Za-z]:[\\/])/.test(source.absolutePath) || /[\r\n]/.test(source.absolutePath))return empty("UNKNOWN_SOURCE_BINDING");
  const protocol=appleScenarioMarkers(stdout,stderr,false);
  const protocolGood=protocol.status==="OBSERVED";
  const expectedStates={LOCKED:"Welcome back",NO_REMOTE_PROFILE:"NO REMOTE SERVER CONFIGURED",VERSION:"App 0.1.0"} as const;
  const domains={XCTestErrorDomain:"FRAMEWORK_XCTEST_ERROR",IDELaunchErrorDomain:"FRAMEWORK_IDE_LAUNCH_ERROR",FBSOpenApplicationServiceErrorDomain:"FRAMEWORK_OPEN_APPLICATION_ERROR",RBSRequestErrorDomain:"FRAMEWORK_RUNNINGBOARD_ERROR"} as const;
  const scenarioObservation=protocolGood?protocol.scenarios.find(row=>row.assertion==="NOT_COMPLETED")?.scenario??"UNKNOWN":"UNKNOWN";
  const frameworkLine=(raw:string)=>raw.replace(/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}(?:[+-][0-9]{4})? xcodebuild\[[0-9]+:[0-9]+\] /,"");
  const failedCase=/^Test Case '-\[NativeJourney\.NativeJourney testNoRemoteJourney\]' failed \([0-9]+(?:\.[0-9]+)? seconds\)\.$/;
  // Entry markers give a lower bound only. Require a single ordered prefix
  // between A BEGIN and the same stream's XCTest failure, never a verdict.
  const steps=["LAUNCH","WELCOME","ABSENCE","PROFILE","VERSION"] as const;
  let count=0,invalid=false,closed=false;
  // A returned Boolean is independent of the first framework message and case verdict.
  const welcome={value:"UNKNOWN" as "UNKNOWN"|"FOUND"|"NOT_FOUND",invalid:false,lockedFailure:false,laterFailure:false};
  // A hint from the test callback is neither a returned Boolean nor the child verdict.
  type WelcomeIssue="ASSERTION"|"SYSTEM"|"THROWN_ERROR"|"UNCAUGHT_EXCEPTION"|"UNKNOWN";
  const issue:{kind:WelcomeIssue;invalid:boolean}={kind:"UNKNOWN",invalid:false};
  const sourceMessage=(raw:string)=>{
    const at=/^(.+?):([0-9]+):(?:[0-9]+:)?\s*error:\s*-\[NativeJourney\.NativeJourney testNoRemoteJourney\] : (.*)$/.exec(raw);
    return at && at[1]===source.absolutePath && Number(at[2])>=1 && Number(at[2])<=source.lineCount?at[3]:null;
  };
  const statePrefix="XCTAssertTrue failed - Expected native state: ";
  const parse=(stream:Buffer)=>{
    const lines=stream.toString("utf8").split(/\r?\n/);
    if(scenarioObservation==="A-clean-launch"){
      let active=false,began=false,started=false;
      for(const line of lines){
        if(line==="NALANDA_NATIVE_SCENARIO:BEGIN:A-clean-launch"){active=true;began=true;}
        // Only an optional same-stream case start may precede this one failed case.
        if(line.includes("Test Case '") && !failedCase.test(frameworkLine(line))){
          if(!began && !started && frameworkLine(line)==="Test Case '-[NativeJourney.NativeJourney testNoRemoteJourney]' started.")started=true;
          else issue.invalid=true;
        }
        if(line.includes("NALANDA_NATIVE_A_WELCOME_ISSUE")){
          if(!active || closed || count!==2 || issue.kind!=="UNKNOWN")issue.invalid=true;
          else switch(line){
            case "NALANDA_NATIVE_A_WELCOME_ISSUE:ASSERTION":issue.kind="ASSERTION";break;
            case "NALANDA_NATIVE_A_WELCOME_ISSUE:SYSTEM":issue.kind="SYSTEM";break;
            case "NALANDA_NATIVE_A_WELCOME_ISSUE:THROWN_ERROR":issue.kind="THROWN_ERROR";break;
            case "NALANDA_NATIVE_A_WELCOME_ISSUE:UNCAUGHT_EXCEPTION":issue.kind="UNCAUGHT_EXCEPTION";break;
            default:issue.invalid=true;
          }
        }
        // A contradictory source assertion can be masked by the first framework message.
        // Either stream may veto a result. Only one ordered stream can supply it.
        if(line.includes(statePrefix)){
          const message=sourceMessage(line);
          if(message===statePrefix+expectedStates.LOCKED)welcome.lockedFailure=true;
          if(message===statePrefix+expectedStates.NO_REMOTE_PROFILE || message===statePrefix+expectedStates.VERSION)welcome.laterFailure=true;
        }
        if(line.includes("NALANDA_NATIVE_A_WELCOME_RETURN")){
          if(!active || count!==2 || welcome.value!=="UNKNOWN")welcome.invalid=true;
          else if(line==="NALANDA_NATIVE_A_WELCOME_RETURN:FOUND")welcome.value="FOUND";
          else if(line==="NALANDA_NATIVE_A_WELCOME_RETURN:NOT_FOUND")welcome.value="NOT_FOUND";
          else welcome.invalid=true;
        }
        if(line.startsWith("NALANDA_NATIVE_A_STEP:")){
          if(!active || count>=steps.length || line!=="NALANDA_NATIVE_A_STEP:"+steps[count])invalid=true;
          else count++;
        }
        if(line.includes("testNoRemoteJourney]' failed") && failedCase.test(frameworkLine(line))){
          if(!active)invalid=true;
          closed=true; active=false;
        }
      }
      if(started && !began)issue.invalid=true;
    }
    let activeA=false;
    for(const raw of lines) {
      if(raw.startsWith("NALANDA_NATIVE_SCENARIO:")){activeA=protocolGood && raw==="NALANDA_NATIVE_SCENARIO:BEGIN:A-clean-launch";continue;}
      const context=activeA?"A-clean-launch" as const:"UNKNOWN" as const;
      const record=(category:string,state:Diagnostic["state"]="UNKNOWN",sourceBound=false):Diagnostic=>({category,context,state,sourceBound});
      const message=sourceMessage(raw);
      if(message!==null) {
        if(activeA)for(const [state,label] of Object.entries(expectedStates))if(message==="XCTAssertTrue failed - Expected native state: "+label)return {firstKnownDiagnostic:record("XCTEST_EXPECTED_STATE_NOT_FOUND",state as Diagnostic["state"],true)};
        if(/^XCTAssertTrue failed(?: - [^\r\n]*)?$/.test(message))return {firstKnownDiagnostic:record("XCTEST_ASSERT_TRUE", "UNKNOWN",true)};
        if(/^XCTAssertFalse failed(?: - [^\r\n]*)?$/.test(message))return {firstKnownDiagnostic:record("XCTEST_ASSERT_FALSE","UNKNOWN",true)};
        if(/^Failed to launch com\.nalandaps\.erp(?:: [^\r\n]*)?$/.test(message))return {firstKnownDiagnostic:record("XCUI_APP_LAUNCH_MARKER","UNKNOWN",true)};
        if(/^Failed to get matching snapshot(?:: [^\r\n]*)?$/.test(message))return {firstKnownDiagnostic:record("XCUI_SNAPSHOT_MARKER","UNKNOWN",true)};
      }
      // Only a fixed framework prefix/target/domain escapes as an enum. Payloads,
      // numeric codes, timestamps, process IDs and UserInfo are discarded whole.
      const framework=frameworkLine(raw);
      const domain=/^Error Domain=(XCTestErrorDomain|IDELaunchErrorDomain|FBSOpenApplicationServiceErrorDomain|RBSRequestErrorDomain) Code=-?[0-9]{1,6}(?: [^\r\n]*)?$/.exec(framework);
      if(domain)return {firstKnownDiagnostic:record(domains[domain[1] as keyof typeof domains])};
      if(/^(?:xcodebuild: error: |UI Testing Failure: )Failed to launch com\.nalandaps\.erp(?:: [^\r\n]*)?$/.test(framework))return {firstKnownDiagnostic:record("FRAMEWORK_APP_LAUNCH_MARKER")};
      if(failedCase.test(framework))return {firstKnownDiagnostic:record("XCTEST_CASE_FAILED_MARKER")};
    }
    return {firstKnownDiagnostic:null as Diagnostic|null};
  };
  const out=parse(stdout),err=parse(stderr);
  const lastCleanLaunchStep=closed && !invalid && count>0 ? steps[count-1]??"UNKNOWN" : "UNKNOWN";
  const contradiction=welcome.value==="NOT_FOUND" && (count!==2 || welcome.laterFailure) ||
    welcome.value==="FOUND" && welcome.lockedFailure;
  const welcomeWaitResult=closed && !invalid && !welcome.invalid && !contradiction ? welcome.value : "UNKNOWN";
  // Report only a bound, incomplete A with an ordered Welcome entry and case end.
  // Presence describes exact source messages in either stream, never their order or the wait result.
  const eligible=scenarioObservation==="A-clean-launch" && closed && !invalid && count>=2;
  const welcomeReturnEvidence=!eligible ? "UNKNOWN" :
    welcome.invalid ? "REJECTED" : contradiction ? "CONTRADICTORY" :
    welcome.value==="UNKNOWN" ? "NO_RETURN_MARKER" : "ACCEPTED";
  const sourceAssertionPresence=!eligible ? "UNKNOWN" :
    welcome.lockedFailure ? (welcome.laterFailure ? "BOTH" : "LOCKED_ONLY") :
    welcome.laterFailure ? "LATER_ONLY" : "NONE_OBSERVED";
  const welcomeIssueType=eligible && count===2 && !issue.invalid &&
    welcomeReturnEvidence==="NO_RETURN_MARKER" && sourceAssertionPresence==="NONE_OBSERVED" ? issue.kind : "UNKNOWN";
  return {stage:"ios-real-ui-journey" as const,status:out.firstKnownDiagnostic||err.firstKnownDiagnostic?"OBSERVED_FIXED_MARKER":"UNKNOWN",ordering:out.firstKnownDiagnostic&&err.firstKnownDiagnostic?"PER_STREAM_ONLY":"SINGLE_STREAM_OR_NONE",scenarioObservation,lastCleanLaunchStep,welcomeWaitResult,welcomeIssueType,welcomeReturnEvidence,sourceAssertionPresence,protocolStatus:protocol.status,stdout:out,stderr:err};
}
export function nativeIdentity(input: {source: string; tree: string; packageHash: string; run: string|undefined; attempt: string|undefined}) {
  const sha = (v: string, n: number) => new RegExp(`^[a-f0-9]{${n}}$`).test(v) ? v : null;
  const number = (v: string|undefined) => v && /^[1-9][0-9]{0,15}$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null;
  return {source: sha(input.source, 40), tree: sha(input.tree, 40), packageHash: sha(input.packageHash, 64), run: number(input.run), attempt: number(input.attempt)};
}
export function nativeVersions(toolVersion: string, xcodeVersion = "", runtimeVersion = "") {
  const numeric = (value: string|undefined) => value && /^[0-9]{1,4}(?:\.[0-9]{1,4}){0,3}$/.test(value) ? value : null;
  return {adb: numeric(/^Android Debug Bridge version ([0-9.]+)$/m.exec(toolVersion)?.[1]), xcode: numeric(/^Xcode ([0-9.]+)$/m.exec(xcodeVersion)?.[1]), iosRuntime: numeric(runtimeVersion), application: "0.1.0"};
}
