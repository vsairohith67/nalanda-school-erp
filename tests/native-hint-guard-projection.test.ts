// Pure request-bound protocol/helper controls. Every process port is a strict fake.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Android } from "@/apps/nalanda-cross-platform/tests/native/android";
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
  const expected = ["NONCE", "AUTOMATION", "SERVICE_INFO", "SERVICE_CONFIGURATION", "IDLE_READINESS", "ROOT_OWNERSHIP", "WINDOW_OWNERSHIP", "DISPLAY_REGION", "ROOT_VISIBILITY", "NODE_TREE", "SERIALIZATION", "REQUEST_MODE", "ROOT_LOOKUP", "ROOT_MISSING", "ROOT_PACKAGE_LOOKUP", "ROOT_PACKAGE_MISSING", "ROOT_PACKAGE_COMPARISON", "ROOT_PACKAGE_MISMATCH", "IME_WINDOWS", "IME_WINDOW_SCOPE", "IME_APP_AUTHORITY", "IME_OTHER_WINDOW", "IME_AMBIGUOUS", "TREE_WINDOW_LIST", "TREE_WINDOW_SCOPE", "TREE_WINDOW_FOCUS", "TREE_WINDOW_MISSING", "TREE_WINDOW_REFRESH", "TREE_SIGNAL_MISSING", "TREE_SIGNAL_CONFLICT", "TREE_SIGNAL_MISMATCH"];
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

// Test ports below generate only synthetic frames. The production helper owns the decision.
const imeWire = "NPS_NATIVE_DRAFT_IME_V1";
function imeFrame(request: string, result = "INTERACTIVE_IME") {
  return [
    `INSTRUMENTATION_RESULT: nps_protocol=${imeWire}`,
    `INSTRUMENTATION_RESULT: nps_nonce=${request}`,
    "INSTRUMENTATION_RESULT: nps_status=PASS",
    `INSTRUMENTATION_RESULT: nps_ime=${result}`,
    "INSTRUMENTATION_CODE: -1", "",
  ].join("\n");
}
function imeReader(options: {
  frame?: (request:string)=>string; tree?: ()=>string;
  fault?: "HOST"|"IDENTITY"|"PROCESS"|"AFTER_PROCESS";
} = {}) {
  const events:string[]=[], requests:string[]=[];
  let final=false;
  const run=vi.fn(async(args:string[],stage?:string,strict?:boolean)=>{
    if (args[2]==="instrument") {
      const request=args[7];
      expect(request).toMatch(/^[a-f0-9]{32}$/);
      const prefix=["shell","am","instrument","-w","-r","-e","nonce",request];
      const ime=args[8]==="-e";
      expect(args).toEqual([...prefix,...(ime?["-e","nps_request",imeWire]:[]),hintReaderComponent]);
      expect(stage).toBeUndefined();
      if(ime)expect(strict).toBe(true);
      requests.push(request);
      events.push(ime?"metadata":"tree");
      return ime?(options.frame??imeFrame)(request):passFrame(options.tree?.()??xml,request);
    }
    const command=args.join(" ");
    if(command===`shell pm path ${hintReaderPackage}`)return options.fault==="IDENTITY"?canary:`package:${apkPath}`;
    if(command===`shell sha256sum ${apkPath}`)return `${artifactHash}  ${apkPath}`;
    if(command===`shell am force-stop ${hintReaderPackage}`)return "";
    if(command==="shell ps -A -o NAME"){
      expect(strict).toBe(true);events.push("ps");final=true;
      return "NAME\n"+(options.fault==="PROCESS"?hintReaderPackage:"synthetic.other")+"\n";
    }
    throw Error("UNEXPECTED_IME_HELPER_COMMAND");
  });
  const reader=new AndroidHintReader(run,()=>options.fault!=="HOST"&&!(final&&options.fault==="AFTER_PROCESS"),{apk:"UNUSED_FAKE",sha256:artifactHash});
  Object.assign(reader.state,{absent:true,installed:true,hashVerified:true,installAttempts:1,captures:1,remote:"SETTLED"});
  return {reader,run,requests,events,arm:(next:typeof options)=>{ options=next;final=false; }};
}
// Enter F through the real host order. Arm faults only after the prefix has settled.
async function draftImeReader(options:Parameters<typeof imeReader>[0]={}){
  const f=imeReader();
  await f.reader.imeAfterText("B_SHORT");await f.reader.capture();
  await f.reader.imeAfterText("C_UNLOCK");await f.reader.capture();
  expect(f.events).toEqual(["metadata","ps","tree","ps","metadata","ps","tree","ps"]);
  expect(new Set(f.requests).size).toBe(4);expect(f.reader.state.captures).toBe(3);
  f.arm(options);f.events.length=0;f.requests.length=0;f.run.mockClear();
  return f;
}
function imePrivateFree(f:ReturnType<typeof imeReader>){
  for(const raw of [canary,apkPath,"<hierarchy",hintReaderPackage,"nps_payload","Synthetic purpose",...f.requests]){
    expect(JSON.stringify(f.reader.state)).not.toContain(raw);
  }
}
it.each(["INTERACTIVE_IME","WITHHOLD_BACK"] as const)("F-IME binds %s to settled metadata between the two real tree decodes",async decision=>{
  let typed=false;
  const f=await draftImeReader({
    frame:request=>imeFrame(request,decision),
    tree:()=>xml.replace("android.widget.TextView","android.widget.EditText").replace('resource-id=""','resource-id="draft-purpose"')
      .replace('hint=""','hint="Student, vendor or purpose"').replace("SYNTHETIC_DISPLAY",typed?"Synthetic purpose":""),
  });
  const initial=f.reader.state.captures;
  const a=new Android("synthetic-adb","emulator-5580",process.cwd());
  a.captureTreeUsing(()=>f.reader.capture(),field=>f.reader.imeAfterText(field));
  a.run=async args=>{
    expect(args.slice(0,2)).toEqual(["shell","input"]);
    f.events.push(args[2]==="keyevent"?args[3]:args[2]);
    if(args[2]==="text")typed=true;
    return "";
  };
  await a.confirmedDraftInput("Synthetic purpose","Student, vendor or purpose");
  expect(f.events).toEqual(["tree","ps","tap","text","metadata","ps",...(decision==="INTERACTIVE_IME"?["KEYCODE_BACK"]:[]),"tree","ps"]);
  expect(new Set(f.requests).size).toBe(3);
  expect(f.reader.state).toMatchObject({captures:initial+2,remote:"SETTLED"});
  expect(f.reader.state.captureFailure).toBeUndefined();imePrivateFree(f);
},5000);
it("F-IME rejects stale mixed malformed and payload-bearing metadata without retry",async()=>{
  const bad=[
    (n:string)=>imeFrame(n===nonce?"1".repeat(32):nonce),
    (n:string)=>imeFrame(n,canary),
    (n:string)=>passFrame(xml,n),
    (n:string)=>imeFrame(n).replace(imeWire,"NPS_NATIVE_HINT_TREE_V1"),
    (n:string)=>imeFrame(n).replace("nps_status=PASS","nps_status=REFUSED"),
    (n:string)=>imeFrame(n).replace("INSTRUMENTATION_CODE: -1","INSTRUMENTATION_CODE: 0"),
    (n:string)=>imeFrame(n).replace("INSTRUMENTATION_CODE: -1",""),
    (n:string)=>imeFrame(n).replace("INSTRUMENTATION_CODE: -1","INSTRUMENTATION_RESULT: nps_ime=WITHHOLD_BACK\nINSTRUMENTATION_CODE: -1"),
    (n:string)=>imeFrame(n)+"INSTRUMENTATION_CODE: -1\n",
    (n:string)=>imeFrame(n)+"INSTRUMENTATION_RESULT: nps_payload="+canary,
    (n:string)=>"INSTRUMENTATION_RESULT: nps_title="+canary+"\n"+imeFrame(n),
    (n:string)=>imeFrame(n)+"\n".repeat(1025),
  ];
  for(const frame of bad){
    const f=await draftImeReader({frame});
    await expect(f.reader.imeAfterText("DRAFT_PURPOSE")).rejects.toThrow(refusal);
    expect(f.reader.state.captureFailure).toEqual({stage:"BUNDLE",guard:"FINAL_FRAME"});
    expect(f.reader.state.remote).toBe("UNKNOWN");expect(f.reader.state.captures).toBe(3);
    expect(f.events).toEqual(["metadata"]);expect(f.run).toHaveBeenCalledTimes(1);imePrivateFree(f);
  }
  expect(()=>parseHintBundle(imeFrame(nonce),nonce)).toThrow(refusal);
},5000);
it("F-IME retains root and window refusals without claiming input or a disclosive result",async()=>{
  for(const tag of ["ROOT_LOOKUP","ROOT_MISSING","ROOT_PACKAGE_LOOKUP","ROOT_PACKAGE_MISSING","ROOT_PACKAGE_COMPARISON","ROOT_PACKAGE_MISMATCH","WINDOW_OWNERSHIP","ROOT_VISIBILITY","IME_WINDOWS","IME_WINDOW_SCOPE","IME_APP_AUTHORITY","IME_OTHER_WINDOW","IME_AMBIGUOUS"]) {
    const f=await draftImeReader({frame:n=>refusedFrame(tag,n).replace("NPS_NATIVE_HINT_TREE_V1",imeWire)});
    await expect(f.reader.imeAfterText("DRAFT_PURPOSE")).rejects.toThrow(refusal);
    expect(f.reader.state.captureFailure).toEqual({stage:"INSTRUMENTATION",guard:"NATIVE_REFUSAL",nativeGuard:tag});
    expect(f.events).toEqual(["metadata"]);expect(f.reader.state.remote).toBe("UNKNOWN");imePrivateFree(f);
  }
},5000);
it.each(["HOST","IDENTITY","PROCESS","AFTER_PROCESS"] as const)("F-IME withholds authority on %s settlement refusal",async fault=>{
  const f=await draftImeReader({fault});
  await expect(f.reader.imeAfterText("DRAFT_PURPOSE")).rejects.toThrow(refusal);
  expect(f.requests).toHaveLength(fault==="HOST"?0:1);
  const guard={HOST:"ADMISSION",IDENTITY:"INSTALLED_IDENTITY",PROCESS:"PROCESS_ABSENCE",AFTER_PROCESS:"HOST_SETTLEMENT"}[fault];
  expect(f.reader.state.captureFailure).toMatchObject({guard});expect(f.reader.state.captures).toBe(3);imePrivateFree(f);
},5000);
it("F-IME propagates the original primary process error with no fallback",async()=>{
  const error=Error("QA_PROCESS_RETENTION_FAILED"),f=await draftImeReader({frame:()=>{throw error;}});
  await expect(f.reader.imeAfterText("DRAFT_PURPOSE")).rejects.toBe(error);
  expect(f.reader.state.captureFailure).toEqual({stage:"INSTRUMENTATION",guard:"INSTRUMENTATION_OPERATION"});
  expect(f.events).toEqual(["metadata"]);imePrivateFree(f);
},5000);
it("F-IME shares the invocation ceiling without charging metadata as a successful tree",async()=>{
  const f=await draftImeReader();f.reader.state.captures=996; // Two settled prefix decisions and two remaining shared slots.
  await expect(f.reader.imeAfterText("DRAFT_PURPOSE")).resolves.toBe("INTERACTIVE_IME");
  await expect(f.reader.capture()).resolves.toBe(xml);
  await expect(f.reader.imeAfterText("DRAFT_AMOUNT")).rejects.toThrow(refusal);
  await expect(f.reader.capture()).rejects.toThrow(refusal);
  expect(f.reader.state.captures).toBe(997);expect(f.requests).toHaveLength(2);imePrivateFree(f);
},5000);
it("F-IME requires ordered requests separated by new verified trees and never reuses a result",async()=>{
  const first=await draftImeReader();
  await expect(first.reader.imeAfterText("DRAFT_AMOUNT")).rejects.toThrow(refusal);
  expect(first.run).not.toHaveBeenCalled();
  const consecutive=await draftImeReader();
  await consecutive.reader.imeAfterText("DRAFT_PURPOSE");
  await expect(consecutive.reader.imeAfterText("DRAFT_AMOUNT")).rejects.toThrow(refusal);
  expect(consecutive.requests).toHaveLength(1);
  const f=await draftImeReader({frame:n=>imeFrame(n,"WITHHOLD_BACK")});
  await expect(f.reader.imeAfterText("DRAFT_PURPOSE")).resolves.toBe("WITHHOLD_BACK");
  await f.reader.capture();
  await expect(f.reader.imeAfterText("DRAFT_AMOUNT")).resolves.toBe("WITHHOLD_BACK");
  await f.reader.capture();
  await expect(f.reader.imeAfterText("DRAFT_AMOUNT")).rejects.toThrow(refusal);
  expect(f.requests).toHaveLength(4);expect(new Set(f.requests).size).toBe(4);imePrivateFree(f);
},5000);
it("F-IME Java source restricts the probe to the unique current app and touchable IME metadata",()=>{
  const java=readFileSync("apps/nalanda-cross-platform/tests/native/android-hint-reader/SnapshotInstrumentation.java","utf8");
  const method=java.slice(java.indexOf("private String draftIme("),java.indexOf("private void node("));
  expect(method.match(/\.getWindows\(\)/g)).toHaveLength(1);
  expect(method.match(/\.getRoot\(/g)).toHaveLength(1);
  for(const check of ["row.getDisplayId() == Display.DEFAULT_DISPLAY","seen.add(row.getId())","row.getLayer() < previousLayer","row.getRegionInScreen(visible)","Region.Op.DIFFERENCE",
    "app == null && row.isActive() && row.isFocused() && !visible.isEmpty()","!row.isActive() && !row.isFocused()","ime == null && !visible.isEmpty()","ime.getLayer() > app.getLayer()",
    "candidate = app.getRoot(0)","requireProductRoot(candidate)","candidate.getWindowId() == app.getId()","candidate.isVisibleToUser()",'return ime == null ? "WITHHOLD_BACK" : "INTERACTIVE_IME"']){
    expect(method).toContain(check);
  }
  expect(method).not.toMatch(/getTitle|getChild|getText|getHintText|getContentDescription|getRootInActiveWindow|putString|injectInputEvent|executeShellCommand|sleep\(/);
  const end=java.indexOf("root = foregroundRoot(automation);");
  expect(end).toBeGreaterThan(java.indexOf("if (imeRequest)"));
  const branch=java.slice(java.indexOf("if (imeRequest)"),end);
  expect(branch).toContain("draftIme(automation)");expect(branch).toContain("return;");
  expect(branch).not.toMatch(/getText|getTitle|getChild|nps_payload|node\(/);
  const host=readFileSync("apps/nalanda-cross-platform/tests/native/execute.ts","utf8");
  expect(host).toContain("a.captureTreeUsing(()=>hintReader!.capture(),slot=>hintReader!.imeAfterText(slot))");
});

// The framework calls remain a hosted Android check. Locally verify the request
// boundary and the real adapter response to exact fake helper frames.
function rootSource(){
  return readFileSync("apps/nalanda-cross-platform/tests/native/android-hint-reader/SnapshotInstrumentation.java","utf8");
}
function inOrder(source:string,steps:string[]){
  let cursor=0;
  for(const step of steps){
    const at=source.indexOf(step,cursor);
    expect(at,step).toBeGreaterThanOrEqual(cursor);
    cursor=at+step.length;
  }
}
it("ROOT-READY binds one root to one active focused app on the default display",()=>{
  const java=rootSource();
  const method=java.slice(java.indexOf("private AccessibilityNodeInfo foregroundRoot("),java.indexOf("private void requireProductRoot("));
  inOrder(method,[
    "require(automation.clearCache())","windows = automation.getWindows()",
    "windows != null && !windows.isEmpty() && windows.size() <= 64",
    "for (AccessibilityWindowInfo row : windows)","row != null && row.getDisplayId() == Display.DEFAULT_DISPLAY",
    "row.getId() >= 0 && seen.add(row.getId())","if (!row.isActive() && !row.isFocused()) continue;",
    "selected == null && row.isActive() && row.isFocused()","row.getType() == AccessibilityWindowInfo.TYPE_APPLICATION",
    "selected = row;","require(selected != null);","windowId = selected.getId();",
    "return selected.getRoot(0);","finally","row.recycle()",
  ]);
  expect(method.match(/\.getWindows\(/g)).toHaveLength(1);
  expect(method.match(/\.getRoot\(/g)).toHaveLength(1);
  expect(java).not.toContain("getRootInActiveWindow(");
  expect(method).not.toMatch(/getTitle|getChild|getText|getHintText|getContentDescription|putString|injectInputEvent|executeShellCommand|sleep\(|catch\s*\(/);
});
it("ROOT-READY rechecks current foreground identity before the unchanged bounded hierarchy",()=>{
  const java=rootSource();
  const run=java.slice(java.indexOf("public void onStart()"),java.indexOf("private AccessibilityNodeInfo foregroundRoot("));
  inOrder(run,[
    "automation.waitForIdle(1000, 10000)","if (imeRequest)","return;",
    "root = foregroundRoot(automation);","requireProductRoot(root);","require(root.getWindowId() == windowId);",
    "require(automation.clearCache());","window = root.getWindow();","window != null && window.getId() == windowId",
    "window.getDisplayId() == Display.DEFAULT_DISPLAY","window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION",
    "window.isActive() && window.isFocused()","window.getBoundsInScreen(visibleBounds)",
    "visibleBounds.intersect(0, 0, size.x, size.y)","require(root.isVisibleToUser());","node(xml, root, false, true, 0);",
    "bytes.length > 0 && bytes.length <= LIMIT","finally","window.recycle()","root.recycle()",
  ]);
  expect(run.match(/foregroundRoot\(/g)).toHaveLength(1);
  expect(run.match(/root\.getWindow\(/g)).toHaveLength(1);
  expect(java).toContain("boolean product = PRODUCT.contentEquals(owner)");
  expect(java).toContain("require(PRODUCT.contentEquals(item.getPackageName()) && item.getWindowId() == windowId)");
});
it("DELIVERED-IDLE shares the original platform budget and ends before one root acquisition",()=>{
  const java=rootSource();
  const body=java.slice(java.indexOf("public void onStart()"),java.indexOf("private AccessibilityNodeInfo foregroundRoot("));
  inOrder(body,[
    "if (!imeRequest) automation.setOnAccessibilityEventListener(this);","try {",
    "automation.setServiceInfo(info);",'captureGuard = "IDLE_READINESS";',
    "long configuredAt = SystemClock.uptimeMillis();","automation.waitForIdle(1000, 10000);",
    "if (!imeRequest) awaitDeliveredIdle(configuredAt);","finally {",
    "if (!imeRequest) automation.setOnAccessibilityEventListener(null);",
    "if (imeRequest)","draftIme(automation)","return;","root = foregroundRoot(automation);","requireProductRoot(root);",
  ]);
  expect(java.match(/\.waitForIdle\(/g)).toHaveLength(1);
  expect(java.match(/\.setOnAccessibilityEventListener\(/g)).toHaveLength(2);
  expect(java.match(/awaitDeliveredIdle\(configuredAt\)/g)).toHaveLength(1);
});
it("FOREGROUND requires a fresh product window from the private notifier before one inventory",()=>{
  const java=rootSource();
  expect(java).toContain('private static final String FOREGROUND = PRODUCT + ".NalandaForegroundWindow";');
  const capture=java.slice(java.indexOf("public void onStart()"),java.indexOf("private long armedAt"));
  inOrder(capture,[
    "if (!imeRequest) automation.setOnAccessibilityEventListener(this);",
    "if (!imeRequest) {","synchronized (deliveryLock) { armedAt = SystemClock.uptimeMillis(); }",
    "automation.setServiceInfo(info);","automation.waitForIdle(1000, 10000);",
    "if (!imeRequest) awaitDeliveredIdle(configuredAt);","finally {",
    "automation.setOnAccessibilityEventListener(null);","if (imeRequest) {","draftIme(automation);","return;",
    "root = foregroundRoot(automation);","requireProductRoot(root);",
  ]);
  const check=java.slice(java.indexOf("private AccessibilityNodeInfo foregroundRoot("),java.indexOf("private void requireProductRoot("));
  inOrder(check,['captureGuard = "TREE_WINDOW_MISSING";',"require(selected != null);",
    'captureGuard = "TREE_SIGNAL_MISMATCH";',"require(signalId == selected.getId());",
    "windowId = selected.getId();","return selected.getRoot(0);"]);
  expect(java.match(/signalId = id;/g)).toHaveLength(1);
  expect(java.match(/armedAt = SystemClock/g)).toHaveLength(1);
  expect(java).not.toMatch(/put(?:Int|String)\("nps_(?:window|foreground|signal|event)/);
});

it("FOREGROUND retains the exact delivery clock and checks only fixed event metadata",()=>{
  const java=rootSource();
  const callback=java.slice(java.indexOf("private long armedAt"),java.indexOf("// This marker runs"));
  // An ordinary event or a stale, tied, future, wrong-package or wrong-class
  // notification must never satisfy readiness. The first eligible id is sticky.
  expect(callback.replace(/\s+/g," ").trim()).toBe(`private long armedAt = -1;
    private int signalId = -1;
    private boolean signalConflict;
    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
      synchronized (deliveryLock) {
        deliveredAt = SystemClock.uptimeMillis();
        if (armedAt >= 0 && event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
            && PRODUCT.equals(event.getPackageName()) && FOREGROUND.equals(event.getClassName())
            && event.getEventTime() > armedAt && event.getEventTime() <= deliveredAt) {
          int id = event.getWindowId();
          if (event.getDisplayId() != Display.DEFAULT_DISPLAY || id < 0
              || (signalId >= 0 && id != signalId)) {
            signalConflict = true;
          } else {
            signalId = id;
          }
        }
        deliveryLock.notifyAll();
      }
    }`.replace(/\s+/g," "));
  expect(callback).not.toMatch(/getText|getSource|getContentDescription|getParcelableData|getRecord|obtain\(|putString|Log\.|toString\(/);
});

it("FOREGROUND refuses metadata and unknown extensions in signal failure frames",()=>{
  for(const name of ["window","event","package","time","class","payload"]){
    const frame=refusedFrame("TREE_SIGNAL_MISSING").replace("INSTRUMENTATION_CODE: 0",
      `INSTRUMENTATION_RESULT: nps_${name}=${canary}\nINSTRUMENTATION_CODE: 0`);
    expect(projectNativeHintRefusal(frame,nonce)).toBeNull();
    expect(()=>parseHintBundle(frame,nonce)).toThrow(refusal);
  }
  expect(projectNativeHintRefusal(refusedFrame("TREE_SIGNAL_READY"),nonce)).toBeNull();
  expect(projectNativeHintRefusal(refusedFrame("TREE_SIGNAL_CONFLICT"),"1".repeat(32))).toBeNull();
});

it("DELIVERED-IDLE schedules only the existing helper instance on the callback queue",()=>{
  const java=rootSource();
  expect(java).toContain("extends Instrumentation implements UiAutomation.OnAccessibilityEventListener, Runnable");
  const ready=java.slice(java.indexOf("@Override public void run()"),java.indexOf("private AccessibilityNodeInfo foregroundRoot("));
  inOrder(ready,[
    "synchronized (deliveryLock)","fencedAt = SystemClock.uptimeMillis();","fencePending = false;","deliveryLock.notifyAll();",
    "Looper main = getTargetContext().getMainLooper();","require(main != null && Looper.myLooper() != main);",
    "Handler handler = new Handler(main);","fencePending = true;","require(handler.post(this));",
  ]);
  expect(ready).not.toMatch(/getWindows|getRoot|putString|executeShellCommand|injectInputEvent|sleep\(|postDelayed|new Runnable|catch\s*\(/);
});
it("DELIVERED-IDLE requires a queue marker after both configuration and the most recent delivery",()=>{
  const java=rootSource();
  const ready=java.slice(java.indexOf("private void awaitDeliveredIdle("),java.indexOf("private AccessibilityNodeInfo foregroundRoot("));
  inOrder(ready,[
    "synchronized (deliveryLock)","for (;;)","long now = SystemClock.uptimeMillis();",
    "long remaining = 10000 - (now - configuredAt);",'captureGuard = "TREE_SIGNAL_CONFLICT";',"require(!signalConflict);",
    'captureGuard = signalId < 0 ? "TREE_SIGNAL_MISSING" : "IDLE_READINESS";',"require(remaining > 0);",
    "long quietAt = Math.max(configuredAt, deliveredAt) + 1000;","if (signalId >= 0 && fencedAt >= quietAt) {","armedAt = -1;","return;",
    "if (signalId < 0 || fencePending)","deliveryLock.wait(remaining);","else if (now < quietAt)",
    "deliveryLock.wait(Math.min(remaining, quietAt - now));","else {","fencePending = true;","require(handler.post(this));",
  ]);
  expect(ready.match(/\breturn\b/g)).toHaveLength(1);
  expect(ready.match(/\.wait\(/g)).toHaveLength(2);
});
it("DELIVERED-IDLE fails before evaluating a locked screen or issuing any input on readiness refusal",async()=>{
  const s=fixture({instrument:request=>refusedFrame("IDLE_READINESS",request)});
  const a=new Android("synthetic-adb","emulator-5580",process.cwd());
  a.captureTreeUsing(()=>s.reader.capture());a.beginScenario();
  const unexpected=vi.fn(async()=>{throw Error("UNEXPECTED_ANDROID_ACTION");});a.run=unexpected;
  const failure=await a.locked().then(()=>{throw Error("UNEXPECTED_LOCKED_PASS");},error=>a.failure(error));
  expect(failure).toMatchObject({predicate:"UI_TREE_NATIVE_HINT_CAPTURE",kind:"UI_ACQUISITION",cause:refusal,
    context:["STATE_LOCKED_WAIT","UI_TREE","UI_TREE_NATIVE_HINT_CAPTURE"],successfulTrees:0,negativePredicateObservations:0});
  expect(s.reader.state.captureFailure).toEqual({stage:"INSTRUMENTATION",guard:"NATIVE_REFUSAL",nativeGuard:"IDLE_READINESS"});
  expect(s.run).toHaveBeenCalledTimes(1);expect(s.reader.state.captures).toBe(0);
  expect(unexpected).not.toHaveBeenCalled();privateFree(s);
},5000);
it("ROOT-READY stops A on window authority refusal with no retry key or private output",async()=>{
  for(const tag of ["TREE_WINDOW_LIST","TREE_WINDOW_SCOPE","TREE_WINDOW_FOCUS","TREE_WINDOW_MISSING","ROOT_LOOKUP","ROOT_MISSING","ROOT_PACKAGE_MISMATCH","TREE_WINDOW_REFRESH","WINDOW_OWNERSHIP","ROOT_VISIBILITY","TREE_SIGNAL_MISSING","TREE_SIGNAL_CONFLICT","TREE_SIGNAL_MISMATCH"]){
    const s=fixture({instrument:request=>refusedFrame(tag,request)});
    const a=new Android("synthetic-adb","emulator-5580",process.cwd());
    a.captureTreeUsing(()=>s.reader.capture());a.beginScenario();
    const unexpected=vi.fn(async()=>{throw Error("UNEXPECTED_ANDROID_ACTION");});a.run=unexpected;
    const failure=await a.locked().then(()=>{throw Error("UNEXPECTED_LOCKED_PASS");},error=>a.failure(error));
    expect(failure).toMatchObject({predicate:"UI_TREE_NATIVE_HINT_CAPTURE",kind:"UI_ACQUISITION",cause:refusal,
      context:["STATE_LOCKED_WAIT","UI_TREE","UI_TREE_NATIVE_HINT_CAPTURE"],successfulTrees:0,negativePredicateObservations:0});
    expect(s.reader.state.captureFailure).toEqual({stage:"INSTRUMENTATION",guard:"NATIVE_REFUSAL",nativeGuard:tag});
    expect(s.reader.state.remote).toBe("UNKNOWN");expect(s.reader.state.captures).toBe(0);
    expect(s.run).toHaveBeenCalledTimes(1);expect(unexpected).not.toHaveBeenCalled();privateFree(s);
    for(const value of [canary,...s.requests,apkPath,"<hierarchy"])expect(JSON.stringify(failure)).not.toContain(value);
  }
},5000);
it("ROOT-READY refuses payload or identity additions to the fixed window failure",async()=>{
  for(const extra of ["nps_window","nps_package","nps_payload"]){
    const s=fixture({instrument:request=>refusedFrame("TREE_WINDOW_SCOPE",request).replace("INSTRUMENTATION_CODE: 0",`INSTRUMENTATION_RESULT: ${extra}=${canary}\nINSTRUMENTATION_CODE: 0`)});
    await expect(s.reader.capture()).rejects.toThrow(refusal);
    expect(s.reader.state.captureFailure).toEqual({stage:"BUNDLE",guard:"FINAL_FRAME"});
    expect(s.run).toHaveBeenCalledTimes(1);privateFree(s);
  }
},5000);
it("ROOT-READY still requires the locked predicate on a settled synthetic tree frame",async()=>{
  const s=fixture({instrument:request=>passFrame(xml.replace("SYNTHETIC_DISPLAY","Welcome back"),request)});
  const a=new Android("synthetic-adb","emulator-5580",process.cwd());
  a.captureTreeUsing(()=>s.reader.capture());a.beginScenario();
  const unexpected=vi.fn(async()=>{throw Error("UNEXPECTED_ANDROID_ACTION");});a.run=unexpected;
  await expect(a.locked()).resolves.toHaveLength(1);
  expect(s.reader.state).toMatchObject({remote:"SETTLED",captures:1});
  expect(s.reader.state.captureFailure).toBeUndefined();expect(s.requests).toHaveLength(1);
  expect(s.run).toHaveBeenCalledTimes(5);expect(unexpected).not.toHaveBeenCalled();privateFree(s);
  const exposed=xml.replace("/></hierarchy>",'>'+xml.slice("<hierarchy>".length,-"</hierarchy>".length).replace("SYNTHETIC_DISPLAY","Recent drafts")+'</node></hierarchy>').replace("SYNTHETIC_DISPLAY","Welcome back");
  const leak=fixture({instrument:request=>passFrame(exposed,request)});
  const locked=new Android("synthetic-adb","emulator-5580",process.cwd());
  locked.captureTreeUsing(()=>leak.reader.capture());locked.beginScenario();locked.run=unexpected;
  await expect(locked.locked()).rejects.toMatchObject({message:"ANDROID_LOCKED_CONTENT_LEAK"});
  expect(leak.reader.state.captures).toBe(1);expect(unexpected).not.toHaveBeenCalled();privateFree(leak);
},5000);

// All fake ports below use the existing fixed metadata protocol. No app or system calls.
it("ORDERED-IME issues exactly twelve ordered decisions inside the shared accounting",async()=>{
  const f=imeReader({frame:n=>imeFrame(n,"WITHHOLD_BACK")});
  const slots=[
    "B_SHORT","C_UNLOCK","DRAFT_PURPOSE","DRAFT_AMOUNT","D_LOCK","D_RESUME",
    "E_WRONG","E_COLD","G_CANCEL","RESET_CONFIRMATION","G_NEW","G_COLD",
  ] as const;
  for(const slot of slots){
    const before=f.reader.state.captures,calls=f.run.mock.calls.length;
    await expect(f.reader.imeAfterText(slot)).resolves.toBe("WITHHOLD_BACK");
    expect(f.reader.state.captures).toBe(before);
    expect(f.run.mock.calls.length-calls).toBe(5);
    await f.reader.capture();
    expect(f.reader.state.captures).toBe(before+1);
  }
  expect(f.events).toEqual(slots.flatMap(()=>["metadata","ps","tree","ps"]));
  expect(new Set(f.requests).size).toBe(24);expect(f.requests).toHaveLength(24);
  await expect(f.reader.imeAfterText("B_SHORT")).rejects.toThrow(refusal);
  expect(f.reader.state.captureFailure).toEqual({stage:"ADMISSION",guard:"ADMISSION"});
  expect(f.run).toHaveBeenCalledTimes(120);imePrivateFree(f);
},5000);
it("ORDERED-IME rejects a skipped repeated or unseparated decision without a helper command",async()=>{
  const skipped=imeReader();
  await expect(skipped.reader.imeAfterText("C_UNLOCK")).rejects.toThrow(refusal);
  expect(skipped.run).not.toHaveBeenCalled();
  for(const mode of ["REPLAY","SAME_TREE","WRONG_RESET_ORDER"] as const){
    const f=imeReader();await f.reader.imeAfterText("B_SHORT");
    if(mode!=="SAME_TREE")await f.reader.capture();
    const count=f.run.mock.calls.length;
    await expect(f.reader.imeAfterText(mode==="SAME_TREE"?"C_UNLOCK":mode==="REPLAY"?"B_SHORT":"RESET_CONFIRMATION")).rejects.toThrow(refusal);
    expect(f.reader.state.captureFailure).toEqual({stage:"ADMISSION",guard:"ADMISSION"});
    expect(f.run).toHaveBeenCalledTimes(count);imePrivateFree(f);
  }
},5000);
it("ORDERED-IME refuses exhausted shared capacity in both directions and preserves the process cap",async()=>{
  const f=imeReader();f.reader.state.captures=999;
  await f.reader.imeAfterText("B_SHORT");
  await expect(f.reader.capture()).rejects.toThrow(refusal);
  expect(f.run).toHaveBeenCalledTimes(5);expect(f.reader.state.captures).toBe(999);
  const g=imeReader();g.reader.state.captures=999;await g.reader.capture();
  await expect(g.reader.imeAfterText("B_SHORT")).rejects.toThrow(refusal);
  expect(g.run).toHaveBeenCalledTimes(5);expect(g.reader.state.captures).toBe(1000);
  const host=readFileSync("apps/nalanda-cross-platform/tests/native/execute.ts","utf8");
  expect(host).toMatch(/\+\+sequence\s*<=\s*1000\b/);
},5000);
it.each(["FOREIGN","AMBIGUOUS","STALE","MALFORMED","PROCESS","AFTER_PROCESS"] as const)(
  "ORDERED-IME blocks B before Back for %s evidence and never discloses it",async mode=>{
    const f=imeReader({
      tree:()=>xml.replace("android.widget.TextView","android.widget.EditText").replace('password="false"','password="true"')
        .replace(/ (?:text|content-desc|resource-id|hint)="[^"]*"/g,""),
      frame:n=>{
        if(mode==="FOREIGN"||mode==="AMBIGUOUS")return refusedFrame(mode==="FOREIGN"?"ROOT_PACKAGE_MISMATCH":"IME_AMBIGUOUS",n).replace("NPS_NATIVE_HINT_TREE_V1",imeWire);
        if(mode==="STALE")return imeFrame(n===nonce?"1".repeat(32):nonce);
        if(mode==="MALFORMED")return imeFrame(n)+canary;
        return imeFrame(n);
      },
    });
    const a=new Android("source-only-adb","emulator-5580",process.cwd());
    a.captureTreeUsing(()=>f.reader.capture(),async slot=>{
      expect(slot).toBe("B_SHORT");
      if(mode==="PROCESS"||mode==="AFTER_PROCESS")f.arm({fault:mode});
      return f.reader.imeAfterText(slot);
    });
    const inputs:string[]=[];
    a.run=async args=>{inputs.push(args[2]);return "";};
    const failure=await a.input("SYNTHETIC",true,undefined,"B_SHORT").then(()=>{throw Error("UNEXPECTED_PASS");},e=>a.failure(e));
    expect(inputs).toEqual(["tap","text"]);
    expect(failure).toMatchObject({predicate:"PIN_IME_METADATA_ACQUIRE",cause:refusal});
    expect(f.requests).toHaveLength(2);
    // The remote helper can settle even when the final host check refuses the decision.
    expect(f.reader.state.remote).toBe(mode==="AFTER_PROCESS"?"SETTLED":"UNKNOWN");
    if(mode==="FOREIGN"||mode==="AMBIGUOUS"){
      expect(f.reader.state.captureFailure).toEqual({stage:"INSTRUMENTATION",guard:"NATIVE_REFUSAL",nativeGuard:mode==="FOREIGN"?"ROOT_PACKAGE_MISMATCH":"IME_AMBIGUOUS"});
    }else{
      expect(f.reader.state.captureFailure?.guard).toBe(mode==="PROCESS"?"PROCESS_ABSENCE":mode==="AFTER_PROCESS"?"HOST_SETTLEMENT":"FINAL_FRAME");
    }
    for(const raw of [canary,apkPath,hintReaderPackage,"SYNTHETIC","<hierarchy",...f.requests])expect(JSON.stringify(failure)).not.toContain(raw);
    imePrivateFree(f);
  },5000);
