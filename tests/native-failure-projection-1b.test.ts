// SOURCE_ONLY draft controls. These never supply device acceptance.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterAll,afterEach,expect,it,vi} from "vitest";
import {Android,appId,journey} from "@/apps/nalanda-cross-platform/tests/native/android";
import {parseHintBundle} from "@/apps/nalanda-cross-platform/tests/native/android-hint-reader";
import {appleJourneyDiagnostic,androidCause,androidState,androidInstallProjection,appleBuild,appleScenarioMarkers,appleDeviceQuerySupport,nativeIdentity,nativeScenarios,nativeVersions,processMetadata,swiftSource,appleProjectSource,type PublicSource} from "@/apps/nalanda-cross-platform/tests/native/diagnostics";
import {appleInputBindings,processRecorder,ownedSimulatorId,retainNativeEvidence,androidSetupEvidence,installReadyAndroid,selectAppleTarget,appleOwnedState,appleDeviceQuery,appleQueriedOwnedState,appleSetupEvidence,appleAvailableRuntimes,verifyAppleAppearance,cleanupAppleTarget} from "@/apps/nalanda-cross-platform/tests/native/execute";
import {producerProcess,type ProducerProcessObservation} from "@/scripts/portable/producer-process";
const root=mkdtempSync(path.join(os.tmpdir(),"native-projection-r2-"));
afterAll(()=>{expect(path.relative(os.tmpdir(),path.resolve(root))).toMatch(/^native-projection-r2-[^\\/]+$/);rmSync(root,{recursive:true,force:true});});
afterEach(()=>vi.useRealTimers());
const secret="invented-private-credential";
const pin="9".repeat(8);
const hostPath="/private/invented-owner/secret-workspace";
const source:PublicSource={absolutePath:`${hostPath}/${swiftSource}`,relativePath:swiftSource,lineCount:160};
const row=(text:string,extra:Record<string,string>={})=>({package:appId,text,class:"android.widget.TextView",...extra});
const streams=(text:string)=>Buffer.from(text);
const observation=(stage="android-ui-command"):ProducerProcessObservation=>({stage,stdout:streams(`<hierarchy PIN="${pin}">${secret}</hierarchy>`),stderr:streams(`${pin} ${hostPath} ${secret}`),exit:7,signal:null,timedOut:false,cancelled:false,startupFailed:false,outputLimit:false,terminationFailed:false,closed:true,durationMs:12});
const excluded=(value:unknown)=>{const json=JSON.stringify(value);for(const content of [secret,pin,hostPath,"<hierarchy","unknownField","stdoutSha256","stderrSha256","stdoutBytes","stderrBytes"])expect(json).not.toContain(content);};

it("projects app-only known states without password text, foreign apps or unknown fields",()=>{
 const state=androidState([row("Unlock app",{clickable:"true",enabled:"false"}),row("Workspace",{class:"android.widget.EditText",password:"true",unknownField:secret}),row("Recent drafts"),row("0 items"),row("Offline"),row("You are offline."),row(secret),row(pin),{...row("Network available"),package:"foreign.notifications"}]);
 expect(state.controls.UNLOCK).toEqual({count:1,actionable:1,enabled:0});expect(state.controls.WORKSPACE.count).toBe(0);expect(state.passwordFields).toBe(1);expect(state.network).toBe("OFFLINE");expect(state.states.EMPTY_QUEUE).toBe(true);excluded(state);
 expect(androidState([row("Network available"),row("Offline")]).network).toBe("UNKNOWN");
 expect(androidState(Array.from({length:1002},()=>row("Unlock app"))).controls.UNLOCK.count).toBe(1000);
});

it("recognizes assertion codes even with Node's appended numeric comparison",()=>{
 let error:unknown;try{assert.equal(0,1,"ANDROID_INPUT_NOT_UNIQUE");}catch(e){error=e;}
 expect(androidCause(error)).toBe("ANDROID_INPUT_NOT_UNIQUE");expect(androidCause(Error(secret))).toBe("ASSERTION_OR_OPERATION_UNKNOWN");
});

// The original raw-transport tests intentionally exercise remove/dump/read.
const interactiveIme = async () => "INTERACTIVE_IME" as const;
class LegacyImeFixture extends Android {
  protected override get boundImeProbe() { return interactiveIme; }
}

it("localizes C PIN-field uniqueness with fresh scoped counts and no credentials",async()=>{
 const a=new LegacyImeFixture("source-only-adb","emulator-5580",root);a.beginScenario();
 a.run=async(args:string[])=>args.includes("cat")?`<hierarchy><node package="${appId}" class="android.widget.EditText" password="true" text="${pin}"/><node package="foreign.app" text="${secret}"/></hierarchy>`:"";
 // The single field has no bounds: uniqueness passes, the exact bounds predicate fails.
 let failure:unknown;try{await a.unlock(pin,"C_UNLOCK");}catch(e){failure=e;}
 const diagnostic=a.failure(failure);expect(diagnostic).toMatchObject({predicate:"PIN_FIELD_BOUNDS",cause:"ANDROID_CONTROL_BOUNDS_INVALID",kind:"ASSERTION",lastMilestone:"PIN_FIELD_UNIQUE"});expect(diagnostic.state?.passwordFields).toBe(1);expect(diagnostic.stateAgeMs).toBeGreaterThanOrEqual(0);excluded(diagnostic);
 a.run=async()=>"<hierarchy></hierarchy>";try{await a.unlock(pin,"C_UNLOCK");}catch(e){expect(a.failure(e)).toMatchObject({predicate:"PIN_FIELD_UNIQUE",cause:"ANDROID_INPUT_NOT_UNIQUE"});}
});

it("keeps terminal child failure distinct when no process observation is available",async()=>{
 const a=new LegacyImeFixture("source-only-adb","emulator-5580",root);a.run=async()=>{throw Error("QA_PROCESS_FAILED_OR_CANCELLED");};
 try{await a.unlock(pin,"C_UNLOCK");throw Error("unexpected-source-success");}catch(e){expect(a.failure(e)).toMatchObject({predicate:"UI_TREE_REMOVE",context:["PIN_FIELD_ACQUIRE","UI_TREE","UI_TREE_REMOVE"],kind:"CHILD_PROCESS",cause:"CHILD_EXECUTION_FAILED",child:null,state:null,stateAgeMs:null});excluded(a.failure(e));}
});

it("counts recovered UI acquisition separately without declaring a terminal failure",async()=>{
 vi.useFakeTimers();const a=new Android("source-only-adb","emulator-5580",root);let attempt=0;
 a.run=async(args:string[])=>{if(args.includes("cat"))return ++attempt===1?"invalid-secret-tree":"<hierarchy><node package=\"com.nalandaps.erp\" text=\"Workspace\"/></hierarchy>";return "";};
 const wait=a.text("Workspace");await vi.runAllTimersAsync();await wait;
 a.run=async()=>"<hierarchy></hierarchy>";
 const terminal=a.text("Recent drafts").catch(e=>a.failure(e));await vi.runAllTimersAsync();const diagnostic=await terminal;
 expect(diagnostic).toMatchObject({predicate:"STATE_RECENT_DRAFTS_WAIT",cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",acquisitionFailures:1,lastAcquisitionCause:"ANDROID_ACCESSIBILITY_TREE_INVALID",lastMilestone:"STATE_WORKSPACE_WAIT"});excluded(diagnostic);
});

it("distinguishes current wait acquisition exhaustion from prior successful trees",async()=>{
 vi.useFakeTimers();const a=new Android("source-only-adb","emulator-5580",root);
 a.run=async args=>args.includes("cat")?`<hierarchy><node package="${appId}" text="Workspace"/></hierarchy>`:"";await a.text("Workspace");
 a.run=async args=>args.includes("cat")?secret:"";
 const pending=a.text("Recent drafts").then(()=>{throw Error("unexpected-source-success");},e=>a.failure(e));await vi.runAllTimersAsync();const diagnostic=await pending;
 expect(diagnostic).toMatchObject({cause:"ANDROID_UI_ACQUISITION_EXHAUSTED",kind:"UI_ACQUISITION",successfulTrees:1});expect(diagnostic.waitObservation).toMatchObject({predicate:"STATE_RECENT_DRAFTS_WAIT",completed:false,successfulTrees:0,negativeObservations:0,lastAcquisition:{predicate:"UI_TREE_PARSE",cause:"ANDROID_ACCESSIBILITY_TREE_INVALID",kind:"UI_ACQUISITION",child:null}});expect(diagnostic.waitObservation?.acquisitionFailures).toBeGreaterThan(0);expect(diagnostic.stateAgeMs).toBeGreaterThanOrEqual(60000);excluded(diagnostic);
});

it("does not hide a recorder failure in acquisition polling or bounded control recovery",async()=>{
 for(const [code,cause] of [["QA_PROCESS_RETENTION_FAILED","PRIVATE_RETENTION_FAILED"],["QA_PROCESS_GROUP_UNRECONCILED","CHILD_GROUP_UNRECONCILED"]])for(const action of ["text","tap"] as const){const a=new Android("source-only-adb","emulator-5580",root);let calls=0;a.run=async()=>{calls++;throw Error(code);};try{await a[action]("Workspace");throw Error("unexpected-source-success");}catch(e){expect(a.failure(e).cause).toBe(cause);expect(calls).toBe(1);}}
});

it.each(["RECOVERED_READ","PERSISTENT_READ","RETENTION_FAILED","GROUP_UNRECONCILED","SHORT_UNLOCK_ENABLED"] as const)("preserves B assertions and finite acquisition behavior for %s",async condition=>{
 vi.useFakeTimers();const a=new LegacyImeFixture("source-only-adb","emulator-5580",root);let postInput=false,reads=0,bPassed=false;
 const calls:string[][]=[];const initialTime=Date.now();
 const xml=(enabled=false)=>`<hierarchy><node package="${appId}" text="Welcome back"/><node package="${appId}" class="android.widget.EditText" password="true" bounds="[0,0][10,10]" text="${pin}"/><node package="${appId}" text="Unlock app" enabled="${enabled}"/></hierarchy>`;
 a.run=async args=>{
  calls.push(args);if(args.includes("KEYCODE_BACK"))postInput=true;
  if(args[1]==="am"&&args[2]==="start")return "Status: ok";
  if(!args.includes("cat"))return "";
  if(!postInput)return xml();reads++;
  if(condition==="RETENTION_FAILED")throw Error("QA_PROCESS_RETENTION_FAILED");
  if(condition==="GROUP_UNRECONCILED")throw Error("QA_PROCESS_GROUP_UNRECONCILED");
  if(condition==="PERSISTENT_READ"||(condition==="RECOVERED_READ"&&reads===1))throw Error("QA_PROCESS_FAILED_OR_CANCELLED");
  return xml(condition==="SHORT_UNLOCK_ENABLED");
 };
 // Execute the real B action through its unchanged journey ordering; no source-only double accepts C.
 const result=journey(a,pin,async(id,action)=>{if(id==="A-clean-launch")return;if(id!=="B-invalid-pin")throw Error("SOURCE_ONLY_STOP_BEFORE_C");a.beginScenario();await action();bPassed=true;})
  .then(()=>{throw Error("unexpected-source-success");},error=>({error,diagnostic:a.failure(error)}));
 await vi.runAllTimersAsync();const observed=await result;
 expect(calls.filter(args=>args.includes("text"))).toEqual([["shell","input","text","123"]]);
 expect(Date.now()-initialTime).toBeLessThanOrEqual(60000);excluded(observed.diagnostic);
 if(condition==="RECOVERED_READ"){
  expect(bPassed).toBe(true);expect(reads).toBe(2);expect(observed.error.message).toBe("SOURCE_ONLY_STOP_BEFORE_C");
  expect(calls.some(args=>args.includes("force-stop"))).toBe(true);
  expect(observed.diagnostic.waitObservation).toMatchObject({predicate:"B_SHORT_STATE_ACQUIRE",completed:true,successfulTrees:1,acquisitionFailures:1,lastAcquisition:{predicate:"UI_TREE_READ"}});
 }else{
  expect(bPassed).toBe(false);expect(calls.some(args=>args.includes("force-stop"))).toBe(false);
  if(condition==="PERSISTENT_READ"){
   expect(Date.now()-initialTime).toBe(60000);expect(observed.diagnostic).toMatchObject({predicate:"B_SHORT_STATE_ACQUIRE",cause:"ANDROID_UI_ACQUISITION_EXHAUSTED",kind:"UI_ACQUISITION"});
   expect(observed.diagnostic.waitObservation).toMatchObject({completed:false,successfulTrees:0,negativeObservations:0,lastAcquisition:{predicate:"UI_TREE_READ"}});expect(reads).toBeGreaterThan(1);
  }else if(condition==="SHORT_UNLOCK_ENABLED"){
   expect(reads).toBe(1);expect(observed.diagnostic).toMatchObject({predicate:"B_SHORT_UNLOCK_DISABLED",kind:"ASSERTION"});
  }else{
   expect(reads).toBe(1);expect(observed.diagnostic.cause).toBe(condition==="RETENTION_FAILED"?"PRIVATE_RETENTION_FAILED":"CHILD_GROUP_UNRECONCILED");
  }
 }
});

it.each(["DELAYED_FORM","FORM_ABSENT","PIN_ABSENT","PIN_DUPLICATE","FOREIGN_PIN_ONLY","WRONG_EMPTY_STATE","LOCKED_CONTENT_LEAK","RETENTION_FAILED"] as const)("executes A/B then the cold-start C readiness boundary without relaxing PIN or empty-state assertions: %s",async condition=>{
 vi.useFakeTimers();const a=new LegacyImeFixture("source-only-adb","emulator-5580",root);
 let launches=0,pinValue="",coldReads=0,workspaceVisible=false,cPassed=false,cReads=0;
 const completed:string[]=[],typed:string[]=[];
 const own=(label:string,attributes="")=>`<node package="${appId}" class="android.widget.TextView" text="${label}" ${attributes}/>`;
 const password=(pkg=appId)=>`<node package="${pkg}" class="android.widget.EditText" password="true" text="${pinValue}" bounds="[0,0][10,10]"/>`;
 const locked=()=>`<hierarchy>${own("Welcome back")}${own("NO REMOTE SERVER CONFIGURED")}${own("App 0.1.0")}${password()}${own("Unlock app",`clickable="true" enabled="${pinValue.length>=8}" bounds="[30,0][50,10]"`)}</hierarchy>`;
 a.run=async args=>{
  if(args.includes("force-stop")){pinValue="";workspaceVisible=false;return "";}
  if(args.includes("start")){launches++;return "Status: ok";}
  if(args.includes("text")){pinValue=args.at(-1)!;typed.push(pinValue);return "";}
  if(args.includes("tap")&&args.at(-2)==="40"&&pinValue.length>=8)workspaceVisible=true;
  if(!args.includes("cat")){
   if(launches===2&&condition==="RETENTION_FAILED"&&args.includes("rm")){cReads++;throw Error("QA_PROCESS_RETENTION_FAILED");}
   return "";
  }
  if(workspaceVisible)return `<hierarchy>${own("Workspace",'clickable="true" enabled="true" bounds="[60,0][80,10]"')}${own("Recent drafts")}${own(condition==="WRONG_EMPTY_STATE"?"1 item":"0 items")}${own("No remote server is configured.")}</hierarchy>`;
  if(launches===2){
   coldReads++;
   if(condition==="FORM_ABSENT"||(condition==="DELAYED_FORM"&&coldReads<=2))return "<hierarchy></hierarchy>";
   if(condition==="PIN_ABSENT")return `<hierarchy>${own("Welcome back")}</hierarchy>`;
   if(condition==="PIN_DUPLICATE")return locked().replace("</hierarchy>",password()+"</hierarchy>");
   if(condition==="FOREIGN_PIN_ONLY")return `<hierarchy>${own("Welcome back")}${password("foreign.app")}</hierarchy>`;
   if(condition==="LOCKED_CONTENT_LEAK")return locked().replace("</hierarchy>",own("Recent drafts")+"</hierarchy>");
  }
  return locked();
 };
 const pending=journey(a,pin,async(id,action)=>{
  if(id==="F-remote-reference-draft-refusal")throw Error("SOURCE_ONLY_STOP_AFTER_C");
  a.beginScenario();await action();completed.push(id);if(id==="C-local-vault-empty")cPassed=true;
 }).then(()=>{throw Error("unexpected-source-success");},error=>({error,diagnostic:a.failure(error)}));
 await vi.runAllTimersAsync();const result=await pending;
 expect(completed.slice(0,2)).toEqual(["A-clean-launch","B-invalid-pin"]);expect(launches).toBe(2);excluded(result.diagnostic);
 if(condition==="DELAYED_FORM"){
  expect(cPassed).toBe(true);expect(completed).toEqual(["A-clean-launch","B-invalid-pin","C-local-vault-empty"]);expect(typed).toEqual(["123",pin]);expect(coldReads).toBeGreaterThanOrEqual(3);expect(result.error.message).toBe("SOURCE_ONLY_STOP_AFTER_C");
 }else{
  expect(cPassed).toBe(false);expect(completed).toHaveLength(2);
  if(condition==="FORM_ABSENT")expect(result.diagnostic).toMatchObject({predicate:"STATE_LOCKED_WAIT",context:["C_LOCKED_FORM_READY","STATE_LOCKED_WAIT"],cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",elapsedMs:60000,state:{passwordFields:0,appUi:{nodes:0}}});
  else if(condition==="WRONG_EMPTY_STATE")expect(result.diagnostic).toMatchObject({predicate:"STATE_EMPTY_QUEUE_WAIT",cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",elapsedMs:60000});
  else if(condition==="LOCKED_CONTENT_LEAK")expect(result.diagnostic).toMatchObject({predicate:"C_LOCKED_FORM_READY",cause:"ANDROID_LOCKED_CONTENT_LEAK"});
  else if(condition==="RETENTION_FAILED"){expect(result.diagnostic.cause).toBe("PRIVATE_RETENTION_FAILED");expect(cReads).toBe(1);}
  else expect(result.diagnostic).toMatchObject({predicate:"PIN_FIELD_UNIQUE",cause:"ANDROID_INPUT_NOT_UNIQUE",state:{passwordFields:condition==="PIN_DUPLICATE"?2:0}});
  expect(typed).toEqual(condition==="WRONG_EMPTY_STATE"?["123",pin]:["123"]);
 }
});

it("preserves actual closed child metadata even when its observer rejects retention",async()=>{
 // Node deliberately refuses the ADB-only argv; this is a source transport control, no native target.
 const a=new LegacyImeFixture(process.execPath,"emulator-5580",root,()=>{throw Error(secret);});
 let error:unknown;try{await a.unlock(pin,"C_UNLOCK");}catch(e){error=e;}
 const diagnostic=a.failure(error);expect(diagnostic).toMatchObject({predicate:"UI_TREE_REMOVE",cause:"PRIVATE_RETENTION_FAILED",kind:"RETENTION",child:{closed:true}});expect(diagnostic.child?.exit).not.toBe(0);expect(diagnostic.child?.durationMs).toBeGreaterThanOrEqual(0);excluded(diagnostic);
});

it("keeps only private actual stream fingerprints while omitting both UI streams",()=>{
 const output=path.join(root,"omit-ui");mkdirSync(output);const capture=processRecorder(output),r=observation();capture.observe({...r,unknownField:secret} as ProducerProcessObservation);
 expect(readdirSync(output)).toEqual(["process-1.json"]);const metadata=JSON.parse(readFileSync(path.join(output,"process-1.json"),"utf8"));
 expect(metadata.rawRetention).toBe("OMITTED_UI_BOUNDARY");expect(metadata.stdoutBytes).toBe(r.stdout.length);expect(metadata.stderrBytes).toBe(r.stderr.length);expect(metadata.stdoutSha256).toBe(createHash("sha256").update(r.stdout).digest("hex"));expect(metadata.stderrSha256).toBe(createHash("sha256").update(r.stderr).digest("hex"));expect(JSON.stringify(metadata)).not.toContain(secret);expect(metadata).not.toHaveProperty("unknownField");excluded(capture.outcome(r.stage));
});

it("retains the original failure separately from a subsequent cleanup retention failure",()=>{
 const output=path.join(root,"cleanup-failure");mkdirSync(output);const capture=processRecorder(output);capture.observe(observation());const original=capture.failure();
 writeFileSync(path.join(output,"process-2.stdout"),"preserve-collision");expect(()=>capture.observe({...observation("android-uninstall"),exit:0})).toThrow("NATIVE_PRIVATE_PROCESS_RETENTION_FAILED");
 expect(original).toEqual({stage:"android-ui-command",cause:"CHILD_EXIT_FAILED"});expect(capture.failure()).toEqual({stage:"android-uninstall",cause:"PRIVATE_RETENTION_FAILED"});expect(capture.retained("android-uninstall")).toBe(false);expect(capture.outcome("android-uninstall")?.exit).toBe(0);excluded(capture.latest());
});

it("uses the actual evidence writer to fail final retention without overwriting bytes or original diagnostics",()=>{
 const output=path.join(root,"final-write");mkdirSync(output);writeFileSync(path.join(output,"evidence.json"),"preserved-owned-evidence");
 const original={operation:"IOS_COPIED_PACKAGE_DIGEST",cause:"IOS_TEST_TARGET_PACKAGE_SUBSTITUTED"};
 const retained=retainNativeEvidence(output,{original,unknownField:secret},false,"VERIFIED");
 const publicSummary={...retained,failure:original,cleanup:"VERIFIED"};expect(publicSummary).toMatchObject({status:"FAILED",evidenceRetention:"NATIVE_PRIVATE_OUTPUT_WRITE_FAILED",failure:original,cleanup:"VERIFIED"});expect(readFileSync(path.join(output,"evidence.json"),"utf8")).toBe("preserved-owned-evidence");excluded(publicSummary);
 const successRetention=retainNativeEvidence(output,{},true,"VERIFIED");expect(successRetention.status).toBe("FAILED");excluded(successRetention);
});

it("assigns simulator cleanup ownership only to canonical created identifiers",()=>{
 const valid="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";expect(ownedSimulatorId(valid)).toBe(valid);
 for(const id of ["all","booted","-".repeat(36),"a".repeat(36),valid+"\n",secret,hostPath])expect(()=>ownedSimulatorId(id)).toThrow("IOS_OWNED_TARGET_ID_INVALID");
});

it("preserves H's original failure while recording a separate restoration failure",async()=>{
 const a=new Android("source-only-adb","emulator-5580",root);const original=Error("ANDROID_SOFTWARE_KEYBOARD_NOT_SHOWN");a.preserveScenarioFailure(original);
 await a.restoreSettings(async()=>{throw Error("ANDROID_SETTING_RESTORE_FAILED");});expect(a.failure(Error(secret)).cause).toBe("ANDROID_SOFTWARE_KEYBOARD_NOT_SHOWN");expect(a.settingsRestoration()).toMatchObject({status:"UNRECONCILED",failure:{predicate:"H_SETTINGS_RESTORE",cause:"ANDROID_SETTING_RESTORE_FAILED"}});excluded(a.settingsRestoration());
});

it("does not run H restoration mutations after an unsettled child group",async()=>{
 const a=new Android("source-only-adb","emulator-5580",root);a.preserveScenarioFailure(Error("QA_PROCESS_GROUP_UNRECONCILED"));
 // Source-only injection of the existing observer latch; no child or target is started.
 (a as unknown as {unsettled:boolean}).unsettled=true;const mutations=vi.fn(async()=>{});await a.restoreSettings(mutations);expect(mutations).not.toHaveBeenCalled();expect(a.settingsRestoration().status).toBe("UNRECONCILED");expect(a.failure(Error(secret)).cause).toBe("CHILD_GROUP_UNRECONCILED");excluded(a.settingsRestoration());
});

it("projects actual nonzero child timeout through the unchanged optional observer",async()=>{
 const output=path.join(root,"actual-timeout");mkdirSync(output);const capture=processRecorder(output);
 await expect(producerProcess({stage:"android-ui-command",tool:process.execPath,args:["-e",`process.stdout.write(${JSON.stringify(secret)});setInterval(()=>{},100)`],timeoutMs:100},root,undefined,capture.observe)).rejects.toThrow("QA_PROCESS_FAILED_OR_CANCELLED");
 expect(capture.outcome("android-ui-command")).toMatchObject({timedOut:true,cancelled:false,closed:true});expect(capture.failure()?.cause).toBe("CHILD_TIMEOUT");expect(readdirSync(output)).toEqual(["process-1.json"]);excluded(capture.outcome("android-ui-command"));
});

it.each(["COMPILED_APP_EXECUTABLE","COMPILED_APP_PLIST","SWIFT_SOURCE"] as const)("identifies only the actual source-bound missing Apple input %s without publishing compiler paths",identity=>{
 const projectSource=readFileSync(path.join(process.cwd(),appleProjectSource),"utf8"),inputs=appleInputBindings(path.resolve(hostPath),path.resolve(hostPath,"owned-derived"),projectSource);
 const binding=inputs.find(input=>input.identity===identity)!;
 const target=identity==="SWIFT_SOURCE"?"NativeJourney":"CompiledNalanda";
 const scoped:PublicSource={...source,inputs};
 const result=appleBuild(streams(`Validate product\nerror: Build input file cannot be found: '${binding.absolutePath}'. Did you forget to declare this file as an output? (in target '${target}' from project 'NativeJourney')\nerror: ${secret} ${pin}`),Buffer.alloc(0),scoped);
 expect(result.stdout.firstDiagnostic).toMatchObject({stage:"TARGET_VALIDATION",category:"BUILD_INPUT_UNAVAILABLE",errorCode:"XCODE_BUILD_INPUT_FILE_NOT_FOUND",input:{identity,target,source:identity==="SWIFT_SOURCE"?swiftSource:appleProjectSource}});
 excluded(result);expect(JSON.stringify(result)).not.toContain(binding.absolutePath);
});

it.each(["FOREIGN_DIRECTORY","UNKNOWN_FILENAME","TRAVERSAL","UNKNOWN_TARGET","UNKNOWN_PROJECT","MISSING_TARGET","DUPLICATE_BINDING","UNKNOWN_IDENTITY"] as const)("keeps unverified missing Apple input identity unknown: %s",condition=>{
 const projectSource=readFileSync(path.join(process.cwd(),appleProjectSource),"utf8"),inputs=appleInputBindings(path.resolve(hostPath),path.resolve(hostPath,"owned-derived"),projectSource);
 const known=inputs.find(input=>input.identity==="COMPILED_APP_EXECUTABLE")!;
 let missing=known.absolutePath,target="CompiledNalanda",project="NativeJourney";
 if(condition==="FOREIGN_DIRECTORY")missing=path.join(root,"foreign","Nalanda School.app","Nalanda School");
 if(condition==="UNKNOWN_FILENAME")missing=path.join(path.dirname(missing),secret);
 if(condition==="TRAVERSAL")missing=path.dirname(missing)+path.sep+".."+path.sep+"Nalanda School.app"+path.sep+"Nalanda School";
 if(condition==="UNKNOWN_TARGET")target=secret;
 if(condition==="UNKNOWN_PROJECT")project=secret;
 if(condition==="DUPLICATE_BINDING")inputs.push({...known});
 if(condition==="UNKNOWN_IDENTITY"){inputs.length=0;inputs.push({...known,identity:secret} as unknown as typeof known);}
 const suffix=condition==="MISSING_TARGET"?"":` (in target '${target}' from project '${project}')`;
 const result=appleBuild(streams(`Validate product\nerror: Build input file cannot be found: '${missing}'. ${secret} ${pin}${suffix}\nerror: Build input file cannot be found: '${known.absolutePath}'. (in target 'CompiledNalanda' from project 'NativeJourney')`),Buffer.alloc(0),{...source,inputs});
 expect(result.stdout.firstDiagnostic).toMatchObject({category:"BUILD_INPUT_UNAVAILABLE",errorCode:"XCODE_BUILD_INPUT_FILE_NOT_FOUND",input:null});excluded(result);expect(JSON.stringify(result)).not.toContain(missing);
});

it("refuses Apple bindings outside the verified checked-in target identity and keeps actual failed observer metadata",()=>{
 const projectSource=readFileSync(path.join(process.cwd(),appleProjectSource),"utf8"),workspace=path.resolve(hostPath),derived=path.resolve(hostPath,"owned-derived");
 for(const altered of ["",projectSource.replaceAll("CompiledNalanda",secret),projectSource.replaceAll('PRODUCT_NAME = "Nalanda School";',`PRODUCT_NAME = "${secret}";`)])expect(()=>appleInputBindings(workspace,derived,altered)).toThrow("IOS_PUBLIC_INPUT_SOURCE_BINDING_REFUSED");
 expect(()=>appleInputBindings("relative-workspace",derived,projectSource)).toThrow("IOS_PUBLIC_INPUT_SOURCE_BINDING_REFUSED");
 const inputs=appleInputBindings(workspace,derived,projectSource),binding=inputs.find(input=>input.identity==="COMPILED_APP_EXECUTABLE")!;
 const output=path.join(root,"actual-apple-input-observer");mkdirSync(output);const capture=processRecorder(output,{...source,inputs});
 capture.observe({...observation("ios-build-ui-runner"),exit:65,stdout:streams(`Validate product\nerror: Build input file cannot be found: '${binding.absolutePath}'. (in target 'CompiledNalanda' from project 'NativeJourney')`)});
 expect(capture.failure()).toEqual({stage:"ios-build-ui-runner",cause:"CHILD_EXIT_FAILED"});expect(capture.outcome("ios-build-ui-runner")).toMatchObject({exit:65,closed:true});expect(capture.build("ios-build-ui-runner")?.stdout.firstDiagnostic?.input?.identity).toBe("COMPILED_APP_EXECUTABLE");excluded(capture.build("ios-build-ui-runner"));
 expect(readFileSync(path.join(output,"process-1.stdout"),"utf8")).toContain(binding.absolutePath);expect(capture.retained("ios-build-ui-runner")).toBe(true);
});

it("projects the first diagnostic in each stream without disclosing compiler fragments",()=>{
 const result=appleBuild(streams(`SwiftCompile normal arm64\n${source.absolutePath}:48:9: error: cannot find '${secret}' in scope\n${source.absolutePath}:60:1: error: no such module 'XCTest'`),streams(`error: ${secret} ${pin} ${hostPath}`),source);
 expect(result.ordering).toBe("PER_STREAM_ONLY");expect(result.stdout.firstDiagnostic).toEqual({stage:"SWIFT_COMPILE",category:"SWIFT_SYMBOL_UNAVAILABLE",location:{path:swiftSource,line:48,column:9}});expect(result.stderr.firstDiagnostic?.category).toBe("UNKNOWN");excluded(result);
 const unknown=appleBuild(streams(`error: ${secret}\nerror: no such module 'XCTest'`),Buffer.alloc(0),source);expect(unknown.stdout.firstDiagnostic?.category).toBe("UNKNOWN");
});

it("refuses foreign, traversal, out-of-range and unapproved source locations",()=>{
 for(const location of [`${hostPath}/untracked.swift:1:1`,`${source.absolutePath}/../NativeJourney.swift:1:1`,`${source.absolutePath}:0:1`,`${source.absolutePath}:161:1`])expect(appleBuild(streams(`${location}: error: no such module 'XCTest'`),Buffer.alloc(0),source).stdout.firstDiagnostic?.location).toBe(null);
 expect(appleBuild(streams(`${source.absolutePath}:10:2: error: no such module 'XCTest'`),Buffer.alloc(0),{...source,relativePath:"unapproved.swift"} as unknown as PublicSource).stdout.firstDiagnostic?.location).toBe(null);
});

it("localizes silent copy failure using only fixed operation markers",()=>{
 const result=appleBuild(streams(`NALANDA_NATIVE_COPY:BEGIN:SOURCE\nNALANDA_NATIVE_COPY:PASS:SOURCE\nNALANDA_NATIVE_COPY:BEGIN:DESTINATION\nNALANDA_NATIVE_COPY:FAIL:DESTINATION\nerror: Command PhaseScriptExecution failed with a nonzero exit code`),streams(secret),source);
 expect(result.stdout.firstDiagnostic).toEqual({stage:"COPY_SCRIPT",category:"COPY_DESTINATION_FAILED",location:null});expect(result.stdout.copy).toHaveLength(4);excluded(result);
});

const markerStream=(ids:readonly string[])=>streams(ids.flatMap(id=>[`NALANDA_NATIVE_SCENARIO:BEGIN:${id}`,`NALANDA_NATIVE_SCENARIO:PASS:${id}`]).join("\n"));
it("requires original ordered A/B/C/F/D/E/G/H markers plus actual process success",()=>{
 const full=appleScenarioMarkers(markerStream(nativeScenarios),Buffer.alloc(0),true);expect(full.status).toBe("OBSERVED");expect(full.scenarios.map(r=>r.scenario)).toEqual(nativeScenarios);expect(full.scenarios.every(r=>r.assertion==="PASS")).toBe(true);
 const partial=appleScenarioMarkers(streams(markerStream(nativeScenarios.slice(0,2)).toString()+`\nNALANDA_NATIVE_SCENARIO:BEGIN:${nativeScenarios[2]}`),Buffer.alloc(0),false);expect(partial.scenarios.map(r=>r.assertion)).toEqual(["PASS","PASS","NOT_COMPLETED"]);
 expect(appleScenarioMarkers(markerStream(nativeScenarios.slice(0,2)),Buffer.alloc(0),true).status).toBe("MISSING_REQUIRED_MARKERS");
 for(const ids of [[nativeScenarios[1],nativeScenarios[0]],[nativeScenarios[0],nativeScenarios[0]]])expect(appleScenarioMarkers(markerStream(ids),Buffer.alloc(0),false).status).toBe("INVALID_PROTOCOL");
 expect(appleScenarioMarkers(markerStream([nativeScenarios[0]]),markerStream([nativeScenarios[1]]),false).status).toBe("UNAVAILABLE_CROSS_STREAM_ORDER");expect(appleScenarioMarkers(streams(`NALANDA_NATIVE_SCENARIO:${secret}`),Buffer.alloc(0),false).scenarios).toEqual([]);
});

it.each([
 ["PIN_UNIQUE","PIN_FIELD_UNIQUE"], ["PIN_FOCUS","PIN_FIELD_FOCUS"], ["PIN_TEXT","PIN_INPUT"], ["PIN_BACK","PIN_IME_DISMISS"],
 ["UNLOCK_MISSING","CONTROL_UNLOCK_RESOLVE"], ["UNLOCK_DISABLED","CONTROL_UNLOCK_RESOLVE"], ["UNLOCK_TAP","CONTROL_UNLOCK_ACTIVATE"],
 ["WORKSPACE_MISSING","STATE_WORKSPACE_WAIT"], ["WORKSPACE_TAP","CONTROL_WORKSPACE_ACTIVATE"],
 ["RECENT_MISSING","STATE_RECENT_DRAFTS_WAIT"], ["QUEUE_MISSING","STATE_EMPTY_QUEUE_WAIT"], ["BANNER_MISSING","STATE_NO_REMOTE_BANNER_WAIT"],
])("localizes C source-only failure %s to %s",async(condition,predicate)=>{
 vi.useFakeTimers();const a=new LegacyImeFixture("source-only-adb","emulator-5580",root);a.beginScenario();
 const xml=()=>`<hierarchy><node package="${appId}" class="android.webkit.WebView" bounds="[0,0][100,100]"/>`+
  (condition==="PIN_UNIQUE"?"":`<node package="${appId}" class="android.widget.EditText" password="true" bounds="[0,0][10,10]" text="${pin}"/>`)+
  (condition==="UNLOCK_MISSING"?"":`<node package="${appId}" text="Unlock app" clickable="true" enabled="${condition==="UNLOCK_DISABLED"?"false":"true"}" bounds="[20,0][30,10]"/>`)+
  (condition==="WORKSPACE_MISSING"?"":`<node package="${appId}" text="Workspace" clickable="true" enabled="true" bounds="[40,0][50,10]"/>`)+
  (condition==="RECENT_MISSING"?"":`<node package="${appId}" class="android.widget.TextView" text="Recent drafts"/>`)+
  (condition==="QUEUE_MISSING"?"":`<node package="${appId}" class="android.widget.TextView" text="0 items"/>`)+
  (condition==="BANNER_MISSING"?"":`<node package="${appId}" text="No remote server is configured."/>`)+"</hierarchy>";
 a.run=async args=>{
  if(args.includes("cat"))return xml();
  const tap=args[1]==="input"&&args[2]==="tap"?args[3]:null;
  if((condition==="PIN_FOCUS"&&tap==="5")||(condition==="PIN_TEXT"&&args[2]==="text")||(condition==="PIN_BACK"&&args.includes("KEYCODE_BACK"))||(condition==="UNLOCK_TAP"&&tap==="25")||(condition==="WORKSPACE_TAP"&&tap==="45"))throw Error("QA_PROCESS_FAILED_OR_CANCELLED");
  return "";
 };
 const result=(async()=>{try{await a.unlock(pin,"C_UNLOCK");await a.text("0 items");await a.text("No remote server is configured.");return null;}catch(e){return a.failure(e);}})();
 await vi.runAllTimersAsync();const diagnostic=await result;expect(diagnostic?.predicate).toBe(predicate);excluded(diagnostic);
 if(["WORKSPACE_MISSING","RECENT_MISSING","QUEUE_MISSING","BANNER_MISSING"].includes(condition)){expect(diagnostic?.negativePredicateObservations).toBeGreaterThan(0);expect(diagnostic?.successfulTrees).toBeGreaterThan(0);expect(diagnostic?.acquisitionFailures).toBe(0);}
});

// Failure-only finite observations. Markers describe shell entry/exit, not device acceptance.
function appleControllerDiagnostic(result:{error?:unknown;status:number|null;signal:string|null;stderr:unknown},elapsedMs:number) {
 const errorCodes=["ETIMEDOUT","ENOENT","EACCES","EPERM","ENOBUFS","ENOMEM","EAGAIN","EINVAL","E2BIG","ENAMETOOLONG"];
 const signals=["SIGTERM","SIGKILL","SIGINT","SIGABRT","SIGBREAK"];
 const markerNames=["SHELL_ENTER","PHONE","TABLET","LOOP_EXIT"];
 const code=typeof result.error==="object"&&result.error!==null&&"code" in result.error&&typeof result.error.code==="string"?result.error.code:null;
 const lines=(typeof result.stderr==="string"?result.stderr:"").split(/\r?\n/).filter(line=>line.startsWith("NATIVE_TEST_CONTROLLER:"));
 const markers=lines.map(line=>markerNames.indexOf(line.slice("NATIVE_TEST_CONTROLLER:".length)));
 const valid=markers.length<=4&&markers.every((value,index)=>value>=0&&(index===0?value===0:value>markers[index-1])&&(value!==2||markers[index-1]===1));
 const finite=(value:number,max:number)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
 return {errorCode:result.error!==undefined?(code!==null&&errorCodes.includes(code)?code:"UNKNOWN"):null,status:result.status===null?null:finite(result.status,4294967295),signal:result.signal===null?null:signals.includes(result.signal)?result.signal:"UNKNOWN",elapsedMs:finite(elapsedMs,1_000_000_000),markerProtocol:!markers.length?"UNAVAILABLE":valid?"OBSERVED":"INVALID",knownMarkerCount:Math.min(1000,markers.filter(value=>value>=0).length),shellEntered:valid&&markers.includes(0),phoneEntered:valid&&markers.includes(1),tabletEntered:valid&&markers.includes(2),shellExitObserved:valid&&markers.includes(3)};
}

const appleControllerShellQuote=(value:string)=>"'"+value.replaceAll("'","'\"'\"'")+"'";
const appleControllerProcess=(exit=0)=>({exit,signal:null,durationMs:1,timedOut:false,cancelled:false,startupFailed:false,outputLimit:false,terminationFailed:false,closed:true});
function appleControllerSummary(kind:"phone"|"tablet",exit:number):any {
 return {platform:"IOS",targetKind:kind,status:exit===0?"PASS":"FAILED",evidenceRetention:"LOCAL_PRIVATE",identity:{source:"a".repeat(40),tree:"b".repeat(40),packageHash:"c".repeat(64),run:1234,attempt:1},authenticated:false,physical:false,buildProcess:appleControllerProcess(),cleanup:"VERIFIED",cleanupFailure:{status:"VERIFIED",initialState:"Booted",shutdownCommand:"PASS",shutdownState:"Shutdown",deleteCommand:"PASS",finalState:"ABSENT",cause:null,shutdownProcess:appleControllerProcess(),deleteProcess:appleControllerProcess(),lastProcess:{stage:"ios-cleanup-readback",process:appleControllerProcess(),cause:null}},failure:exit===0?null:{operation:"ios-real-ui-journey",cause:"IOS_XCODE_STAGE_FAILED",process:appleControllerProcess(1),childFailure:{stage:"ios-real-ui-journey",cause:"CHILD_EXIT_FAILED"}},observedChildFailure:exit===0?null:{stage:"ios-real-ui-journey",cause:"CHILD_EXIT_FAILED"}};
}
function appleControllerRun(phone:number,tablet:number,variant="ordinary") {
 // Run the installed Bash directly so the deadline and termination target the shell,
 // without Git for Windows' extra launcher process. No alternate shell or retry.
 const bash=process.platform==="win32"?"C:\\Program Files\\Git\\usr\\bin\\bash.exe":"/bin/bash";expect(existsSync(bash)).toBe(true);
 const workflow=readFileSync(".github/workflows/cross-platform-apps.yml","utf8");
 const extracted=workflow.match(/^          native_status=0\r?\n[\s\S]*?^          exit "\$native_status"/m)?.[0];expect(extracted).toBeTruthy();const loop=extracted!.replace(/^ {10}/gm,"");
 const target=path.join(root,`apple-loop-${phone}-${tablet}-${variant}`);mkdirSync(path.join(target,"tmp/platform-review"),{recursive:true});
 const first=appleControllerSummary("phone",phone);
 if(variant==="unreconciled")first.cleanup="UNRECONCILED";
 if(variant==="unclosed")first.failure.process.closed=false;
 if(variant==="termination")first.failure.process.terminationFailed=true;
 if(variant==="unknown-cause")first.failure.cause="IOS_LOCAL_OPERATION_UNKNOWN";
 if(variant==="missing-process")first.failure.process=null;
 if(variant==="unknown-operation")first.failure.operation="ios-unknown-operation";
 if(variant==="zero-process")first.failure.process=appleControllerProcess();
 if(variant==="closed-timeout"){
  first.failure={operation:"ios-boot-readiness",cause:"IOS_CHILD_OPERATION_FAILED",process:{...appleControllerProcess(),exit:null,signal:"SIGTERM",timedOut:true},childFailure:{stage:"ios-boot-readiness",cause:"CHILD_TIMEOUT"}};
  first.observedChildFailure={stage:"ios-boot-readiness",cause:"CHILD_TIMEOUT"};
  first.buildProcess=null;
 }
 if(variant==="pass-unclosed-build"||variant==="failed-unclosed-build")first.buildProcess.closed=false;
 if(variant==="pass-termination-build")first.buildProcess.terminationFailed=true;
 if(variant==="missing-build")delete first.buildProcess;
 if(variant==="last-readback-timeout")first.cleanupFailure.lastProcess.process.timedOut=true;
 if(variant==="failed-cleanup-success-process"||variant==="closed-delete-failure"){first.cleanupFailure.deleteCommand="FAILED";first.cleanupFailure.cause="IOS_DELETE_COMMAND_FAILED";}
 if(variant==="closed-delete-failure")first.cleanupFailure.deleteProcess.exit=1;
 if(variant==="signalled-readback")first.cleanupFailure.lastProcess.process.signal="SIGTERM";
 if(variant==="wrong-source")first.identity.source="d".repeat(40);
 if(variant==="authenticated")first.authenticated=true;
 if(variant==="physical")first.physical=true;
 if(variant==="unknown-cleanup")first.cleanup="UNKNOWN";
 if(variant==="unknown-field")first.unknownField=secret;
 if(variant==="pass-exit1")first.status="PASS";
 if(variant==="failed-exit0")first.status="FAILED";
 let phoneText=JSON.stringify(first)+"\n";
 if(variant==="empty")phoneText="";
 if(variant==="malformed")phoneText=secret+"\n";
 if(variant==="oversized")phoneText=secret+"x".repeat(131073)+"\n";
 if(variant==="duplicate")phoneText=phoneText.replace('"cleanup":"VERIFIED"','"cleanup":"VERIFIED","cleanup":"VERIFIED"');
 if(variant==="extra-json")phoneText+=JSON.stringify({privateCanary:secret})+"\n";
 // The stub emits only fixed synthetic bytes with Bash's printf. Keep the real
 // Node admission heredoc intact and avoid launching a separate cat per profile.
 const tabletText=JSON.stringify(appleControllerSummary("tablet",tablet))+"\n";
 const remove=process.platform==="win32"?"/usr/bin/rm":"rm";
 const missing=variant==="missing"?`${remove} -f tmp/platform-review/native-1b-ios-phone-summary.json || return 99; `:"";
 const fake=`set -euo pipefail\nprintf '%s\\n' 'NATIVE_TEST_CONTROLLER:SHELL_ENTER' >&2\ntrap 'printf "%s\\n" "NATIVE_TEST_CONTROLLER:LOOP_EXIT" >&2' EXIT\nAPP_PATH=source-only.app\nAPP_SHA=${"c".repeat(64)}\nSOURCE_SHA=${"a".repeat(40)}\nSOURCE_TREE=${"b".repeat(40)}\nGITHUB_RUN_ID=1234\nGITHUB_RUN_ATTEMPT=1\nRUNNER_TEMP=source-only\nnode() {\n if [[ "$1" == "--input-type=module" ]]; then command ${appleControllerShellQuote(process.execPath.replaceAll("\\","/"))} "$@"; return; fi\n local kind=unknown\n while (( $# )); do\n  if [[ "$1" == "--target-kind" ]]; then kind="$2"; break; fi\n  shift\n done\n if [[ "$kind" == "phone" ]]; then printf '%s\\n' 'NATIVE_TEST_CONTROLLER:PHONE' >&2; fi\n if [[ "$kind" == "tablet" ]]; then printf '%s\\n' 'NATIVE_TEST_CONTROLLER:TABLET' >&2; fi\n printf '%s\\n' "$kind" >> attempts\n if [[ "$kind" == "phone" ]]; then printf '%s' ${appleControllerShellQuote(phoneText)} || return 99; ${missing}return ${phone}; fi\n if [[ "$kind" == "tablet" ]]; then printf '%s' ${appleControllerShellQuote(tabletText)} || return 99; return ${tablet}; fi\n return 99\n}\n`;
 // Preserve the heredoc bytes: Windows -c argument transport changes this script.
 writeFileSync(path.join(target,"controller.sh"),fake+loop,"utf8");
 const started=performance.now();const result=spawnSync(bash,["--noprofile","--norc","controller.sh"],{cwd:target,encoding:"utf8",timeout:5000,windowsHide:true});
 const attemptsPath=path.join(target,"attempts"),attemptsFilePresent=existsSync(attemptsPath);
 // A pre-entry spawn failure must reach the existing finite assertion diagnostic;
 // reading an absent journal here would replace it with an unrelated ENOENT.
 const diagnostic=JSON.stringify({...appleControllerDiagnostic(result,Math.round(performance.now()-started)),attemptsFilePresent});
 return {target,result,diagnostic,attempts:attemptsFilePresent?readFileSync(attemptsPath,"utf8").trim().split(/\r?\n/):[],phoneSha256:createHash("sha256").update(phoneText).digest("hex"),tabletSha256:createHash("sha256").update(tabletText).digest("hex")};
}
it.each([[0,0,0],[1,0,1],[0,1,1],[1,1,1]])("executes both independent Apple targets and preserves aggregate exit (%i,%i)", (phone,tablet,expected)=>{
 const f=appleControllerRun(phone,tablet);
 expect(f.result.error===undefined,f.diagnostic).toBe(true);expect(f.result.status,f.diagnostic).toBe(expected);expect(f.attempts,f.diagnostic).toEqual(["phone","tablet"]);expect(f.result.stdout).toBe("");
 expect(existsSync(path.join(f.target,"tmp/platform-review/native-1b-ios-phone-summary.json"))).toBe(true);expect(existsSync(path.join(f.target,"tmp/platform-review/native-1b-ios-tablet-summary.json"))).toBe(true);
 for(const [kind,digest] of [["phone",f.phoneSha256],["tablet",f.tabletSha256]] as const){
  const summary=readFileSync(path.join(f.target,`tmp/platform-review/native-1b-ios-${kind}-summary.json`));
  expect(createHash("sha256").update(summary).digest("hex")).toBe(digest);
 }
});
it("APPLE_ADMISSION: a naturally closed timeout with verified owned cleanup still admits the independent tablet",()=>{
 const f=appleControllerRun(1,0,"closed-timeout");
 expect(f.result.error===undefined,f.diagnostic).toBe(true);expect(f.result.status,f.diagnostic).toBe(1);expect(f.attempts,f.diagnostic).toEqual(["phone","tablet"]);expect(f.result.stdout).toBe("");
});
it("APPLE_ADMISSION: a closed failed delete with successful owned ABSENT readback preserves verified cleanup",()=>{
 const f=appleControllerRun(0,0,"closed-delete-failure");
 expect(f.result.error===undefined,f.diagnostic).toBe(true);expect(f.result.status,f.diagnostic).toBe(0);expect(f.attempts,f.diagnostic).toEqual(["phone","tablet"]);expect(f.result.stdout).toBe("");
});
it.each(["unreconciled","unclosed","termination","missing","empty","malformed","oversized","duplicate","extra-json","wrong-source","authenticated","physical","unknown-cleanup","unknown-field","pass-exit1","failed-exit0","unknown-cause","missing-process","unknown-operation","zero-process","pass-unclosed-build","pass-termination-build","missing-build","failed-unclosed-build","last-readback-timeout","failed-cleanup-success-process","signalled-readback"])("APPLE_ADMISSION: refuses %s before any tablet native effect without emitting raw summary data",variant=>{
 const phone=["failed-exit0","pass-unclosed-build","pass-termination-build","missing-build","failed-cleanup-success-process"].includes(variant)?0:1,f=appleControllerRun(phone,0,variant);
 expect(f.result.error===undefined,f.diagnostic).toBe(true);expect(f.result.status,f.diagnostic).toBe(1);expect(f.attempts,f.diagnostic).toEqual(["phone"]);expect(f.result.stdout).toBe("");expect(f.result.stderr).toContain("IOS_PROFILE_FAMILY_ADMISSION_REFUSED");
 const firstFile=path.join(f.target,"tmp/platform-review/native-1b-ios-phone-summary.json");if(variant!=="missing")expect(createHash("sha256").update(readFileSync(firstFile)).digest("hex")).toBe(f.phoneSha256);
 else expect(existsSync(firstFile)).toBe(false);
 expect(existsSync(path.join(f.target,"tmp/platform-review/native-1b-ios-tablet-summary.json"))).toBe(false);for(const value of [secret,pin,hostPath])expect(f.result.stderr).not.toContain(value);
});

it("drops unknown process/identity/version fields and arbitrary signal/version strings",()=>{
 const safe=processMetadata({...observation(),signal:secret,unknownField:secret} as ProducerProcessObservation);expect(safe.signal).toBe("UNKNOWN");excluded(safe);
 const identity=nativeIdentity({source:"a".repeat(40),tree:"b".repeat(40),packageHash:"c".repeat(64),run:"37217435807",attempt:"1",unknownField:secret} as Parameters<typeof nativeIdentity>[0]);expect(identity.run).toBe(37217435807);excluded(identity);
 expect(nativeVersions(`Android Debug Bridge version 1.0.41\n${hostPath}`,`Xcode 16.2\nBuild version ${secret}`,"18.2")).toEqual({adb:"1.0.41",xcode:"16.2",iosRuntime:"18.2",application:"0.1.0"});excluded(nativeVersions(secret,hostPath,pin));
});

const apkMetadata="sdkVersion:'24'\nnative-code: 'x86_64'\n";
it.each(["Streamed","Incremental","Push"])("projects only actual fixed Android %s install markers",mode=>{
 const result=androidInstallProjection(streams(`${hostPath}\n${pin}\nPerforming ${mode} Install\n${secret}\nSuccess\n`),streams(`adb: failed to install ${hostPath}: Failure [INSTALL_FAILED_INVALID_APK: ${secret}]`));
 expect(result).toEqual({mode:mode.toUpperCase(),reportedSuccess:true,knownFailureCodes:["INSTALL_FAILED_INVALID_APK"]});excluded(result);
});
it("keeps absent/conflicting/embedded install markers finite and unknown codes private",()=>{
 const unknown=androidInstallProjection(streams(`${secret} Performing Streamed Install\nSuccess ${pin}\nINSTALL_FAILED_PRIVATE_${secret}`),Buffer.alloc(0));expect(unknown).toEqual({mode:"UNKNOWN",reportedSuccess:false,knownFailureCodes:[]});excluded(unknown);
 const conflict=androidInstallProjection(streams("Performing Streamed Install\n"),streams("Performing Incremental Install\n"));expect(conflict.mode).toBe("AMBIGUOUS");excluded(conflict);
});
it("retains observed install progress separately from the actual timeout and cleanup verdict",()=>{
 const dir=path.join(root,"finite-install-progress");mkdirSync(dir);const recorder=processRecorder(dir);
 recorder.observe({...observation("android-install"),stdout:streams(`Performing Streamed Install\n${pin} ${secret}`),stderr:streams(hostPath),timedOut:true,exit:null,signal:"SIGTERM",durationMs:30528});
 expect(recorder.failure()).toEqual({stage:"android-install",cause:"CHILD_TIMEOUT"});expect(recorder.installation()).toEqual({mode:"STREAMED",reportedSuccess:false,knownFailureCodes:[]});expect(recorder.outcome("android-install")).toMatchObject({timedOut:true,closed:true});excluded({failure:recorder.failure(),installation:recorder.installation()});
 recorder.observe({...observation("android-uninstall"),exit:0,stdout:streams("Success"),stderr:Buffer.alloc(0)});expect(recorder.installation()?.reportedSuccess).toBe(false);expect(recorder.failure()?.cause).toBe("CHILD_TIMEOUT");
});
const androidReplies:Record<string,string>={"get-state":"device\n","shell getprop ro.kernel.qemu":"1\n","emu avd name":"native_1b_phone\nOK\n","shell getprop sys.boot_completed":"1\n","shell getprop ro.build.version.sdk":"35\n","shell getprop ro.product.cpu.abi":"x86_64\n","shell pm path android":"package:/system/framework/framework-res.apk\n",[`shell pm list packages ${appId}`]:"","install owned-debug.apk":"Performing Streamed Install\nSuccess\n"};
it.each([
 ["get-state","offline","SETUP_ADB_TARGET","ANDROID_EXACT_EMULATOR_NOT_READY"],
 ["shell getprop ro.kernel.qemu","0","SETUP_EMULATOR_RUNTIME","ANDROID_EXACT_EMULATOR_NOT_READY"],
 ["emu avd name",secret,"SETUP_OWNED_AVD","ANDROID_EMULATOR_OWNERSHIP_REFUSED"],
 ["shell getprop sys.boot_completed","0","SETUP_BOOT_COMPLETED","ANDROID_BOOT_NOT_COMPLETED"],
 ["shell getprop ro.build.version.sdk","34","SETUP_API_ABI","ANDROID_RUNTIME_API_OR_ABI_REFUSED"],
 ["shell getprop ro.product.cpu.abi",secret,"SETUP_API_ABI","ANDROID_RUNTIME_API_OR_ABI_REFUSED"],
 ["shell pm path android",secret,"SETUP_PACKAGE_MANAGER","ANDROID_PACKAGE_MANAGER_NOT_RESPONSIVE"],
 [`shell pm list packages ${appId}`,`package:${appId}`,"SETUP_EMPTY_SANDBOX","ANDROID_EXISTING_APP_SANDBOX_REFUSED"],
])("stops Android setup at first condition %s before any installation",async(key,value,predicate,cause)=>{
 const a=new Android("source-only-adb","emulator-5580",root),setup=androidSetupEvidence(),calls:string[]=[];
 a.run=async args=>{const command=args.join(" ");calls.push(command);return command===key?value:androidReplies[command];};
 const failure=await installReadyAndroid(a,apkMetadata,"owned-debug.apk",setup).then(()=>{throw Error("unexpected-source-success");},e=>a.failure(e));
 expect(failure).toMatchObject({predicate,cause});expect(setup.installAttempts).toBe(0);expect(calls.at(-1)).toBe(key);expect(calls.some(c=>c.startsWith("install "))).toBe(false);excluded({failure,setup});
});
it.each(["sdkVersion:'36'\nnative-code: 'x86_64'","sdkVersion:'24'\nnative-code: 'arm64-v8a'",`sdkVersion:'${pin}'\nnative-code: '${secret}'`])("refuses actual package/API/ABI mismatches before contacting PackageManager: %s",async metadata=>{
 const a=new Android("source-only-adb","emulator-5580",root),setup=androidSetupEvidence(),calls:string[]=[];a.run=async args=>{const key=args.join(" ");calls.push(key);return androidReplies[key];};
 await expect(installReadyAndroid(a,metadata,"owned-debug.apk",setup)).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(calls.some(c=>c.includes("pm ")||c.startsWith("install "))).toBe(false);excluded(setup);
});
it("verifies responsive PackageManager then installs the exact package once without increasing the child cap",async()=>{
 const a=new Android("source-only-adb","emulator-5580",root),setup=androidSetupEvidence(),calls:string[]=[];a.run=async args=>{const key=args.join(" ");calls.push(key);return androidReplies[key];};
 await installReadyAndroid(a,apkMetadata,"owned-debug.apk",setup);expect(setup).toMatchObject({api:35,abi:"x86_64",minimumApi:24,packageAbis:["x86_64"],packageManagerResponsive:true,sandboxAbsent:true,installAttempts:1,installed:true});
 expect(calls.indexOf("shell pm path android")).toBeLessThan(calls.indexOf("install owned-debug.apk"));
 await expect(installReadyAndroid(a,apkMetadata,"owned-debug.apk",setup)).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(calls.filter(c=>c.startsWith("install "))).toEqual(["install owned-debug.apk"]);expect(setup.installAttempts).toBe(1);excluded(setup);
});
it("localizes an installation child failure separately from readiness and never launches a journey",async()=>{
 const a=new Android("source-only-adb","emulator-5580",root),setup=androidSetupEvidence(),calls:string[]=[];a.run=async args=>{const key=args.join(" ");calls.push(key);if(args[0]==="install")throw Error("QA_PROCESS_FAILED_OR_CANCELLED");return androidReplies[key];};
 const failure=await installReadyAndroid(a,apkMetadata,"owned-debug.apk",setup).then(()=>{throw Error("unexpected-source-success");},e=>a.failure(e));expect(failure).toMatchObject({predicate:"SETUP_EXACT_PACKAGE_INSTALL",kind:"CHILD_PROCESS",lastMilestone:"SETUP_EMPTY_SANDBOX"});expect(setup).toMatchObject({installAttempts:1,installed:false,packageManagerResponsive:true});expect(calls.at(-1)).toBe("install owned-debug.apk");excluded({failure,setup});
});
const runtimeId=(version:string)=>"com.apple.CoreSimulator.SimRuntime.iOS-"+version.replaceAll(".","-");
const runtime=(version:string)=>({identifier:runtimeId(version),version,isAvailable:true});
const device=(name="iPhone 16",min="18.0.0",max="65535.255.255")=>({name,identifier:"com.apple.CoreSimulator.SimDeviceType."+name.replaceAll(" ","-"),minRuntimeVersionString:min,maxRuntimeVersionString:max});
it.each(["phone","tablet"])("selects an installed numeric SDK-aligned %s target with full version bounds",kind=>{
 const inventory={runtimes:[runtime("26.2"),runtime("18.9"),runtime("18.10")],devicetypes:[device("iPhone 17","26.0.0"),device("iPhone 16","18.0.0","18.9.0"),device("iPhone 16e"),device("iPad Air")]};
 const result=selectAppleTarget(inventory,"18.10","15.0",kind);expect(result.runtime.version).toBe("18.10");expect(result.deviceType.name).toBe(kind==="phone"?"iPhone 16e":"iPad Air");expect(result.policy).toBe("INSTALLED_SDK_ALIGNED_TARGET");
 expect(appleAvailableRuntimes({...inventory,runtimes:[...inventory.runtimes,runtime(secret),{...runtime("18.5"),isAvailable:false}]})).toEqual(["18.9","18.10","26.2"]);
});
it.each(["NO_SDK_ALIGNED_RUNTIME","APP_MIN_TOO_NEW","DEVICE_MINOR_MIN","DEVICE_MAX","MISSING_BOUNDS","FOREIGN_FAMILY","MALFORMED_VERSION","OVERSIZE"])("fails closed on Apple selection prerequisite %s",condition=>{
 const inventory={runtimes:[runtime("18.5")],devicetypes:[device()]};let sdk="18.5",minimum="15.0";
 if(condition==="NO_SDK_ALIGNED_RUNTIME")inventory.runtimes=[runtime("26.2")];if(condition==="APP_MIN_TOO_NEW")minimum="18.6";
 if(condition==="DEVICE_MINOR_MIN")inventory.devicetypes=[device("iPhone 16","18.6.0")];if(condition==="DEVICE_MAX")inventory.devicetypes=[device("iPhone 16","18.0.0","18.4.9")];
 if(condition==="MISSING_BOUNDS")delete (inventory.devicetypes[0] as any).maxRuntimeVersionString;if(condition==="FOREIGN_FAMILY")inventory.devicetypes=[device("iPad Air")];if(condition==="MALFORMED_VERSION")sdk=secret;if(condition==="OVERSIZE")inventory.runtimes=Array.from({length:101},()=>runtime("18.5"));
 expect(()=>selectAppleTarget(inventory,sdk,minimum,"phone")).toThrow(/^IOS_/);
});
const ownedId="12345678-1234-1234-1234-123456789abc",ownedName="nalanda-native-source-only-phone",ownedRuntime=runtimeId("18.5");
const ownedInventory=(state:string,name=ownedName)=>({devices:{[ownedRuntime]:[{udid:ownedId,name,state}]}});
it("requires exact created ID/name/runtime for finite owned-state readback",()=>{
 expect(appleOwnedState(ownedInventory("Booted"),ownedId,ownedRuntime,ownedName)).toBe("Booted");expect(appleOwnedState({devices:{}},ownedId,ownedRuntime,ownedName)).toBe("ABSENT");
 expect(appleOwnedState(ownedInventory(secret),ownedId,ownedRuntime,ownedName)).toBe("UNKNOWN");
 expect(()=>appleOwnedState(ownedInventory("Booted",secret),ownedId,ownedRuntime,ownedName)).toThrow("IOS_OWNED_STATE_UNVERIFIED");expect(()=>appleOwnedState(ownedInventory("Booted"),ownedId,runtimeId("26.2"),ownedName)).toThrow("IOS_OWNED_STATE_UNVERIFIED");
 expect(()=>appleOwnedState({devices:{[ownedRuntime]:[...ownedInventory("Booted").devices[ownedRuntime],...ownedInventory("Booted").devices[ownedRuntime]]}},ownedId,ownedRuntime,ownedName)).toThrow("IOS_OWNED_STATE_UNVERIFIED");
});
it.each(["light","dark"] as const)("checks actual %s appearance through target-specific read/write/readback",async mode=>{
 const setup=appleSetupEvidence(),calls:string[][]=[];await verifyAppleAppearance(async(stage,args)=>{calls.push(args);return stage.endsWith("-read")?(mode==="light"?"dark":"light"):stage.endsWith("-readback")?mode:"";},ownedId,mode,setup);
 expect(calls).toEqual([["simctl","ui",ownedId,"appearance"],["simctl","ui",ownedId,"appearance",mode],["simctl","ui",ownedId,"appearance"]]);expect(setup[mode]).toMatchObject({writePassed:true,verified:true});excluded(setup);
});
it.each(["READ_UNKNOWN","READ_CHILD_FAILED","WRITE_CHILD_FAILED","READBACK_MISMATCH"])("retains Apple appearance's first failed condition %s without proceeding",async condition=>{
 const setup=appleSetupEvidence(),calls:string[]=[];
 const action=verifyAppleAppearance(async stage=>{calls.push(stage);if(condition==="READ_UNKNOWN"&&stage.endsWith("-read"))return secret;if(condition==="READ_CHILD_FAILED"&&stage.endsWith("-read")||condition==="WRITE_CHILD_FAILED"&&stage==="ios-theme")throw Error("NATIVE_OPERATION_FAILED:IOS_THEME");return stage.endsWith("-readback")&&condition==="READBACK_MISMATCH"?"dark":"light";},ownedId,"light",setup);
 await expect(action).rejects.toThrow();expect(setup.light.verified).toBe(false);expect(calls).toHaveLength(condition.startsWith("READ_")?1:condition==="WRITE_CHILD_FAILED"?2:3);excluded(setup);
});
it.each(["PASS","CLOSED_SHUTDOWN_FAILED","STILL_BOOTED","UNSETTLED","DELETE_FAILED_ABSENT","DELETE_FAILED_PRESENT"])("separates owned simulator cleanup state from child closure: %s",async condition=>{
 const calls:string[]=[];let unsettled=condition==="UNSETTLED";
 const result=await cleanupAppleTarget(async stage=>{calls.push(stage);if(stage==="ios-cleanup-ownership-readback")return JSON.stringify(ownedInventory("Booted"));if(stage==="ios-owned-shutdown"&&condition==="CLOSED_SHUTDOWN_FAILED")throw Error(secret);if(stage==="ios-owned-delete"&&condition.startsWith("DELETE_FAILED"))throw Error(secret);if(stage==="ios-shutdown-readback")return JSON.stringify(ownedInventory(condition==="STILL_BOOTED"?"Booted":"Shutdown"));if(stage==="ios-cleanup-readback")return JSON.stringify(condition==="DELETE_FAILED_PRESENT"?ownedInventory("Shutdown"):{devices:{}});return "";},ownedId,ownedRuntime,ownedName,()=>unsettled);
 expect(result.status).toBe(["STILL_BOOTED","UNSETTLED","DELETE_FAILED_PRESENT"].includes(condition)?"UNRECONCILED":"VERIFIED");
 if(condition==="UNSETTLED")expect(calls).toEqual([]);else expect(calls.filter(c=>c==="ios-owned-shutdown")).toHaveLength(1);
 if(condition==="STILL_BOOTED")expect(calls).not.toContain("ios-owned-delete");if(condition==="CLOSED_SHUTDOWN_FAILED")expect(result).toMatchObject({shutdownCommand:"FAILED",shutdownState:"Shutdown",finalState:"ABSENT",cause:"IOS_SHUTDOWN_COMMAND_FAILED"});if(condition.startsWith("DELETE_FAILED"))expect(result.deleteCommand).toBe("FAILED");excluded(result);
});
it.each(["FOREIGN_NAME","FOREIGN_RUNTIME","DUPLICATE_ID","UNKNOWN_STATE","ABSENT"])("never mutates an unverified Apple cleanup target: %s",async condition=>{
 let inventory:any=ownedInventory("Booted");if(condition==="FOREIGN_NAME")inventory=ownedInventory("Booted",secret);if(condition==="FOREIGN_RUNTIME")inventory={devices:{[runtimeId("26.2")]:inventory.devices[ownedRuntime]}};if(condition==="DUPLICATE_ID")inventory.devices[ownedRuntime].push({...inventory.devices[ownedRuntime][0]});if(condition==="UNKNOWN_STATE")inventory=ownedInventory(secret);if(condition==="ABSENT")inventory={devices:{}};
 const calls:string[]=[];const result=await cleanupAppleTarget(async stage=>{calls.push(stage);return JSON.stringify(inventory);},ownedId,ownedRuntime,ownedName,()=>false);
 expect(calls).toEqual(["ios-cleanup-ownership-readback"]);expect(result).toMatchObject({status:"UNRECONCILED",shutdownCommand:"NOT_EXECUTED",deleteCommand:"NOT_EXECUTED",cause:"IOS_CLEANUP_OWNERSHIP_UNVERIFIED"});excluded(result);
});
it("does not repeat shutdown for an already-shutdown verified owned target",async()=>{
 const calls:string[]=[];const result=await cleanupAppleTarget(async stage=>{calls.push(stage);return JSON.stringify(stage==="ios-cleanup-readback"?{devices:{}}:ownedInventory("Shutdown"));},ownedId,ownedRuntime,ownedName,()=>false);
 expect(result).toMatchObject({status:"VERIFIED",initialState:"Shutdown",shutdownCommand:"NOT_EXECUTED",shutdownState:"Shutdown",finalState:"ABSENT"});expect(calls).not.toContain("ios-owned-shutdown");
});
it.each([
 {label:"HISTORICAL_UNIVERSAL",abis:"'arm64-v8a' 'x86_64'"},
 {label:"FOUR_ARCHITECTURES",abis:"'arm64-v8a' 'armeabi-v7a' 'x86' 'x86_64'"},
 {label:"DUPLICATE_ARCHITECTURE",abis:"'x86_64' 'x86_64'"},
 {label:"UNRECOGNIZED_ARCHITECTURE",abis:`'x86_64' '${secret}'`},
 {label:"MALFORMED_TRAILING_DATA",abis:"'x86_64' trailing"},
])("refuses $label APK ABI scope before any package-manager or install effect",async({abis})=>{
 const a=new Android("source-only-adb","emulator-5580",root),setup=androidSetupEvidence(),calls:string[]=[];
 a.run=async args=>{const key=args.join(" ");calls.push(key);return androidReplies[key];};
 const failure=await installReadyAndroid(a,`sdkVersion:'24'\nnative-code: ${abis}\n`,"owned-debug.apk",setup).then(()=>{throw Error("unexpected-source-success");},error=>a.failure(error));
 expect(failure).toMatchObject({predicate:"SETUP_PACKAGE_COMPATIBILITY",cause:"ANDROID_PACKAGE_ABI_SCOPE_REFUSED",lastMilestone:"SETUP_API_ABI"});
 expect(calls.some(c=>c.includes("pm ")||c.startsWith("install "))).toBe(false);expect(setup.installAttempts).toBe(0);expect(setup.packageCompatible).toBe(false);excluded({failure,setup});
});
// Synthetic API usage fixtures, not recovered output from a historical runner.
const listUsage="Usage: simctl list [-j | --json] [devices|devicetypes|runtimes|pairs] [<search term>|available]\n";
it.each(["stdout","stderr"] as const)("projects advertised JSON/filter support from %s without exposing help text",stream=>{
 const data=Buffer.from(listUsage);expect(appleDeviceQuerySupport(stream==="stdout"?data:Buffer.alloc(0),stream==="stderr"?data:Buffer.alloc(0))).toBe(true);
 const output=path.join(root,"list-support-"+stream);mkdirSync(output);const recorder=processRecorder(output);
 recorder.observe({...observation("ios-device-query-support"),exit:0,stdout:stream==="stdout"?data:Buffer.alloc(0),stderr:stream==="stderr"?data:Buffer.alloc(0)});
 expect(recorder.deviceQuerySupported()).toBe(true);excluded({deviceQuerySupported:recorder.deviceQuerySupported()});
 recorder.observe({...observation("ios-device-query-support"),exit:1,stdout:data,stderr:Buffer.alloc(0)});expect(recorder.deviceQuerySupported()).toBe(false);
});
it.each([
 {label:"EMPTY",data:""},
 {label:"NO_FILTER",data:"Usage: simctl list [-j | --json] [devices]"},
 {label:"NO_JSON",data:"Usage: simctl list [devices] [<search term>|available]"},
 {label:"OTHER_COMMAND",data:"Usage: simctl delete [-j | --json] [<search term>|available]"},
 {label:"UNSTRUCTURED",data:"simctl list --json search term"},
 {label:"OVERSIZED",data:listUsage+"x".repeat(65_536)},
])("refuses $label API support rather than assuming a filter exists",({data})=>{
 expect(appleDeviceQuerySupport(Buffer.from(data),Buffer.alloc(0))).toBe(false);
});
it("binds every filtered query to the validated owned UUID and refuses shorthand or invalid IDs",()=>{
 expect(appleDeviceQuery(ownedId)).toEqual(["simctl","list","--json","devices",ownedId]);
 for(const id of ["booted","all",ownedName,secret])expect(()=>appleDeviceQuery(id)).toThrow("IOS_OWNED_TARGET_ID_INVALID");
 expect(appleQueriedOwnedState(ownedInventory("Booted"),ownedId,ownedRuntime,ownedName)).toBe("Booted");
 expect(appleQueriedOwnedState({devices:{[ownedRuntime]:[]}},ownedId,ownedRuntime,ownedName)).toBe("ABSENT");
 const source=readFileSync(path.resolve("apps/nalanda-cross-platform/tests/native/execute.ts"),"utf8");
 expect(source.indexOf('await run("ios-device-query-support"')).toBeLessThan(source.indexOf('run("ios-create-owned-target"'));
 expect(source.indexOf('setup.deviceQuery="OWNED_UUID_FILTER"')).toBeGreaterThan(source.indexOf('assert(setup.createdState==="Shutdown"'));
 expect(source.match(/appleDeviceQuery\(serial\)/g)).toHaveLength(6);
 expect(source).not.toContain('["simctl","list","devices","--json"]');
});
const foreignDevice={udid:"12345678-1234-1234-1234-123456789abd",name:"foreign-source-only",state:"Booted"};
it.each([false,true])("refuses a non-scoped inventory even when it contains the owned target: %s",includeOwned=>{
 const inventory={devices:{[ownedRuntime]:[...(includeOwned?ownedInventory("Booted").devices[ownedRuntime]:[]),foreignDevice]}};
 expect(()=>appleQueriedOwnedState(inventory,ownedId,ownedRuntime,ownedName)).toThrow("IOS_DEVICE_QUERY_SCOPE_REFUSED");
});
it.each(["ios-cleanup-ownership-readback","ios-shutdown-readback","ios-cleanup-readback"])("does not accept foreign rows at cleanup stage %s",async refusedStage=>{
 const calls:Array<{stage:string,args:string[]}>=[];
 const result=await cleanupAppleTarget(async(stage,args)=>{
  calls.push({stage,args});
  if(stage===refusedStage)return JSON.stringify({devices:{[ownedRuntime]:[foreignDevice]}});
  if(stage==="ios-cleanup-ownership-readback")return JSON.stringify(ownedInventory("Booted"));
  if(stage==="ios-shutdown-readback")return JSON.stringify(ownedInventory("Shutdown"));
  return "";
 },ownedId,ownedRuntime,ownedName,()=>false);
 expect(result.status).toBe("UNRECONCILED");
 for(const call of calls.filter(c=>c.stage.endsWith("readback")))expect(call.args).toEqual(appleDeviceQuery(ownedId));
 if(refusedStage==="ios-cleanup-ownership-readback")expect(calls.map(c=>c.stage)).toEqual([refusedStage]);
 if(refusedStage!=="ios-cleanup-readback")expect(calls.some(c=>c.stage==="ios-owned-delete")).toBe(false);
 expect(result.finalState).not.toBe("ABSENT");excluded(result);
});
it.each([
 {label:"DUPLICATE_EQUAL_ROWS",rows:"native-code: 'x86_64'\nnative-code: 'x86_64'"},
 {label:"FOREIGN_SECOND_ROW",rows:"native-code: 'x86_64'\nnative-code: 'arm64-v8a'"},
 {label:"MALFORMED_SECOND_ROW",rows:"native-code: 'x86_64'\nnative-code:"},
])("refuses $label before selecting the first APK architecture row",async({rows})=>{
 const a=new Android("source-only-adb","emulator-5580",root),setup=androidSetupEvidence(),calls:string[]=[];
 a.run=async args=>{const key=args.join(" ");calls.push(key);return androidReplies[key];};
 const failure=await installReadyAndroid(a,`sdkVersion:'24'\n${rows}\n`,"owned-debug.apk",setup).then(()=>{throw Error("unexpected-source-success");},error=>a.failure(error));
 expect(failure).toMatchObject({predicate:"SETUP_PACKAGE_COMPATIBILITY",cause:"ANDROID_PACKAGE_ABI_SCOPE_REFUSED"});
 expect(calls.some(c=>c.includes("pm ")||c.startsWith("install "))).toBe(false);expect(setup.installAttempts).toBe(0);excluded({failure,setup});
});

// NPS5A source-only discrimination of the observed C workspace-wait failure.
it.each([
 ["Unlocking…",true,"UNKNOWN"],
 ["App PIN was not accepted. 4 attempts remain before a timed lock.",false,"PIN_REJECTED"],
 ["Too many failed attempts. Try again in 30 seconds.",false,"BACKOFF"],
 ["VAULT_UNLOCK_CANCELLED",false,"CANCELLED"],
 ["APP_UNLOCK_CLEANUP_FAILED",false,"CLEANUP_FAILED"],
 ["Native secret storage is unavailable.",false,"STORAGE_UNAVAILABLE"],
 ["Unlock failed.",false,"UNLOCK_FAILED_GENERIC"],
 ["Encrypted workspace key is unavailable.",false,"WORKSPACE_KEY_UNAVAILABLE"],
 ["App lock could not finish. Close the app and contact the owner before unlocking again.",false,"LOCK_FAILED"],
] as const)("projects only the known unlock display category: %s",(message,busyObserved,observedErrorCategory)=>{
 const actual=androidState([row("Welcome back"),row(message)]);
 expect(actual.unlockView).toEqual({busyObserved,observedErrorCategory});expect(actual.states.LOCKED).toBe(true);excluded(actual);
});
it.each([
 ["Unlock failed.","UNLOCK_FAILED_GENERIC"],
 ["Encrypted workspace key is unavailable.","WORKSPACE_KEY_UNAVAILABLE"],
] as const)("projects the fixed unlock failure in a noneditable app description: %s",(message,category)=>{
 const actual=androidState([row("Welcome back"),row("",{class:"android.view.View","content-desc":message})]);
 expect(actual.unlockView).toEqual({busyObserved:false,observedErrorCategory:category});excluded(actual);
});
it.each((["Unlock failed.","Encrypted workspace key is unavailable."] as const).flatMap(message=>
 (["FOREIGN","EDITABLE","EDITABLE_FLAG","EDITABLE_OTHER_CLASS","UNRECOGNIZED_CLASS","PASSWORD","UNKNOWN_PREFIX","UNKNOWN_SUFFIX"] as const).map(condition=>({message,condition})),
))("does not classify an untrusted new unlock label: $condition / $message",({message,condition})=>{
 const node=condition==="FOREIGN"?row(message,{package:"foreign.app"}):condition==="EDITABLE"?row(message,{class:"android.widget.EditText"}):condition==="EDITABLE_FLAG"?row(message,{editable:"true"}):condition==="EDITABLE_OTHER_CLASS"?row(message,{class:"android.widget.AutoCompleteTextView"}):condition==="UNRECOGNIZED_CLASS"?row(message,{class:secret}):condition==="PASSWORD"?row(message,{password:"true"}):condition==="UNKNOWN_PREFIX"?row(secret+" "+message):row(message+" "+hostPath);
 const actual=androidState([row("Welcome back"),node,row(secret),row(pin)]);
 expect(actual.unlockView).toEqual({busyObserved:false,observedErrorCategory:"UNKNOWN"});excluded(actual);
});
it("keeps always-visible PIN help and arbitrary private unlock failures unknown",()=>{
 const actual=androidState([row("Welcome back"),row("Use an 8–12 digit app PIN."),row(secret+" "+hostPath),row(pin)]);
 expect(actual.unlockView).toEqual({busyObserved:false,observedErrorCategory:"UNKNOWN"});excluded(actual);
});
it("keeps contradictory fixed unlock failure categories ambiguous",()=>{
 const actual=androidState([row("Unlock failed."),row("Encrypted workspace key is unavailable.")]);
 expect(actual.unlockView).toEqual({busyObserved:false,observedErrorCategory:"AMBIGUOUS"});excluded(actual);
});

it.each(["FOREIGN","EDITABLE","EDITABLE_FLAG","EDITABLE_OTHER_CLASS","UNRECOGNIZED_CLASS","PASSWORD","UNKNOWN_SUFFIX","UNKNOWN_PREFIX","INVALID_COUNT"] as const)("does not admit private or unverified unlock labels: %s",condition=>{
 const exact="APP_UNLOCK_CLEANUP_FAILED";
 const node=condition==="FOREIGN"?row(exact,{package:"foreign.app"}):condition==="EDITABLE"?row(exact,{class:"android.widget.EditText"}):condition==="EDITABLE_FLAG"?row(exact,{editable:"true"}):condition==="EDITABLE_OTHER_CLASS"?row(exact,{class:"android.widget.AutoCompleteTextView"}):condition==="UNRECOGNIZED_CLASS"?row(exact,{class:secret}):condition==="PASSWORD"?row("Unlocking…",{password:"true"}):condition==="UNKNOWN_SUFFIX"?row(`${exact}: ${secret} ${hostPath}`):condition==="UNKNOWN_PREFIX"?row(`${pin} Unlocking…`):row("App PIN was not accepted. 6 attempts remain before a timed lock.");
 const actual=androidState([node,row(secret),row(pin)]);expect(actual.unlockView).toEqual({busyObserved:false,observedErrorCategory:"UNKNOWN"});excluded(actual);
});
it("keeps contradictory unlock display evidence ambiguous and deduplicates equal categories",()=>{
 expect(androidState([row("Unlocking…"),row("VAULT_UNLOCK_CANCELLED")]).unlockView).toEqual({busyObserved:true,observedErrorCategory:"AMBIGUOUS"});
 expect(androidState([row("VAULT_UNLOCK_CANCELLED"),row("APP_UNLOCK_CLEANUP_FAILED")]).unlockView.observedErrorCategory).toBe("AMBIGUOUS");
 expect(androidState([row("VAULT_UNLOCK_CANCELLED",{"content-desc":"VAULT_UNLOCK_CANCELLED"})]).unlockView.observedErrorCategory).toBe("CANCELLED");
});
it("retains the actual C wait predicate while discriminating a synthetic pending unlock",async()=>{
 vi.useFakeTimers();const a=new Android("source-only-adb","emulator-5580",root);a.beginScenario();
 a.run=async args=>args.includes("cat")?`<hierarchy><node package="${appId}" text="Welcome back"/><node package="${appId}" class="android.widget.TextView" text="Unlocking…"/><node package="${appId}" class="android.widget.EditText" password="true" text="${pin}"/></hierarchy>`:"";
 const pending=a.text("Workspace").then(()=>{throw Error("unexpected-source-success");},error=>a.failure(error));await vi.runAllTimersAsync();const actual=await pending;
 expect(actual.predicate).toBe("STATE_WORKSPACE_WAIT");expect(actual.cause).toBe("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");expect(actual.state?.unlockView).toEqual({busyObserved:true,observedErrorCategory:"UNKNOWN"});expect(actual.waitObservation?.completed).toBe(false);excluded(actual);
});

// SOURCE_WIRING_MODEL_ONLY: bind the declared copy producers to the existing
// independently consumed public input catalog. This is not an Xcode build.
function validateCopiedAppProducer(project:string) {
 const phase=project.split(/\r?\n/).find(line=>line.includes("isa = PBXShellScriptBuildPhase;"));assert(phase,"COPY_PHASE_MISSING");
 const list=(key:string)=>{const match=new RegExp(`${key} = \\((.*?)\\);`).exec(phase);assert(match,"COPY_PATH_LIST_MISSING");const values:unknown=JSON.parse(`[${match[1]}]`);assert(Array.isArray(values)&&values.every(value=>typeof value==="string"),"COPY_PATH_LIST_INVALID");return values as string[];};
 const workspace=path.resolve(root,"source-model"),derived=path.join(workspace,"derived"),sourceApp=path.join(workspace,"source-app","Nalanda School.app"),products=path.join(derived,"Build/Products/Debug-iphonesimulator");
 const expand=(value:string)=>{const expanded=value.replaceAll("$(NALANDA_SIM_APP)",sourceApp).replaceAll("$(TARGET_BUILD_DIR)",products).replaceAll("$(FULL_PRODUCT_NAME)","Nalanda School.app");assert(!expanded.includes("$("),"COPY_UNBOUND_PATH");return path.resolve(expanded);};
 const inputs=list("inputPaths").map(expand),outputs=list("outputPaths").map(expand);
 const required=appleInputBindings(workspace,derived,project).filter(binding=>binding.identity!=="SWIFT_SOURCE").map(binding=>binding.absolutePath);
 const expectedInputs=required.map(value=>path.join(sourceApp,path.basename(value)));
 assert.equal(new Set(inputs).size,inputs.length,"COPY_DUPLICATE_INPUT");assert.equal(new Set(outputs).size,outputs.length,"COPY_DUPLICATE_OUTPUT");
 assert.deepEqual([...inputs].sort(),expectedInputs.sort(),"COPY_REQUIRED_INPUT_NOT_BOUND");assert.deepEqual([...outputs].sort(),required.sort(),"COPY_REQUIRED_OUTPUT_NOT_BOUND");
 return {requiredOutputs:outputs.length};
}
it("binds both real copied-app consumer inputs to exact declared script producers",()=>{
 const project=readFileSync(path.join(process.cwd(),appleProjectSource),"utf8");expect(validateCopiedAppProducer(project)).toEqual({requiredOutputs:2});
});
it.each(["UNDECLARED","MISSING_PLIST","MISSING_EXECUTABLE","DUPLICATE_OUTPUT","FOREIGN_OUTPUT","UNBOUND_OUTPUT","MISSING_INPUT"] as const)("rejects a broken copied-app producer dependency: %s",condition=>{
 let project=readFileSync(path.join(process.cwd(),appleProjectSource),"utf8");
 if(condition==="UNDECLARED")project=project.replace(/outputPaths = \(.*?\);/,"outputPaths = ();");
 else if(condition==="MISSING_PLIST")project=project.replace('"$(TARGET_BUILD_DIR)/$(FULL_PRODUCT_NAME)/Info.plist", ',"");
 else if(condition==="MISSING_EXECUTABLE")project=project.replace(', "$(TARGET_BUILD_DIR)/$(FULL_PRODUCT_NAME)/Nalanda School"',"");
 else if(condition==="DUPLICATE_OUTPUT")project=project.replace('outputPaths = (','outputPaths = ("$(TARGET_BUILD_DIR)/$(FULL_PRODUCT_NAME)/Info.plist", ');
 else if(condition==="FOREIGN_OUTPUT")project=project.replace('"$(TARGET_BUILD_DIR)/$(FULL_PRODUCT_NAME)/Info.plist"','"$(TARGET_BUILD_DIR)/../foreign/Info.plist"');
 else if(condition==="UNBOUND_OUTPUT")project=project.replace('"$(TARGET_BUILD_DIR)/$(FULL_PRODUCT_NAME)/Info.plist"','"$(UNKNOWN_ROOT)/Info.plist"');
 else project=project.replace('"$(NALANDA_SIM_APP)/Info.plist", ',"");
 expect(project).not.toBe(readFileSync(path.join(process.cwd(),appleProjectSource),"utf8"));expect(()=>validateCopiedAppProducer(project)).toThrow();
});

it("accepts the known busy label in a noneditable app button description only",()=>{
 const actual=androidState([row("",{class:"android.widget.Button","content-desc":"Unlocking…"})]);expect(actual.unlockView).toEqual({busyObserved:true,observedErrorCategory:"UNKNOWN"});excluded(actual);
});

it.each([
 {label:"BEFORE_SHELL",stderr:"",entered:false,phone:false,tablet:false},
 {label:"BEFORE_PHONE",stderr:"NATIVE_TEST_CONTROLLER:SHELL_ENTER\n",entered:true,phone:false,tablet:false},
 {label:"DURING_PHONE",stderr:"NATIVE_TEST_CONTROLLER:SHELL_ENTER\nNATIVE_TEST_CONTROLLER:PHONE\n",entered:true,phone:true,tablet:false},
 {label:"DURING_TABLET",stderr:"NATIVE_TEST_CONTROLLER:SHELL_ENTER\nNATIVE_TEST_CONTROLLER:PHONE\nNATIVE_TEST_CONTROLLER:TABLET\n",entered:true,phone:true,tablet:true},
])("localizes a synthetic controller timeout without diagnosing its underlying cause: $label",({stderr,entered,phone,tablet})=>{
 const actual=appleControllerDiagnostic({error:{code:"ETIMEDOUT"},status:null,signal:"SIGTERM",stderr},5010);
 expect(actual).toMatchObject({errorCode:"ETIMEDOUT",status:null,signal:"SIGTERM",elapsedMs:5010,shellEntered:entered,phoneEntered:phone,tabletEntered:tablet,shellExitObserved:false});excluded(actual);
});
it.each(["UNKNOWN","DUPLICATE","REVERSED","MISSING_ENTRY","PRIVATE_SUFFIX"] as const)("refuses an invalid controller marker protocol without exposing text: %s",condition=>{
 const marker=(name:string)=>`NATIVE_TEST_CONTROLLER:${name}\n`;
 const stderr=condition==="UNKNOWN"?marker(secret):condition==="DUPLICATE"?marker("SHELL_ENTER").repeat(2):condition==="REVERSED"?marker("SHELL_ENTER")+marker("TABLET")+marker("PHONE"):condition==="MISSING_ENTRY"?marker("PHONE"):marker(`SHELL_ENTER ${pin} ${hostPath}`);
 const actual=appleControllerDiagnostic({error:{code:secret},status:-1,signal:secret,stderr},NaN);
 expect(actual).toMatchObject({errorCode:"UNKNOWN",status:null,signal:"UNKNOWN",elapsedMs:null,markerProtocol:"INVALID",shellEntered:false,phoneEntered:false,tabletEntered:false,shellExitObserved:false});excluded(actual);
});
it("records shell exit separately from missing target completion and discards unmarked private streams",()=>{
 const stderr=`${secret} ${pin} ${hostPath}\nNATIVE_TEST_CONTROLLER:SHELL_ENTER\nNATIVE_TEST_CONTROLLER:LOOP_EXIT\n`;
 const actual=appleControllerDiagnostic({status:7,signal:null,stderr},19);expect(actual).toMatchObject({errorCode:null,status:7,markerProtocol:"OBSERVED",knownMarkerCount:2,shellEntered:true,phoneEntered:false,tabletEntered:false,shellExitObserved:true});excluded(actual);
});

it("handles unavailable controller capture and nonstandard error objects without leaking or throwing",()=>{
 for(const error of [new Error(secret),{code:pin,path:hostPath,spawnargs:[secret]},null]){
  const actual=appleControllerDiagnostic({error,status:null,signal:null,stderr:null},5000);expect(actual).toMatchObject({errorCode:"UNKNOWN",markerProtocol:"UNAVAILABLE",knownMarkerCount:0,shellEntered:false});excluded(actual);
 }
});

// UNIT_OR_CONTRACT: finite synthetic log grammars, never XCTest/device evidence.
const aBegin="NALANDA_NATIVE_SCENARIO:BEGIN:A-clean-launch";
const swiftAssertion=(message:string,line=20,filename=source.absolutePath)=>filename+":"+line+": error: -[NativeJourney.NativeJourney testNoRemoteJourney] : "+message;
const journeyDiagnostic=(out:string,err="",passed=false,binding:PublicSource=source)=>appleJourneyDiagnostic(streams(out),streams(err),binding,passed);
const aEntry=(id:string)=>"NALANDA_NATIVE_A_STEP:"+id;
const aFailed="Test Case '-[NativeJourney.NativeJourney testNoRemoteJourney]' failed (12.34 seconds).";
const aSteps=["LAUNCH","WELCOME","ABSENCE","PROFILE","VERSION"];

// Only a returned value from A's one existing Welcome query is reportable.
const welcomePrefix=[aBegin,aEntry("LAUNCH"),aEntry("WELCOME")];
const welcomeFound="NALANDA_NATIVE_A_WELCOME_RETURN:FOUND",welcomeMiss="NALANDA_NATIVE_A_WELCOME_RETURN:NOT_FOUND";
it("A-WELCOME distinguishes a returned false from a generic masked failure",()=>{
 const actual=journeyDiagnostic([...welcomePrefix,welcomeMiss,secret,aFailed].join("\r\n"));
 expect(actual).toMatchObject({welcomeWaitResult:"NOT_FOUND",lastCleanLaunchStep:"WELCOME",scenarioObservation:"A-clean-launch",protocolStatus:"OBSERVED"});
 expect(actual.stdout.firstKnownDiagnostic).toEqual({category:"XCTEST_CASE_FAILED_MARKER",context:"A-clean-launch",state:"UNKNOWN",sourceBound:false});
 excluded(actual);
});
it("A-WELCOME records true without crediting a later failed assertion as a pass",()=>{
 const trace=[...welcomePrefix,welcomeFound,aEntry("ABSENCE"),aEntry("PROFILE"),swiftAssertion("XCTAssertTrue failed - Expected native state: NO REMOTE SERVER CONFIGURED"),aFailed].join("\n");
 const actual=journeyDiagnostic("",trace);
 expect(actual).toMatchObject({welcomeWaitResult:"FOUND",lastCleanLaunchStep:"PROFILE",scenarioObservation:"A-clean-launch"});
 expect(actual.stderr.firstKnownDiagnostic).toMatchObject({category:"XCTEST_EXPECTED_STATE_NOT_FOUND",state:"NO_REMOTE_PROFILE",sourceBound:true});
 expect(appleScenarioMarkers(streams(""),streams(trace),false).scenarios).toEqual([{scenario:"A-clean-launch",assertion:"NOT_COMPLETED"}]);
 excluded(actual);
});
it("A-WELCOME keeps a returned value independent of the earlier framework category",()=>{
 const actual=journeyDiagnostic([...welcomePrefix,"Error Domain=XCTestErrorDomain Code=1 UserInfo="+secret,welcomeFound,aFailed].join("\n"));
 expect(actual.welcomeWaitResult).toBe("FOUND");expect(actual.stdout.firstKnownDiagnostic?.category).toBe("FRAMEWORK_XCTEST_ERROR");excluded(actual);
});
it("A-WELCOME never infers a return from old steps or a source assertion",()=>{
 for(const rest of [[],[aEntry("ABSENCE")],[swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back")]]){
  const actual=journeyDiagnostic([...welcomePrefix,...rest,aFailed].join("\n"));
  expect(actual.welcomeWaitResult).toBe("UNKNOWN");expect(actual.lastCleanLaunchStep).toBe(rest[0]===aEntry("ABSENCE")?"ABSENCE":"WELCOME");excluded(actual);
 }
});
it("A-WELCOME refuses duplicate conflicting or contaminated return markers",()=>{
 for(const values of [[welcomeFound,welcomeFound],[welcomeFound,welcomeMiss],[welcomeMiss+secret],[secret+welcomeFound],[welcomeFound,welcomeMiss+" "],["NALANDA_NATIVE_A_WELCOME_RETURN:OTHER"]]){
  const actual=journeyDiagnostic([...welcomePrefix,...values,aFailed].join("\n"));
  expect(actual.welcomeWaitResult).toBe("UNKNOWN");expect(actual.lastCleanLaunchStep).toBe("WELCOME");excluded(actual);
 }
});
it("A-WELCOME rejects an unbracketed late or contradictory outcome",()=>{
 for(const rows of [[welcomeMiss,...welcomePrefix,aFailed],[aBegin,welcomeFound,aEntry("LAUNCH"),aEntry("WELCOME"),aFailed],
  [aBegin,aEntry("WELCOME"),welcomeMiss,aFailed],[...welcomePrefix,welcomeFound],[...welcomePrefix,aFailed,welcomeFound],
  [...welcomePrefix,aEntry("ABSENCE"),welcomeFound,aFailed],[...welcomePrefix,welcomeMiss,aEntry("ABSENCE"),aFailed],
  [...welcomePrefix,welcomeFound,swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back"),aFailed]]){
  const actual=journeyDiagnostic(rows.join("\n"));expect(actual.welcomeWaitResult).toBe("UNKNOWN");excluded(actual);
 }
 const first="Error Domain=XCTestErrorDomain Code=1 UserInfo="+secret;
 const conflict=swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back");
 for(const [out,err] of [
  [[...welcomePrefix,first,welcomeFound,conflict,aFailed].join("\n"),""],
  [[...welcomePrefix,first,welcomeFound,aFailed].join("\n"),conflict],
  [[...welcomePrefix,first,welcomeFound,aFailed].join("\n"),first+"\n"+conflict]]){
  const actual=journeyDiagnostic(out,err);
  expect(actual.welcomeWaitResult).toBe("UNKNOWN");
  expect(actual.stdout.firstKnownDiagnostic?.category).toBe("FRAMEWORK_XCTEST_ERROR");
  expect(actual.lastCleanLaunchStep).toBe("WELCOME");excluded(actual);
 }
 for(const label of ["NO REMOTE SERVER CONFIGURED","App 0.1.0"]){
  const later=swiftAssertion("XCTAssertTrue failed - Expected native state: "+label);
  const same=journeyDiagnostic([...welcomePrefix,first,welcomeMiss,later,aFailed].join("\n"));
  const split=journeyDiagnostic([...welcomePrefix,first,welcomeMiss,aFailed].join("\n"),first+"\n"+later);
  for(const actual of [same,split]){
   expect(actual.welcomeWaitResult).toBe("UNKNOWN");
   expect(actual.stdout.firstKnownDiagnostic?.category).toBe("FRAMEWORK_XCTEST_ERROR");excluded(actual);
  }
 }
 const other=swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back",20,"/unrelated.swift");
 expect(journeyDiagnostic([...welcomePrefix,first,welcomeFound,other,aFailed].join("\n")).welcomeWaitResult).toBe("FOUND");
});
it("A-WELCOME never joins streams or attributes a later scenario to A",()=>{
 const b="NALANDA_NATIVE_SCENARIO:BEGIN:B-invalid-pin",pass="NALANDA_NATIVE_SCENARIO:PASS:A-clean-launch";
 for(const [out,err] of [
  [[...welcomePrefix,aFailed],[welcomeMiss]],[[...welcomePrefix,welcomeMiss],[aFailed]],[[...welcomePrefix,welcomeMiss,aFailed],[welcomeMiss]],
  [[...welcomePrefix,welcomeFound,pass,b,aFailed],[]],[[...welcomePrefix,welcomeMiss,aFailed],[b]],[[...welcomePrefix,welcomeFound,b,aFailed],[]]]){
  const actual=journeyDiagnostic(out.join("\n"),err.join("\n"));expect(actual.welcomeWaitResult).toBe("UNKNOWN");excluded(actual);
 }
});
it("A-WELCOME keeps success oversize and unbound input unavailable",()=>{
 const trace=[...welcomePrefix,welcomeMiss,aFailed].join("\n");
 expect(journeyDiagnostic(trace,"",true).welcomeWaitResult).toBe("UNKNOWN");
 expect(journeyDiagnostic(trace,"",false,{...source,lineCount:0}).welcomeWaitResult).toBe("UNKNOWN");
 const oversized={length:64*1024*1024+1,toString:()=>{throw Error("UNBOUNDED_DECODE");}} as unknown as Buffer;
 expect(appleJourneyDiagnostic(oversized,Buffer.alloc(0),source,false).welcomeWaitResult).toBe("UNKNOWN");
});
it("A-WELCOME keeps the full Swift query assertion and emits only at the clean launch call",()=>{
 const swift=readFileSync("apps/nalanda-cross-platform/tests/native/NativeJourney.swift","utf8");
 const helper=swift.slice(swift.indexOf("func require("),swift.indexOf("func tap("));
 expect(helper.match(/waitForExistence\(/g)).toHaveLength(1);
 expect(helper).toContain("let found = text(value).waitForExistence(timeout: 30)");
 expect(helper).toContain('if observeWelcome && value == "Welcome back"');
 expect(helper).toContain('print(found ? "'+welcomeFound+'" : "'+welcomeMiss+'")');
 expect(helper).toContain('XCTAssertTrue(found, "Expected native state: \\(value)", file: file, line: line)');
 expect(helper.indexOf("waitForExistence(")).toBeLessThan(helper.indexOf("print(found"));
 expect(helper.indexOf("print(found")).toBeLessThan(helper.indexOf("XCTAssertTrue(found"));
 expect(swift).toContain('require("Welcome back", observeWelcome: observeCleanLaunch)');
 expect(swift.match(/locked\(observeCleanLaunch: true\)/g)).toHaveLength(1);
 expect(swift.match(/NALANDA_NATIVE_A_WELCOME_RETURN:/g)).toHaveLength(2);
 expect(swift).toContain("continueAfterFailure = false");
});


// First same-thread Welcome issue only. A missing callback or return remains unknown.
const issuePrefix="NALANDA_NATIVE_A_WELCOME_ISSUE:";
const systemIssue=issuePrefix+"SYSTEM";
const aStart="Test Case '-[NativeJourney.NativeJourney testNoRemoteJourney]' started.";
const issueTrace=(...markers:string[])=>[...welcomePrefix,...markers,aFailed].join("\n");
it("A-ISSUE permits only the four literal callback kinds on one failed case",()=>{
 for(const kind of ["SYSTEM","ASSERTION","THROWN_ERROR","UNCAUGHT_EXCEPTION"]){
  const trace=[aStart,...welcomePrefix,issuePrefix+kind,aFailed].join("\r\n");
  for(const actual of [journeyDiagnostic(trace),journeyDiagnostic("",trace)]){
   expect(actual).toMatchObject({status:"OBSERVED_FIXED_MARKER",protocolStatus:"OBSERVED",scenarioObservation:"A-clean-launch",lastCleanLaunchStep:"WELCOME",welcomeIssueType:kind,welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"NO_RETURN_MARKER",sourceAssertionPresence:"NONE_OBSERVED"});
   excluded(actual);
  }
 }
});
it("A-ISSUE never derives a callback from a domain or an absent return",()=>{
 const masked="Error Domain=XCTestErrorDomain Code=1 UserInfo="+secret;
 const absent=journeyDiagnostic(issueTrace(masked));
 const observed=journeyDiagnostic(issueTrace(masked,systemIssue));
 expect(absent.welcomeIssueType).toBe("UNKNOWN");
 expect(observed.welcomeIssueType).toBe("SYSTEM");
 expect(observed.stdout.firstKnownDiagnostic?.category).toBe("FRAMEWORK_XCTEST_ERROR");
 expect({...observed,welcomeIssueType:"UNKNOWN"}).toEqual(absent);
 excluded(observed);
});
it("A-ISSUE rejects unknown decorated duplicated and private markers",()=>{
 for(const bad of [issuePrefix,issuePrefix+"NONE",issuePrefix+"system",issuePrefix+"1",systemIssue+" "+secret,pin+systemIssue,issuePrefix+hostPath,systemIssue+"\0",issuePrefix+"toString"]){
  for(const trace of [issueTrace(bad),issueTrace(systemIssue,bad),issueTrace(bad,systemIssue)]){
   const actual=journeyDiagnostic(trace);expect(actual.welcomeIssueType).toBe("UNKNOWN");excluded(actual);
  }
 }
 for(const next of [systemIssue,issuePrefix+"ASSERTION"])expect(journeyDiagnostic(issueTrace(systemIssue,next)).welcomeIssueType).toBe("UNKNOWN");
});
it("A-ISSUE refuses misplaced incomplete and later step evidence",()=>{
 for(const rows of [
  [systemIssue,...welcomePrefix,aFailed],[aBegin,aEntry("LAUNCH"),systemIssue,aEntry("WELCOME"),aFailed],
  [aBegin,aEntry("WELCOME"),systemIssue,aFailed],[...welcomePrefix,systemIssue],[...welcomePrefix,aFailed,systemIssue],
  [...welcomePrefix,systemIssue,aEntry("ABSENCE"),aFailed],[...welcomePrefix,aEntry("ABSENCE"),systemIssue,aFailed],
  [...welcomePrefix,systemIssue,"NALANDA_NATIVE_SCENARIO:PASS:A-clean-launch","NALANDA_NATIVE_SCENARIO:BEGIN:B-invalid-pin",aFailed],
 ])expect(journeyDiagnostic(rows.join("\n")).welcomeIssueType).toBe("UNKNOWN");
});
it("A-ISSUE rejects case replacement or contradictory case boundaries",()=>{
 const foreign=aFailed.replace("testNoRemoteJourney","testOther");
 for(const trace of [issueTrace(systemIssue,foreign),issueTrace(aStart,systemIssue),issueTrace(systemIssue,aFailed.replace("failed","passed")),
  issueTrace(systemIssue,aFailed),[aStart,aStart,issueTrace(systemIssue)].join("\n"),issueTrace(systemIssue)+"\n"+foreign]){
  expect(journeyDiagnostic(trace).welcomeIssueType).toBe("UNKNOWN");
 }
});
it("A-ISSUE never joins or silently ignores mixed stream callback evidence",()=>{
 for(const [out,err] of [
  [issueTrace(),systemIssue],[[...welcomePrefix,systemIssue].join("\n"),aFailed],[issueTrace(systemIssue),systemIssue],
  [issueTrace(systemIssue),issuePrefix+secret],[issueTrace(systemIssue),aStart],[issueTrace(systemIssue),aFailed],
  [issueTrace(systemIssue),welcomeFound],[issueTrace(systemIssue),aEntry("ABSENCE")],
 ] as const){
  for(const actual of [journeyDiagnostic(out,err),journeyDiagnostic(err,out)]){
   expect(actual.welcomeIssueType).toBe("UNKNOWN");excluded(actual);
  }
 }
});
it("A-ISSUE keeps the original Boolean or rejection authoritative",()=>{
 for(const [marker,expected] of [[welcomeFound,"FOUND"],[welcomeMiss,"NOT_FOUND"]] as const){
  for(const trace of [issueTrace(systemIssue,marker),issueTrace(marker,systemIssue)]){
   expect(journeyDiagnostic(trace)).toMatchObject({welcomeIssueType:"UNKNOWN",welcomeWaitResult:expected,welcomeReturnEvidence:"ACCEPTED"});
  }
 }
 expect(journeyDiagnostic(issueTrace(systemIssue,welcomeMiss+secret))).toMatchObject({welcomeIssueType:"UNKNOWN",welcomeReturnEvidence:"REJECTED"});
});
it("A-ISSUE respects masked source evidence on either stream",()=>{
 for(const state of ["Welcome back","NO REMOTE SERVER CONFIGURED","App 0.1.0"]){
  const exact=swiftAssertion("XCTAssertTrue failed - Expected native state: "+state);
  const first="Error Domain=XCTestErrorDomain Code=1 UserInfo="+secret;
  for(const actual of [journeyDiagnostic(issueTrace(first,systemIssue,exact)),journeyDiagnostic(issueTrace(systemIssue),first+"\n"+exact)]){
   expect(actual.welcomeIssueType).toBe("UNKNOWN");
   expect(actual.sourceAssertionPresence).toBe(state==="Welcome back"?"LOCKED_ONLY":"LATER_ONLY");excluded(actual);
  }
 }
});
it("A-ISSUE stays unknown on passed processes invalid binding and oversize",()=>{
 const trace=issueTrace(systemIssue);
 const over={length:64*1024*1024+1,toString:()=>{throw Error("UNBOUNDED_DECODE");}} as unknown as Buffer;
 for(const actual of [journeyDiagnostic(trace,"",true),journeyDiagnostic(trace,"",false,{...source,lineCount:0}),appleJourneyDiagnostic(over,Buffer.alloc(0),source,false)]){
  expect(actual.welcomeIssueType).toBe("UNKNOWN");expect(actual.welcomeWaitResult).toBe("UNKNOWN");excluded(actual);
 }
});
it("A-ISSUE stays local to the recorded failed UI process and keeps its verdict",()=>{
 const output=path.join(root,"welcome-issue-only");mkdirSync(output);
 const recorder=processRecorder(output,source);
 const record={...observation("ios-real-ui-journey"),exit:65,stdout:streams(issueTrace(systemIssue)),stderr:streams(secret+" "+pin)};
 recorder.observe(record);
 const actual=recorder.journeyDiagnostic(record.stage);
 expect(actual).toMatchObject({welcomeIssueType:"SYSTEM",welcomeWaitResult:"UNKNOWN"});
 expect(actual?.stdout.firstKnownDiagnostic?.category).toBe("XCTEST_CASE_FAILED_MARKER");excluded(actual);
 expect(recorder.failure()).toEqual({stage:record.stage,cause:"CHILD_EXIT_FAILED"});
 expect(recorder.journey(record.stage)?.scenarios).toEqual([{scenario:"A-clean-launch",assertion:"NOT_COMPLETED"}]);
 const second=processRecorder(path.join(root,"unused-profile"),source);
 expect(second.journeyDiagnostic(record.stage)).toBeUndefined();
 expect(recorder.journeyDiagnostic("ios-build-ui-runner")).toBeUndefined();
});
it("A-ISSUE disarms before forwarding exactly once without reading details",()=>{
 const swift=readFileSync(swiftSource,"utf8");
 const observer=swift.slice(swift.indexOf("override func record("),swift.indexOf("func text("));
 expect(observer).toContain("if exchangeWelcomeThread(nil) === Thread.current {");
 expect(observer.match(/issue\.\w+/g)).toEqual(["issue.type"]);
 expect(observer.match(/print\(.+\)/g)).toEqual(["ASSERTION","SYSTEM","THROWN_ERROR","UNCAUGHT_EXCEPTION"].map(kind=>'print("'+issuePrefix+kind+'")'));
 expect(observer).toMatch(/default: break\s*\}\s*\}\s*super\.record\(issue\)\s*\}\s*$/);
 expect(swift.match(/super\.record\(/g)).toHaveLength(1);
 expect(observer).not.toMatch(/\b(?:return|throw|continueAfterFailure|defer|debugPrint|NSLog)\b/);
 expect(swift).toContain("private let welcomeLock = NSLock()");
 expect(swift).toMatch(/welcomeLock\.lock\(\)\s*defer \{ welcomeLock\.unlock\(\) \}\s*let previous = welcomeThread\s*welcomeThread = next\s*return previous/);
});
it("A-ISSUE arms only inside the existing Welcome lookup and clears on return",()=>{
 const swift=readFileSync(swiftSource,"utf8");
 const helper=swift.slice(swift.indexOf("func require("),swift.indexOf("func tap("));
 expect(swift).toMatch(/app\.launch\(\)\s*print\("NALANDA_NATIVE_A_STEP:WELCOME"\)\s*locked\(observeCleanLaunch: true\)/);
 expect(swift.match(/exchangeWelcomeThread\(Thread\.current\)/g)).toHaveLength(1);
 expect(helper).toMatch(/let watch = observeWelcome && value == "Welcome back"\s*if watch \{ exchangeWelcomeThread\(Thread\.current\) \}\s*defer \{ if watch \{ exchangeWelcomeThread\(nil\) \} \}\s*let found = text\(value\)\.waitForExistence\(timeout: 30\)\s*return found\s*\}\s*let found = waitForText\(\)/);
 expect(helper.indexOf("let found = waitForText()")).toBeLessThan(helper.indexOf("print(found"));
 expect(swift).toContain("continueAfterFailure = false");
});

// A marker's validity and the presence of exact source messages are independent.
it("A-EVIDENCE separates a missing return marker from a recorded false",()=>{
 const absent=journeyDiagnostic([...welcomePrefix,aFailed].join("\n"));
 const miss=journeyDiagnostic([...welcomePrefix,welcomeMiss,aFailed].join("\r\n"));
 expect(absent).toMatchObject({welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"NO_RETURN_MARKER",sourceAssertionPresence:"NONE_OBSERVED"});
 expect(miss).toMatchObject({welcomeWaitResult:"NOT_FOUND",welcomeReturnEvidence:"ACCEPTED",sourceAssertionPresence:"NONE_OBSERVED"});
 expect(miss.stdout.firstKnownDiagnostic).toEqual(absent.stdout.firstKnownDiagnostic);
 excluded(absent);excluded(miss);
});

it("A-EVIDENCE preserves a true return before a later profile or version failure",()=>{
 for(const label of ["NO REMOTE SERVER CONFIGURED","App 0.1.0"]){
  const later=swiftAssertion("XCTAssertTrue failed - Expected native state: "+label);
  const steps=label==="App 0.1.0"?[aEntry("PROFILE"),aEntry("VERSION")]:[aEntry("PROFILE")];
  const actual=journeyDiagnostic("",[...welcomePrefix,welcomeFound,aEntry("ABSENCE"),...steps,later,aFailed].join("\n"));
  expect(actual).toMatchObject({welcomeWaitResult:"FOUND",welcomeReturnEvidence:"ACCEPTED",sourceAssertionPresence:"LATER_ONLY"});
  expect(actual.stderr.firstKnownDiagnostic?.category).toBe("XCTEST_EXPECTED_STATE_NOT_FOUND");
  excluded(actual);
 }
});

it("A-EVIDENCE retains a masked exact assertion without changing the recorded child failure",()=>{
 const output=path.join(root,"finite-ios-welcome-presence");mkdirSync(output);
 const recorder=processRecorder(output,source);
 const locked=swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back");
 recorder.observe({...observation("ios-real-ui-journey"),exit:65,stdout:streams([...welcomePrefix,aFailed,locked].join("\n")),stderr:streams(secret+" "+hostPath)});
 const actual=recorder.journeyDiagnostic("ios-real-ui-journey");
 expect(actual).toMatchObject({lastCleanLaunchStep:"WELCOME",welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"NO_RETURN_MARKER",sourceAssertionPresence:"LOCKED_ONLY"});
 expect(actual?.stdout.firstKnownDiagnostic).toEqual({category:"XCTEST_CASE_FAILED_MARKER",context:"A-clean-launch",state:"UNKNOWN",sourceBound:false});
 expect(recorder.failure()).toEqual({stage:"ios-real-ui-journey",cause:"CHILD_EXIT_FAILED"});
 expect(recorder.journey("ios-real-ui-journey")?.scenarios).toEqual([{scenario:"A-clean-launch",assertion:"NOT_COMPLETED"}]);
 excluded(actual);
});

it("A-EVIDENCE rejects malformed duplicate late and cross-stream markers without disclosure",()=>{
 const end=[...welcomePrefix,aFailed].join("\n");
 for(const [out,err] of [
  [[...welcomePrefix,welcomeMiss+secret,aFailed].join("\n"),""],
  [[...welcomePrefix,welcomeFound,welcomeFound,aFailed].join("\n"),""],
  [end+"\n"+welcomeFound,""],[end,welcomeMiss],
 ] as const){
  const actual=journeyDiagnostic(out,err);
  expect(actual).toMatchObject({welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"REJECTED",sourceAssertionPresence:"NONE_OBSERVED"});
  excluded(actual);
 }
});

it("A-EVIDENCE distinguishes conflicting exact assertions from rejected framing",()=>{
 const locked=swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back");
 const later=swiftAssertion("XCTAssertTrue failed - Expected native state: App 0.1.0");
 const trace=(marker:string)=>[...welcomePrefix,marker,aFailed].join("\n");
 for(const [marker,message,presence] of [[welcomeFound,locked,"LOCKED_ONLY"],[welcomeMiss,later,"LATER_ONLY"],[welcomeFound,locked+"\n"+later,"BOTH"]] as const){
  const actual=journeyDiagnostic(trace(marker),message);
  expect(actual).toMatchObject({ordering:"PER_STREAM_ONLY",welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"CONTRADICTORY",sourceAssertionPresence:presence});
  excluded(actual);
 }
 const rejected=journeyDiagnostic(trace(welcomeFound+"\n"+welcomeMiss),locked);
 expect(rejected).toMatchObject({welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"REJECTED",sourceAssertionPresence:"LOCKED_ONLY"});
 excluded(rejected);
});

it("A-EVIDENCE excludes foreign out-of-range and inexact assertion text",()=>{
 const text="XCTAssertTrue failed - Expected native state: Welcome back";
 const actual=journeyDiagnostic([...welcomePrefix,swiftAssertion(text,20,hostPath+"/Other.swift"),
  swiftAssertion(text,source.lineCount+1),swiftAssertion(text+secret),aFailed].join("\n"));
 expect(actual).toMatchObject({welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"NO_RETURN_MARKER",sourceAssertionPresence:"NONE_OBSERVED"});
 excluded(actual);
});

it("A-EVIDENCE requires an incomplete A with ordered Welcome and a same-stream case end",()=>{
 const locked=swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back");
 const prefix=welcomePrefix.join("\n");
 for(const [out,err] of [
  [prefix+"\n"+locked,""],[prefix,aFailed],[[aBegin,aEntry("LAUNCH"),locked,aFailed].join("\n"),""],
  [[aBegin,aEntry("WELCOME"),locked,aFailed].join("\n"),""],
  [[...welcomePrefix,"NALANDA_NATIVE_SCENARIO:PASS:A-clean-launch","NALANDA_NATIVE_SCENARIO:BEGIN:B-invalid-pin",locked,aFailed].join("\n"),""],
 ] as const){
  const actual=journeyDiagnostic(out,err);
  expect(actual).toMatchObject({welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"UNKNOWN",sourceAssertionPresence:"UNKNOWN"});
  excluded(actual);
 }
});

it("A-EVIDENCE leaves both fields unknown on pass invalid source and oversized input",()=>{
 const trace=[...welcomePrefix,welcomeFound,aFailed].join("\n");
 const oversized={length:64*1024*1024+1,toString:()=>{throw Error("UNBOUNDED_DECODE");}} as unknown as Buffer;
 for(const actual of [journeyDiagnostic(trace,"",true),journeyDiagnostic(trace,"",false,{...source,lineCount:0}),
  appleJourneyDiagnostic(oversized,Buffer.alloc(0),source,false)]){
  expect(actual).toMatchObject({welcomeWaitResult:"UNKNOWN",welcomeReturnEvidence:"UNKNOWN",sourceAssertionPresence:"UNKNOWN"});
  excluded(actual);
 }
});

it.each(aSteps)("A launch checkpoint observes only entry through %s",step=>{
 const trace=[aBegin,...aSteps.slice(0,aSteps.indexOf(step)+1).map(aEntry),secret,hostPath,pin,aFailed].join("\r\n");
 const actual=journeyDiagnostic(trace);
 expect(actual.lastCleanLaunchStep).toBe(step);
 expect(actual.stdout.firstKnownDiagnostic).toEqual({category:"XCTEST_CASE_FAILED_MARKER",context:"A-clean-launch",state:"UNKNOWN",sourceBound:false});
 expect(actual.scenarioObservation).toBe("A-clean-launch");excluded(actual);
});
it.each([
 ["no step",[aBegin,aFailed],""],
 ["missing first",[aBegin,aEntry("WELCOME"),aFailed],""],
 ["duplicate",[aBegin,aEntry("LAUNCH"),aEntry("LAUNCH"),aFailed],""],
 ["payload",[aBegin,aEntry("LAUNCH"),aEntry(secret),aFailed],""],
 ["before start",[aEntry("LAUNCH"),aBegin,aFailed],""],
 ["late",[aBegin,aEntry("LAUNCH"),aFailed,aEntry("WELCOME")],""],
 ["cross stream",[aBegin,aEntry("LAUNCH"),aFailed],aEntry("WELCOME")],
 ["split failure",[aBegin,aEntry("LAUNCH")],aFailed],
 ["completed",[aBegin,aEntry("LAUNCH"),"NALANDA_NATIVE_SCENARIO:PASS:A-clean-launch",aFailed],""],
 ["no terminal",[aBegin,aEntry("LAUNCH")],""],
] as [string,string[],string][])("A launch checkpoint withholds %s",(_title,lines,other)=>{
 const actual=journeyDiagnostic(lines.join("\n"),other);
 expect(actual.lastCleanLaunchStep).toBe("UNKNOWN");excluded(actual);
});
it("A launch checkpoint respects source and process gates",()=>{
 const trace=[aBegin,aEntry("LAUNCH"),aFailed].join("\n");
 expect(journeyDiagnostic(trace,"",true).lastCleanLaunchStep).toBe("UNKNOWN");
 expect(journeyDiagnostic(trace,"",false,{...source,lineCount:0}).lastCleanLaunchStep).toBe("UNKNOWN");
});
it.each([["Welcome back","LOCKED"],["NO REMOTE SERVER CONFIGURED","NO_REMOTE_PROFILE"],["App 0.1.0","VERSION"]])("projects only source-bound A expected state %s",(label,state)=>{
 const actual=journeyDiagnostic(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed - Expected native state: "+label));expect(actual.stdout.firstKnownDiagnostic).toEqual({category:"XCTEST_EXPECTED_STATE_NOT_FOUND",context:"A-clean-launch",state,sourceBound:true});excluded(actual);
});
it.each([["XCTAssertTrue failed - "+secret,"XCTEST_ASSERT_TRUE"],["XCTAssertFalse failed - "+pin,"XCTEST_ASSERT_FALSE"],["Failed to launch com.nalandaps.erp: "+hostPath+" "+secret,"XCUI_APP_LAUNCH_MARKER"],["Failed to get matching snapshot: "+pin,"XCUI_SNAPSHOT_MARKER"]])("classifies fixed source-bound XCTest grammar without its payload",(message,category)=>{
 const actual=journeyDiagnostic(aBegin+"\n"+swiftAssertion(message));expect(actual.stdout.firstKnownDiagnostic).toMatchObject({category,state:"UNKNOWN",sourceBound:true});excluded(actual);
});
it.each([["XCTestErrorDomain","FRAMEWORK_XCTEST_ERROR"],["IDELaunchErrorDomain","FRAMEWORK_IDE_LAUNCH_ERROR"],["FBSOpenApplicationServiceErrorDomain","FRAMEWORK_OPEN_APPLICATION_ERROR"],["RBSRequestErrorDomain","FRAMEWORK_RUNNINGBOARD_ERROR"]])("projects fixed framework domain %s without codes or UserInfo",(domain,category)=>{
 const actual=journeyDiagnostic(aBegin+"\n2026-12-02 19:00:00.000 xcodebuild[123:456] Error Domain="+domain+" Code=12 UserInfo="+hostPath+" "+secret+" "+pin);expect(actual.stdout.firstKnownDiagnostic).toEqual({category,context:"A-clean-launch",state:"UNKNOWN",sourceBound:false});excluded(actual);
});
it("keeps first-known diagnostic ordering per stream and never invents stderr A context",()=>{
 const actual=journeyDiagnostic(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back"),swiftAssertion("XCTAssertTrue failed - Expected native state: App 0.1.0"));expect(actual.ordering).toBe("PER_STREAM_ONLY");expect(actual.scenarioObservation).toBe("A-clean-launch");expect(actual.stderr.firstKnownDiagnostic).toEqual({category:"XCTEST_ASSERT_TRUE",context:"UNKNOWN",state:"UNKNOWN",sourceBound:true});excluded(actual);
});
it.each(["foreign path","line zero","line outside source","different method","private prefix","unknown framework","long code"])("retains UNKNOWN for %s",condition=>{
 const raw=condition==="foreign path"?swiftAssertion("XCTAssertTrue failed",20,hostPath+"/foreign.swift"):condition==="line zero"?swiftAssertion("XCTAssertTrue failed",0):condition==="line outside source"?swiftAssertion("XCTAssertTrue failed",source.lineCount+1):condition==="different method"?swiftAssertion("XCTAssertTrue failed").replace("testNoRemoteJourney","testPrivate"):condition==="private prefix"?secret+swiftAssertion("XCTAssertTrue failed"):condition==="unknown framework"?"Error Domain="+secret+" Code=12":"Error Domain=XCTestErrorDomain Code="+pin;
 const actual=journeyDiagnostic(aBegin+"\n"+raw);expect(actual.status).toBe("UNKNOWN");expect(actual.stdout.firstKnownDiagnostic).toBe(null);excluded(actual);
});
it.each(["NALANDA_NATIVE_SCENARIO:BEGIN:B-invalid-pin",aBegin+"\n"+aBegin,aBegin+"\nNALANDA_NATIVE_SCENARIO:PASS:A-clean-launch"])("does not assign A state from invalid or completed marker context: %s",marker=>{
 const actual=journeyDiagnostic(marker+"\n"+swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back"));expect(actual.stdout.firstKnownDiagnostic).toMatchObject({category:"XCTEST_ASSERT_TRUE",context:"UNKNOWN",state:"UNKNOWN"});excluded(actual);
});
it("leaves A state unknown for an unrecognized display string and for cross-stream markers",()=>{
 const actual=journeyDiagnostic(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed - Expected native state: "+secret));expect(actual.stdout.firstKnownDiagnostic).toMatchObject({category:"XCTEST_ASSERT_TRUE",state:"UNKNOWN"});excluded(actual);
 const mixed=journeyDiagnostic(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back"),"NALANDA_NATIVE_SCENARIO:BEGIN:B-invalid-pin");expect(mixed.protocolStatus).toBe("UNAVAILABLE_CROSS_STREAM_ORDER");expect(mixed.stdout.firstKnownDiagnostic?.state).toBe("UNKNOWN");excluded(mixed);
});
it("does not diagnose a passed process or decode out-of-contract output",()=>{
 const passed=journeyDiagnostic(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed"),"",true);expect(passed.status).toBe("NOT_APPLICABLE_PROCESS_PASSED");expect(passed.stdout.firstKnownDiagnostic).toBe(null);excluded(passed);
 const oversized={length:64*1024*1024+1,toString:()=>{throw Error("UNBOUNDED_DECODE");}} as unknown as Buffer;expect(appleJourneyDiagnostic(oversized,Buffer.alloc(0),source,false).status).toBe("UNAVAILABLE_OUTPUT_LIMIT");
});
it.each([{...source,relativePath:"unapproved.swift"},{...source,lineCount:0},{...source,absolutePath:source.absolutePath+"\n"+secret}])("requires the validated public Swift binding before classifying",binding=>{
 const actual=journeyDiagnostic(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed"),"",false,binding as PublicSource);expect(actual.status).toBe("UNKNOWN_SOURCE_BINDING");expect(actual.stdout.firstKnownDiagnostic).toBe(null);excluded(actual);
});
it("wires the finite failed-journey diagnostic into the actual recorder while keeping raw buffers private",()=>{
 const output=path.join(root,"finite-ios-journey-diagnostic");mkdirSync(output);const recorder=processRecorder(output,source);recorder.observe({...observation("ios-real-ui-journey"),exit:65,stdout:streams(aBegin+"\n"+swiftAssertion("XCTAssertTrue failed - Expected native state: Welcome back")),stderr:streams(secret+" "+hostPath+" "+pin)});
 const actual=recorder.journeyDiagnostic("ios-real-ui-journey");expect(actual?.stdout.firstKnownDiagnostic).toMatchObject({category:"XCTEST_EXPECTED_STATE_NOT_FOUND",state:"LOCKED"});expect(recorder.failure()).toMatchObject({stage:"ios-real-ui-journey",cause:"CHILD_EXIT_FAILED"});expect(recorder.journey("ios-real-ui-journey")?.scenarios).toEqual([{scenario:"A-clean-launch",assertion:"NOT_COMPLETED"}]);excluded(actual);
 const other=path.join(root,"finite-ios-other-stage");mkdirSync(other);const noBinding=processRecorder(other);noBinding.observe(observation("ios-real-ui-journey"));expect(noBinding.journeyDiagnostic("ios-real-ui-journey")).toBeUndefined();
});

it.each([
 ["xcodebuild launch","xcodebuild: error: Failed to launch com.nalandaps.erp: "+secret+" "+hostPath,"FRAMEWORK_APP_LAUNCH_MARKER"],
 ["XCUI launch","UI Testing Failure: Failed to launch com.nalandaps.erp","FRAMEWORK_APP_LAUNCH_MARKER"],
 ["fixed case failure","Test Case '-[NativeJourney.NativeJourney testNoRemoteJourney]' failed (12.34 seconds).","XCTEST_CASE_FAILED_MARKER"],
 ["foreign launch target","xcodebuild: error: Failed to launch foreign.app: "+secret,null],
 ["foreign test case","Test Case '-[Other.Other testPrivate]' failed (12.34 seconds).",null],
 ["quoted framework error",secret+" Error Domain=XCTestErrorDomain Code=12",null],
])("recognizes only the fixed framework grammar for %s",(_label,line,category)=>{
 const actual=journeyDiagnostic(aBegin+"\n"+line);if(category===null){expect(actual.status).toBe("UNKNOWN");expect(actual.stdout.firstKnownDiagnostic).toBe(null);}else expect(actual.stdout.firstKnownDiagnostic).toEqual({category,context:"A-clean-launch",state:"UNKNOWN",sourceBound:false});excluded(actual);
});


// UNIT/CONTRACT navigation only: complete synthetic XML and mocked ADB, no device.
function navigationFixtureNode(change:Record<string,string>={},children?:string) {
 const values={package:appId,class:"android.view.View",password:"false",focused:"false",clickable:"false",enabled:"true",bounds:"[10,10][390,100]",text:"","content-desc":"","resource-id":"",hint:"",...change};
 const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
 const attrs=Object.entries(values).map(([key,value])=>`${key}="${escape(value)}"`).join(" ");
 return children===undefined?`<node ${attrs}/>`:`<node ${attrs}>${children}</node>`;
}
function navigationFixtureTree(body:string) {
 const xml="<hierarchy>"+navigationFixtureNode({class:"android.widget.FrameLayout",bounds:"[0,0][400,800]"},navigationFixtureNode({class:"android.webkit.WebView",bounds:"[0,0][400,800]"},navigationFixtureNode({class:"android.webkit.WebView",bounds:"[0,0][400,800]"},body)))+"</hierarchy>";
 const bytes=Buffer.from(xml),nonce="a4".repeat(16);
 return parseHintBundle(["INSTRUMENTATION_RESULT: nps_protocol=NPS_NATIVE_HINT_TREE_V1",`INSTRUMENTATION_RESULT: nps_nonce=${nonce}`,"INSTRUMENTATION_RESULT: nps_status=PASS",`INSTRUMENTATION_RESULT: nps_payload=${bytes.toString("base64")}`,`INSTRUMENTATION_RESULT: nps_bytes=${bytes.length}`,`INSTRUMENTATION_RESULT: nps_sha256=${createHash("sha256").update(bytes).digest("hex")}`,"INSTRUMENTATION_CODE: -1", ""].join("\n"),nonce);
}
const navigationFixtureText=(text:string)=>navigationFixtureNode({class:"android.widget.TextView",text});
const navigationFixtureButton=(text:string,change:Record<string,string>={})=>navigationFixtureNode({class:"android.widget.Button",text,clickable:"true",bounds:"[10,10][90,50]",...change});
const navigationFixtureField=(id:string,hint:string,change:Record<string,string>={})=>navigationFixtureNode({class:"android.widget.EditText","resource-id":id,hint,bounds:"[100,120][300,180]",...change});
function navigationFixtureAdapter(get:()=>string,ime?:typeof interactiveIme) {
 const a=new Android("source-only-adb","emulator-5580",root),calls:string[][]=[];let captures=0;
 a.captureTreeUsing(async()=>{captures++;return get();},ime);
 a.run=async args=>{calls.push([...args]);return "";};
 return {a,calls,captures:()=>captures,swipes:()=>calls.filter(args=>args[2]==="swipe")};
}
const inputFixtureAdapter=(get:()=>string)=>navigationFixtureAdapter(get,interactiveIme);
const navigationDirection=(args:string[])=>Number(args[4])>Number(args[6])?"forward":"reverse";

it("NAVIGATION: observes a fresh exact target after one bounded native swipe",async()=>{
 let shown=false;const f=navigationFixtureAdapter(()=>navigationFixtureTree(shown?navigationFixtureText("Recent drafts"):""));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 const tree=await f.a.text("Recent drafts");expect(f.a.has(tree,"Recent drafts")).toBe(true);
 expect(f.captures()).toBe(2);expect(f.swipes()).toHaveLength(1);expect(f.swipes()[0]).toEqual(["shell","input","swipe","200","600","200","200","300"]);
});
it("NAVIGATION: same-node text and description deduplicate without movement",async()=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureNode({class:"android.widget.TextView",text:"Recent drafts","content-desc":"Recent drafts"})));
 await f.a.text("Recent drafts");expect(f.swipes()).toEqual([]);
});
it.each([
 ["duplicate exact static target",navigationFixtureText("Recent drafts")+navigationFixtureText("Recent drafts"),"ANDROID_TEXT_NOT_UNIQUE"],
 ["embedded label",navigationFixtureText("HARNESS_ONLY Recent drafts EXTRA"),"ANDROID_TEXT_TARGET_INELIGIBLE"],
 ["editable value spoof",navigationFixtureField("","",{text:"Recent drafts"}),"ANDROID_TEXT_TARGET_INELIGIBLE"],
] as const)("NAVIGATION: terminal %s is not acquisition recovery or movement",async(_name,body,cause)=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(body));const failure=await f.a.text("Recent drafts").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe(cause);expect(failure.acquisitionFailures).toBe(0);expect(f.captures()).toBe(1);expect(f.swipes()).toEqual([]);excluded(failure);
});
it.each(["10 items","20 items","100 items"])("NAVIGATION: visible nonzero queue %s is terminal without scrolling it away",async count=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureText("Recent drafts")+navigationFixtureText(count)));
 const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_EMPTY_QUEUE_NOT_ZERO");expect(failure.acquisitionFailures).toBe(0);expect(f.swipes()).toEqual([]);expect(f.captures()).toBe(1);excluded(failure);
});
it("NAVIGATION: ambiguous and duplicate zero labels do not gain another discovery budget",async()=>{
 for(const [counts,cause] of [[["0 items","10 items"],"ANDROID_EMPTY_QUEUE_NOT_ZERO"],[["0 items","0 items"],"ANDROID_TEXT_NOT_UNIQUE"]] as const) {
  const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureText("Recent drafts")+counts.map(navigationFixtureText).join("")));
  const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure.cause).toBe(cause);expect(f.swipes()).toEqual([]);expect(f.captures()).toBe(1);excluded(failure);
 }
});
it.each([
 ["duplicate",navigationFixtureButton("Security")+navigationFixtureButton("Security"),"ANDROID_CONTROL_NOT_UNIQUE"],
 ["disabled",navigationFixtureButton("Security",{enabled:"false"}),"ANDROID_CONTROL_DISABLED"],
 ["nonactionable",navigationFixtureButton("Security",{clickable:"false"}),"ANDROID_CONTROL_NOT_UNIQUE"],
 ["editable text spoof",navigationFixtureField("","",{text:"Security",clickable:"true"}),"ANDROID_CONTROL_NOT_UNIQUE"],
 ["zero bounds",navigationFixtureButton("Security",{bounds:"[0,0][0,0]"}),"ANDROID_CONTROL_NOT_VISIBLE"],
] as const)("NAVIGATION: present %s control preserves strict refusal without a swipe",async(_name,body,cause)=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(body));const failure=await f.a.tap("Security").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe(cause);expect(f.swipes()).toEqual([]);expect(f.calls).toEqual([]);excluded(failure);
});
it("NAVIGATION: control recovery only acts on absence and uses a new capture",async()=>{
 let shown=false;const f=navigationFixtureAdapter(()=>navigationFixtureTree(shown?navigationFixtureButton("Security"):""));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.tap("Security");expect(f.captures()).toBe(2);expect(f.swipes()).toHaveLength(1);expect(f.calls.at(-1)?.[2]).toBe("tap");
});
it.each(["QA_PROCESS_RETENTION_FAILED","QA_PROCESS_GROUP_UNRECONCILED","QA_PROCESS_FAILED_OR_CANCELLED"])("NAVIGATION: %s gesture failure is terminal outside acquisition recovery",async code=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(""));f.a.run=async args=>{f.calls.push([...args]);throw Error(code);};
 const failure=await f.a.text("Recent drafts").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 const expected=code==="QA_PROCESS_RETENTION_FAILED"?["PRIVATE_RETENTION_FAILED","RETENTION"]:code==="QA_PROCESS_GROUP_UNRECONCILED"?["CHILD_GROUP_UNRECONCILED","CHILD_PROCESS"]:["CHILD_EXECUTION_FAILED","CHILD_PROCESS"];
 expect(failure).toMatchObject({cause:expected[0],kind:expected[1]});expect(f.captures()).toBe(1);expect(f.swipes()).toHaveLength(1);expect(failure.acquisitionFailures).toBe(0);expect(failure.waitObservation?.negativeObservations).toBe(1);excluded(failure);
});
it.each(["QA_PROCESS_RETENTION_FAILED","QA_PROCESS_GROUP_UNRECONCILED"])("NAVIGATION: %s capture failure cannot license movement",async code=>{
 const a=new Android("source-only-adb","emulator-5580",root),calls:string[][]=[];let captures=0;
 a.captureTreeUsing(async()=>{captures++;throw Error(code);});a.run=async args=>{calls.push([...args]);return "";};
 const failure=await a.text("Recent drafts").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>a.failure(error));
 expect(failure).toMatchObject(code==="QA_PROCESS_RETENTION_FAILED"?{cause:"PRIVATE_RETENTION_FAILED",kind:"RETENTION"}:{cause:"CHILD_GROUP_UNRECONCILED",kind:"CHILD_PROCESS"});expect(captures).toBe(1);expect(calls).toEqual([]);excluded(failure);
});
it("NAVIGATION: predicate errors remain terminal rather than acquisition failures",async()=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(""));
 const failure=await f.a.wait(()=>{throw Error("ANDROID_TEXT_NOT_UNIQUE");},"HARNESS_PREDICATE").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_TEXT_NOT_UNIQUE");expect(failure.acquisitionFailures).toBe(0);expect(f.captures()).toBe(1);expect(f.swipes()).toEqual([]);excluded(failure);
});
it("NAVIGATION: one original deadline refuses a late positive tree without another command",async()=>{
 let clock=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {const f=navigationFixtureAdapter(()=>{clock=60000;return navigationFixtureTree(navigationFixtureText("Recent drafts"));});
  const failure=await f.a.text("Recent drafts").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure.cause).toBe("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
 }finally{spy.mockRestore();}
});
it("NAVIGATION: expiry during a gesture does not restart the wait or capture again",async()=>{
 let clock=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {let captures=0;const f=navigationFixtureAdapter(()=>navigationFixtureTree(++captures>1?navigationFixtureText("Recent drafts"):""));
  f.a.run=async args=>{f.calls.push([...args]);clock=60000;return "";};
  const failure=await f.a.text("Recent drafts").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure.cause).toBe("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");expect(captures).toBe(1);expect(f.swipes()).toHaveLength(1);excluded(failure);
 }finally{spy.mockRestore();}
});
it("NAVIGATION: one discovery spends at most three swipes within its unchanged deadline",async()=>{
 let clock=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {let captures=0;const f=navigationFixtureAdapter(()=>{if(++captures===4)clock=60000;return navigationFixtureTree("");});
  const failure=await f.a.text("Recent drafts").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure.cause).toBe("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");expect(captures).toBe(4);expect(f.swipes()).toHaveLength(3);expect(f.swipes().every(args=>args.at(-1)==="300")).toBe(true);excluded(failure);
 }finally{spy.mockRestore();}
});
it("NAVIGATION: heading and zero counter use one discovery rather than nested waits",async()=>{
 let clock=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {let captures=0;const f=navigationFixtureAdapter(()=>{if(++captures===4)clock=60000;return navigationFixtureTree("");});
  const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure.predicate).toBe("STATE_EMPTY_QUEUE_WAIT");expect(captures).toBe(4);expect(f.swipes()).toHaveLength(3);excluded(failure);
 }finally{spy.mockRestore();}
});
it("NAVIGATION: known valid field uses its strict identity before unrelated unknown fields",async()=>{
 const body=navigationFixtureField("draft-purpose","Student, vendor or purpose")+navigationFixtureField("","",{text:"HARNESS_ONLY_UNKNOWN_VALUE"});
 const f=inputFixtureAdapter(()=>navigationFixtureTree(body));await f.a.input("Synthetic purpose",false,"Student, vendor or purpose");
 expect(f.swipes()).toEqual([]);expect(f.calls.filter(args=>args[2]==="text")).toEqual([["shell","input","text","Synthetic%spurpose"]]);
});
it.each([
 ["unknown typed resemblance",navigationFixtureField("","",{text:"Amount (₹)"})],
 ["legacy placeholder only",navigationFixtureField("","0.00")],
 ["cross-kind conflict",navigationFixtureField("draft-amount","Student, vendor or purpose")],
] as const)("NAVIGATION: absent field plus %s is a barrier, not permission to move",async(_name,body)=>{
 const f=inputFixtureAdapter(()=>navigationFixtureTree(body));const failure=await f.a.input("1.00",false,"Amount (₹)").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_INPUT_NOT_UNIQUE");expect(f.calls).toEqual([]);excluded(failure);
});
it.each([
 ["duplicate",navigationFixtureField("draft-purpose","Student, vendor or purpose")+navigationFixtureField("draft-purpose","Student, vendor or purpose"),"ANDROID_INPUT_NOT_UNIQUE"],
 ["disabled",navigationFixtureField("draft-purpose","Student, vendor or purpose",{enabled:"false"}),"ANDROID_CONTROL_DISABLED"],
 ["invalid bounds",navigationFixtureField("draft-purpose","Student, vendor or purpose",{bounds:"[0,0][0,0]"}),"ANDROID_CONTROL_NOT_VISIBLE"],
] as const)("NAVIGATION: requested %s field is terminal without searching away its evidence",async(_name,body,cause)=>{
 const f=inputFixtureAdapter(()=>navigationFixtureTree(body));const failure=await f.a.input("Synthetic purpose",false,"Student, vendor or purpose").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe(cause);expect(f.calls).toEqual([]);excluded(failure);
});
it("NAVIGATION: PIN absence retains the original one-capture uniqueness failure",async()=>{
 const f=inputFixtureAdapter(()=>navigationFixtureTree(""));const failure=await f.a.input(pin,true,undefined,"C_UNLOCK").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.predicate).toBe("PIN_FIELD_UNIQUE");expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
});
it("NAVIGATION: named-field search is bidirectional with a single three-swipe cap",async()=>{
 const f=inputFixtureAdapter(()=>navigationFixtureTree(""));const failure=await f.a.input("Synthetic purpose",false,"Student, vendor or purpose").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_INPUT_NOT_UNIQUE");expect(f.captures()).toBe(4);expect(f.swipes().map(navigationDirection)).toEqual(["reverse","forward","forward"]);expect(f.calls.filter(args=>args[2]==="text")).toEqual([]);excluded(failure);
});
it("NAVIGATION: reset confirmation is revealed by native movement then exact identity",async()=>{
 let shown=false;const f=inputFixtureAdapter(()=>navigationFixtureTree(shown?navigationFixtureField("reset-confirmation","Type ERASE LOCAL DRAFTS"):""));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.input("ERASE LOCAL DRAFTS");expect(f.swipes().map(navigationDirection)).toEqual(["forward"]);expect(f.calls.filter(args=>args[2]==="text")).toEqual([["shell","input","text","ERASE%sLOCAL%sDRAFTS"]]);
});
it("NAVIGATION: post-C queue/banner movement does not strand exact F purpose and amount fields",async()=>{
 let state="top";const calls:string[][]=[];
 const nav=navigationFixtureButton("Workspace",{bounds:"[10,720][90,760]"})+navigationFixtureButton("Security",{bounds:"[110,720][190,760]"})+navigationFixtureButton("Lock",{bounds:"[210,720][290,760]"});
 const queue=navigationFixtureText("Recent drafts")+navigationFixtureText("0 items");
 const notice="Connect once and download current reference data before creating an offline draft.";
 const body=()=>{
  if(state==="queue"||state==="retained")return queue;
  if(state==="banner"||state==="top"||state==="security-top")return navigationFixtureText("No remote server is configured.");
  if(state==="security-end")return navigationFixtureButton("No remote server configured",{enabled:"false",clickable:"false"})+navigationFixtureButton("Download encrypted reference data",{enabled:"false",clickable:"false"});
  if(state==="purpose")return navigationFixtureField("draft-purpose","Student, vendor or purpose");
  if(state==="amount"||state==="save-bottom")return navigationFixtureField("draft-amount","Amount (₹)")+navigationFixtureButton("Save encrypted draft",{bounds:"[10,220][150,260]"});
  if(state==="refusal")return navigationFixtureText(notice);
  throw Error("HARNESS_UNKNOWN_NAVIGATION_STATE");
 };
 const f=inputFixtureAdapter(()=>navigationFixtureTree(nav+body()));
 f.a.run=async args=>{
  calls.push([...args]);
  if(args[2]==="swipe") {
   const transitions:Record<string,string>={top:"queue",queue:"banner","security-top":"security-end",retained:"purpose",purpose:"amount","save-bottom":"refusal",refusal:"queue"};
   const next=transitions[state];if(!next)throw Error("HARNESS_UNEXPECTED_NAVIGATION");state=next;
  }else if(args[2]==="tap") {
   if(args[3]==="150"&&args[4]==="740")state="security-top";
   else if(args[3]==="50"&&args[4]==="740")state="retained";
   else if(args[3]==="80"&&args[4]==="240")state="save-bottom";
  }
  return "";
 };
 await f.a.text("Recent drafts");await f.a.text("0 items");await f.a.text("No remote server is configured.");
 await f.a.tap("Security");const disabled=await f.a.text("No remote server configured");
 for(const label of ["No remote server configured","Download encrypted reference data"])expect(disabled.some(n=>n.text===label&&n.enabled==="false")).toBe(true);
 await f.a.tap("Workspace");await f.a.input("Synthetic purpose",false,"Student, vendor or purpose");await f.a.input("1.00",false,"Amount (₹)");await f.a.tap("Save encrypted draft");await f.a.text(notice);await f.a.text("0 items");
 expect(calls.filter(args=>args[2]==="swipe").map(navigationDirection)).toEqual(["forward","reverse","forward","reverse","forward","reverse","forward"]);
 expect(calls.filter(args=>args[2]==="text")).toEqual([["shell","input","text","Synthetic%spurpose"],["shell","input","text","1.00"]]);
 expect(state).toBe("queue");
});


it("NAVIGATION: adjacent heading and counter share the original deadline and require a fresh tree",async()=>{
 let clock=0,captures=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {const f=navigationFixtureAdapter(()=>{captures++;clock=captures===1?59999:60000;return navigationFixtureTree(navigationFixtureText("Recent drafts")+(captures===1?"":navigationFixtureText("0 items")));});
  await f.a.text("Recent drafts");
  const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_RENEWED_QUEUE_DEADLINE");},error=>f.a.failure(error));
  expect(failure.predicate).toBe("STATE_EMPTY_QUEUE_WAIT");expect(failure.cause).toBe("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");expect(captures).toBe(2);expect(f.calls).toEqual([]);excluded(failure);
 }finally{spy.mockRestore();}
});
it("NAVIGATION: adjacent heading and counter cannot renew a spent three-swipe cap",async()=>{
 let captures=0,swipes=0;const f=navigationFixtureAdapter(()=>{captures++;return navigationFixtureTree(captures<4?"":navigationFixtureText("Recent drafts")+(captures>=6?navigationFixtureText("0 items"):""));});
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe"&&++swipes>3)throw Error("HARNESS_RENEWED_QUEUE_GESTURE_CAP");return "";};
 await f.a.text("Recent drafts");await f.a.text("0 items");
 expect(captures).toBe(6);expect(swipes).toBe(3);expect(f.swipes()).toHaveLength(3);
});
it("NAVIGATION: counter never accepts the preceding heading tree's cached zero",async()=>{
 let captures=0;const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureText("Recent drafts")+navigationFixtureText(++captures===1?"0 items":"10 items")));
 await f.a.text("Recent drafts");const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_CACHED_ZERO_ACCEPTED");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_EMPTY_QUEUE_NOT_ZERO");expect(captures).toBe(2);expect(f.calls).toEqual([]);excluded(failure);
});
it("NAVIGATION: movement disabled by heading acquisition failure stays disabled for counter",async()=>{
 let captures=0;const f=navigationFixtureAdapter(()=>{captures++;if(captures===1)return "HARNESS_INVALID_ACQUISITION";return navigationFixtureTree(captures===3?"":navigationFixtureText("Recent drafts")+(captures>=4?navigationFixtureText("0 items"):""));});
 f.a.run=async args=>{f.calls.push([...args]);throw Error("HARNESS_MOVEMENT_REGAINED_AFTER_CAPTURE_FAILURE");};
 await f.a.text("Recent drafts");await f.a.text("0 items");expect(captures).toBe(4);expect(f.calls).toEqual([]);
});
it("NAVIGATION: unrelated read-only text cannot renew the heading-counter deadline",async()=>{
 let clock=0,captures=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {const f=navigationFixtureAdapter(()=>{captures++;clock=captures<3?59999:60000;return navigationFixtureTree(navigationFixtureText("Recent drafts")+navigationFixtureText("No remote server is configured.")+(captures===3?navigationFixtureText("0 items"):""));});
  await f.a.text("Recent drafts");await f.a.text("No remote server is configured.");
  const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_RENEWED_QUEUE_DEADLINE");},error=>f.a.failure(error));
  expect(failure.cause).toBe("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");expect(captures).toBe(3);expect(f.calls).toEqual([]);excluded(failure);
 }finally{spy.mockRestore();}
});
it("NAVIGATION: a successful actual control action or new scenario invalidates consumed queue context",async()=>{
 const body=navigationFixtureText("Recent drafts")+navigationFixtureText("0 items")+navigationFixtureButton("Workspace");const f=navigationFixtureAdapter(()=>navigationFixtureTree(body));
 await f.a.text("Recent drafts");await f.a.text("0 items");const first=f.captures();
 await expect(f.a.text("0 items")).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(f.captures()).toBe(first);
 await f.a.tap("Workspace");await f.a.text("Recent drafts");await f.a.text("0 items");
 f.a.beginScenario();await f.a.text("Recent drafts");await f.a.text("0 items");expect(f.swipes()).toEqual([]);expect(f.calls.filter(args=>args[2]==="tap")).toHaveLength(1);
});
it.each(["[0,0][0,100]","[0,0][9007199254740992,100]","[100,0][10,100]","[0,0][300,0]"])("NAVIGATION: canonical static target invalid bounds %s cannot pass or reveal",async bounds=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureNode({class:"android.widget.TextView",text:"Recent drafts",bounds})));
 const failure=await f.a.text("Recent drafts").then(()=>{throw Error("HARNESS_INVALID_TARGET_ACCEPTED");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_CONTROL_BOUNDS_INVALID");expect(failure.acquisitionFailures).toBe(0);expect(f.calls).toEqual([]);excluded(failure);
});
it.each(["heading","counter"])("NAVIGATION: canonical zero discovery validates positive safe %s bounds",async target=>{
 const bad="[0,0][0,100]";const body=navigationFixtureNode({class:"android.widget.TextView",text:"Recent drafts",bounds:target==="heading"?bad:"[10,10][300,100]"})+navigationFixtureNode({class:"android.widget.TextView",text:"0 items",bounds:target==="counter"?bad:"[10,110][300,180]"});
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(body));const failure=await f.a.text("0 items").then(()=>{throw Error("HARNESS_INVALID_QUEUE_TARGET_ACCEPTED");},error=>f.a.failure(error));
 expect(failure.cause).toBe("ANDROID_CONTROL_BOUNDS_INVALID");expect(f.calls).toEqual([]);excluded(failure);
});
it("NAVIGATION: canonical absent Unlock never reveals even when PIN is offscreen",async()=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureText("Welcome back")));
 const failure=await f.a.tap("Unlock app").then(()=>{throw Error("HARNESS_LOCKED_REVEAL_ALLOWED");},error=>f.a.failure(error));
 expect(failure.predicate).toBe("CONTROL_UNLOCK_RESOLVE");expect(failure.cause).toBe("ANDROID_CONTROL_NOT_UNIQUE");expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
});
it.each(["control","field","text","positive-text"])("NAVIGATION: fresh known locked scope bars %s reveal or unlocked-state credit",async target=>{
 const f=inputFixtureAdapter(()=>navigationFixtureTree(navigationFixtureText("Welcome back")+(target==="positive-text"?navigationFixtureText("Recent drafts"):"")));
 const action=target==="control"?f.a.tap("Security"):target==="field"?f.a.input("Synthetic purpose",false,"Student, vendor or purpose"):f.a.text("Recent drafts");
 const failure=await action.then(()=>{throw Error("HARNESS_LOCKED_SCOPE_ACCEPTED");},error=>f.a.failure(error));
 expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);expect(failure.acquisitionFailures).toBe(0);excluded(failure);
});
it("NAVIGATION: typed Welcome-back value is never a locked-state authority",async()=>{
 let shown=false;const f=navigationFixtureAdapter(()=>navigationFixtureTree(shown?navigationFixtureText("Recent drafts"):navigationFixtureField("draft-purpose","Student, vendor or purpose",{text:"Welcome back"})));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.text("Recent drafts");expect(f.swipes()).toHaveLength(1);expect(f.captures()).toBe(2);
});


// UNIT/CONTRACT cold-launch preconditions only: synthetic hint transport, no device.
const coldRestartPin=(change:Record<string,string>={})=>navigationFixtureField("","",{password:"true",...change}).replace(/ (?:text|content-desc|resource-id|hint)="[^"]*"/g,"");
const coldRestartReady=(body=coldRestartPin())=>navigationFixtureTree(navigationFixtureText("Welcome back")+body);
function coldRestartLoadingTree() {
 const leaf=navigationFixtureNode({class:"android.view.View"});
 const xml="<hierarchy>"+navigationFixtureNode({class:"android.widget.FrameLayout",bounds:"[0,0][400,800]"},navigationFixtureNode({class:"android.widget.LinearLayout",bounds:"[0,0][400,800]"},navigationFixtureNode({class:"android.webkit.WebView",bounds:"[0,0][400,800]"},leaf+leaf+leaf)))+"</hierarchy>";
 const bytes=Buffer.from(xml),nonce="b5".repeat(16);
 return parseHintBundle(["INSTRUMENTATION_RESULT: nps_protocol=NPS_NATIVE_HINT_TREE_V1",`INSTRUMENTATION_RESULT: nps_nonce=${nonce}`,"INSTRUMENTATION_RESULT: nps_status=PASS",`INSTRUMENTATION_RESULT: nps_payload=${bytes.toString("base64")}`,`INSTRUMENTATION_RESULT: nps_bytes=${bytes.length}`,`INSTRUMENTATION_RESULT: nps_sha256=${createHash("sha256").update(bytes).digest("hex")}`,"INSTRUMENTATION_CODE: -1",""].join("\n"),nonce);
}
function coldRestartJourneyFixture(scenario:"E-cold-restart-wrong-pin"|"G-reset-cancel-confirm") {
 let state=scenario.startsWith("E")?"stopped":"workspace",typed="",launches=0,loadingReads=0,afterLaunchCaptures=0;
 const calls:string[][]=[],typedValues:string[]=[],pinFocusCaptures:number[]=[],events:string[]=[];
 const nav=navigationFixtureButton("Workspace",{bounds:"[10,720][90,760]"})+navigationFixtureButton("Security",{bounds:"[110,720][190,760]"})+navigationFixtureButton("Lock",{bounds:"[210,720][290,760]"});
 const queue=navigationFixtureText("Recent drafts")+navigationFixtureText("0 items");
 const a=new Android("source-only-adb","emulator-5580",root);
 a.captureTreeUsing(async()=>{
  afterLaunchCaptures++;events.push(`capture:${state}`);
  if(state==="loading"&&++loadingReads===1)return coldRestartLoadingTree();
  if(state==="loading")state="locked";
  if(state==="locked"||state==="rejected")return navigationFixtureTree(navigationFixtureText("Welcome back")+coldRestartPin()+navigationFixtureButton("Unlock app",{bounds:"[120,240][280,280]",enabled:typed.length>=8?"true":"false"})+(state==="rejected"?navigationFixtureText("App PIN was not accepted."):""));
  if(state==="confirm")return navigationFixtureTree(nav+navigationFixtureField("reset-confirmation","Type ERASE LOCAL DRAFTS")+navigationFixtureButton("Cancel",{bounds:"[20,300][180,340]"})+navigationFixtureButton("Erase this app's local data",{bounds:"[200,300][380,340]"}));
  if(state==="security")return navigationFixtureTree(nav+navigationFixtureButton("Reset app data",{bounds:"[20,200][180,240]"}));
  return navigationFixtureTree(nav+queue);
 },async slot=>{events.push("ime:"+slot);return "INTERACTIVE_IME" as const;});
 a.run=async args=>{
  calls.push([...args]);
  if(args[1]==="am"&&args[2]==="force-stop"){state="stopped";typed="";}
  if(args[1]==="am"&&args[2]==="start"){
   launches++;afterLaunchCaptures=0;typed="";
   state=scenario.startsWith("E")&&launches===1?"locked":"loading";events.push(`launch:${launches}`);
   return "Status: ok";
  }
  if(args[1]==="input"&&args[2]==="tap"){
   const point=args.slice(3).join(",");
   if(point==="200,150"){expect(state).not.toBe("loading");pinFocusCaptures.push(afterLaunchCaptures);}
   else if(point==="200,260"){state=scenario.startsWith("E")&&launches===1?"rejected":"workspace";typed="";}
   else if(point==="150,740")state="security";
   else if(point==="250,740"){state="locked";typed="";}
   else if(point==="100,220")state="confirm";
   else if(point==="100,320")state="security";
   else if(point==="290,320"){expect(typed).toBe("ERASE%sLOCAL%sDRAFTS");state="locked";typed="";}
  }
  if(args[1]==="input"&&args[2]==="text"){expect(state).not.toBe("loading");typed=args[3];typedValues.push(typed);events.push("input");}
  return "";
 };
 return {a,calls,typedValues,pinFocusCaptures,events,launches:()=>launches};
}
it.each(["E-cold-restart-wrong-pin","G-reset-cancel-confirm"] as const)("COLD_RESTART: actual %s waits through a fresh empty form before strict independent PIN input",async scenario=>{
 const f=coldRestartJourneyFixture(scenario);
 await journey(f.a,pin,async(id,action)=>{if(id===scenario){f.a.beginScenario();await action();}});
 expect(f.events).toContain("capture:loading");expect(f.pinFocusCaptures.at(-1)).toBe(3);expect(f.calls.filter(args=>args[2]==="swipe")).toEqual([]);
 expect(f.events.filter(event=>event.startsWith("ime:"))).toEqual(scenario.startsWith("E")
    ?["ime:E_WRONG","ime:E_COLD"]:["ime:G_CANCEL","ime:RESET_CONFIRMATION","ime:G_NEW","ime:G_COLD"]);
  if(scenario.startsWith("E")){expect(f.launches()).toBe(2);expect(f.typedValues).toEqual(["31415926",pin]);}
 else {expect(f.launches()).toBe(1);expect(f.typedValues).toEqual([pin,"ERASE%sLOCAL%sDRAFTS","31415926","31415926"]);}
});
it("COLD_RESTART: observed loading shape has no heading or field and requires a fresh ready tree without actions",async()=>{
 let reads=0;const f=navigationFixtureAdapter(()=>++reads===1?coldRestartLoadingTree():coldRestartReady());
 const initial=androidState((await import("@/apps/nalanda-cross-platform/tests/native/android")).nodes(coldRestartLoadingTree()));
 expect(initial.appUi).toMatchObject({nodes:6,webViews:1,editableFields:0});expect(initial.states.LOCKED).toBe(false);expect(initial.passwordFields).toBe(0);
 await f.a.lockedForm();expect(f.captures()).toBe(2);expect(f.calls).toEqual([]);
});
it.each([
 ["missing heading",()=>navigationFixtureTree(coldRestartPin())],
 ["missing password field",()=>navigationFixtureTree(navigationFixtureText("Welcome back"))],
] as const)("COLD_RESTART: %s stays negative and cannot renew the original deadline",async(_name,tree)=>{
 let clock=0,reads=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {const f=navigationFixtureAdapter(()=>{if(++reads===1)return tree();clock=60000;return coldRestartReady();});const failure=await f.a.lockedForm().then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure).toMatchObject({predicate:"STATE_LOCKED_FORM_WAIT",cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",kind:"ASSERTION"});expect(f.captures()).toBe(2);expect(f.calls).toEqual([]);excluded(failure);
 }finally{spy.mockRestore();}
});
it("COLD_RESTART: a late ready capture cannot pass or start another deadline",async()=>{
 let clock=0;const spy=vi.spyOn(Date,"now").mockImplementation(()=>clock);
 try {const f=navigationFixtureAdapter(()=>{clock=60000;return coldRestartReady();});const failure=await f.a.lockedForm().then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
  expect(failure).toMatchObject({predicate:"STATE_LOCKED_FORM_WAIT",cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",kind:"ASSERTION"});expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
 }finally{spy.mockRestore();}
});
it.each([
 ["duplicate PIN",()=>coldRestartReady(coldRestartPin()+coldRestartPin()),"ANDROID_INPUT_NOT_UNIQUE"],
 ["disabled PIN",()=>coldRestartReady(coldRestartPin({enabled:"false"})),"ANDROID_CONTROL_DISABLED"],
 ["zero-area PIN",()=>coldRestartReady(coldRestartPin({bounds:"[0,0][0,0]"})),"ANDROID_CONTROL_BOUNDS_INVALID"],
 ["unsafe PIN bounds",()=>coldRestartReady(coldRestartPin({bounds:"[0,0][9007199254740992,100]"})),"ANDROID_CONTROL_BOUNDS_INVALID"],
 ["duplicate heading",()=>navigationFixtureTree(navigationFixtureText("Welcome back")+navigationFixtureText("Welcome back")+coldRestartPin()),"ANDROID_TEXT_NOT_UNIQUE"],
 ["invalid heading bounds",()=>navigationFixtureTree(navigationFixtureText("Welcome back").replace('[10,10][390,100]','[0,0][0,0]')+coldRestartPin()),"ANDROID_CONTROL_BOUNDS_INVALID"],
 ["private locked content",()=>coldRestartReady(coldRestartPin()+navigationFixtureText("Recent drafts")),"ANDROID_LOCKED_CONTENT_LEAK"],
] as const)("COLD_RESTART: %s is terminal without polling away a contradiction",async(_name,tree,cause)=>{
 const f=navigationFixtureAdapter(tree);const failure=await f.a.lockedForm().then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure.cause).toBe(cause);expect(failure.kind).toBe("ASSERTION");expect(failure.acquisitionFailures).toBe(0);expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
});
it.each(["QA_PROCESS_RETENTION_FAILED","QA_PROCESS_GROUP_UNRECONCILED","QA_PROCESS_FAILED_OR_CANCELLED"])("COLD_RESTART: %s capture failure preserves its original priority and never acts",async code=>{
 const a=new Android("source-only-adb","emulator-5580",root),calls:string[][]=[];let captures=0;
 a.captureTreeUsing(async()=>{captures++;throw Error(code);});a.run=async args=>{calls.push([...args]);return "";};
 const failure=await a.lockedForm().then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>a.failure(error));
 expect(failure).toMatchObject(code==="QA_PROCESS_RETENTION_FAILED"?{cause:"PRIVATE_RETENTION_FAILED",kind:"RETENTION"}:code==="QA_PROCESS_GROUP_UNRECONCILED"?{cause:"CHILD_GROUP_UNRECONCILED",kind:"CHILD_PROCESS"}:{cause:"CHILD_EXECUTION_FAILED",kind:"CHILD_PROCESS"});expect(captures).toBe(1);expect(calls).toEqual([]);excluded(failure);
});
it.each(["missing","duplicate"])("COLD_RESTART: ready discovery lends no cached PIN authority to a later %s action capture",async mode=>{
 let reads=0;const f=inputFixtureAdapter(()=>++reads===1?coldRestartReady():coldRestartReady(mode==="missing"?"":coldRestartPin()+coldRestartPin()));
 await f.a.lockedForm();const failure=await f.a.input(pin,true,undefined,"C_UNLOCK").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>f.a.failure(error));
 expect(failure).toMatchObject({predicate:"PIN_FIELD_UNIQUE",cause:"ANDROID_INPUT_NOT_UNIQUE"});expect(f.captures()).toBe(2);expect(f.calls).toEqual([]);excluded(failure);
});


// UNIT/CONTRACT: source-shaped centre occlusion, genuine bounded helper framing,
// mocked ADB only. This is not a native hit-test or current G-cause verdict.
function occlusionFixtureTree(body:string,clickableWrapper=false) {
 const bounds="[0,0][411,824]";
 const xml="<hierarchy>"+navigationFixtureNode({class:"android.widget.FrameLayout",bounds},navigationFixtureNode({class:"android.webkit.WebView",bounds,clickable:String(clickableWrapper)},navigationFixtureNode({class:"android.webkit.WebView",bounds,clickable:String(clickableWrapper)},body)))+"</hierarchy>";
 const bytes=Buffer.from(xml),nonce="b5".repeat(16);
 return parseHintBundle(["INSTRUMENTATION_RESULT: nps_protocol=NPS_NATIVE_HINT_TREE_V1",`INSTRUMENTATION_RESULT: nps_nonce=${nonce}`,"INSTRUMENTATION_RESULT: nps_status=PASS",`INSTRUMENTATION_RESULT: nps_payload=${bytes.toString("base64")}`,`INSTRUMENTATION_RESULT: nps_bytes=${bytes.length}`,`INSTRUMENTATION_RESULT: nps_sha256=${createHash("sha256").update(bytes).digest("hex")}`,"INSTRUMENTATION_CODE: -1", ""].join("\n"),nonce);
}
const occlusionCancel=(bounds="[186,781][249,824]",extra:Record<string,string>={})=>navigationFixtureButton("Cancel",{bounds,...extra});
const occlusionFooter=()=>navigationFixtureButton("Sync activity",{bounds:"[170,754][250,824]"});
const occlusionTapCalls=(calls:string[][])=>calls.filter(args=>args[2]==="tap");
async function occlusionFailure(a:Android) {
 return a.tap("Cancel").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>a.failure(error));
}
it("OCCLUSION: component-shaped covered centre reveals before a fresh original-centre tap",async()=>{
 let shown=false;const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel(shown?"[186,600][249,644]":undefined)+occlusionFooter()));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.tap("Cancel");expect(f.captures()).toBe(2);expect(f.swipes()).toHaveLength(1);expect(navigationDirection(f.swipes()[0])).toBe("forward");
 expect(f.calls).toEqual([["shell","input","swipe","205","618","205","206","300"],["shell","input","tap","217","622"]]);
 expect(f.calls).not.toContainEqual(["shell","input","tap","217","802"]);
});
it("OCCLUSION: top obstruction derives reverse direction rather than assuming a footer",async()=>{
 let shown=false;const blocker=navigationFixtureButton("Workspace",{bounds:"[170,0][250,100]"});
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel(shown?"[186,160][249,204]":"[186,0][249,44]")+blocker));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.tap("Cancel");expect(navigationDirection(f.swipes()[0])).toBe("reverse");expect(occlusionTapCalls(f.calls)).toEqual([["shell","input","tap","217","182"]]);expect(f.captures()).toBe(2);
});
it("OCCLUSION: original clear centre activates once without movement",async()=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel("[186,600][249,644]")+occlusionFooter()));
 await f.a.tap("Cancel");expect(f.calls).toEqual([["shell","input","tap","217","622"]]);expect(f.captures()).toBe(1);
});
it("OCCLUSION: read-only text presence does not authorize the subsequent covered tap",async()=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel()+occlusionFooter()));
 await f.a.text("Cancel");const failure=await occlusionFailure(f.a);
 expect(failure).toMatchObject({cause:"ANDROID_CONTROL_CENTRE_COVERED",kind:"ASSERTION"});expect(f.swipes()).toHaveLength(3);expect(f.captures()).toBe(5);expect(occlusionTapCalls(f.calls)).toEqual([]);excluded(failure);
});
it("OCCLUSION: persistent obstruction exhausts the original three recoveries without any tap",async()=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel()+occlusionFooter()));const failure=await occlusionFailure(f.a);
 expect(failure).toMatchObject({predicate:"CONTROL_CANCEL_HIT_TARGET",cause:"ANDROID_CONTROL_CENTRE_COVERED",kind:"ASSERTION"});expect(f.swipes()).toHaveLength(3);expect(f.captures()).toBe(4);expect(occlusionTapCalls(f.calls)).toEqual([]);excluded(failure);
});
it.each([
 ["equal nearest corridors",occlusionCancel("[186,390][249,434]")+navigationFixtureButton("Workspace",{bounds:"[170,380][250,444]"})],
 ["no vertical corridor",occlusionCancel()+navigationFixtureButton("Workspace",{bounds:"[170,0][250,824]"})],
 ["disjoint endpoint action",occlusionCancel()+occlusionFooter()+navigationFixtureButton("Workspace",{bounds:"[190,600][220,630]"})],
 ["zero competing bounds",occlusionCancel("[186,600][249,644]")+navigationFixtureButton("Workspace",{bounds:"[0,0][0,0]"})],
 ["unsafe competing bounds",occlusionCancel("[186,600][249,644]")+navigationFixtureButton("Workspace",{bounds:"[0,0][9007199254740992,10]"})],
 ["centre on viewport edge",occlusionCancel("[0,10][1,50]")],
] as const)("OCCLUSION: %s refuses unknown hit authority without movement",async(_name,body)=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(body));const failure=await occlusionFailure(f.a);
 expect(failure).toMatchObject({cause:"ANDROID_CONTROL_HIT_UNKNOWN",kind:"ASSERTION"});expect(f.calls).toEqual([]);expect(f.captures()).toBe(1);expect(failure.acquisitionFailures).toBe(0);excluded(failure);
});
it.each([
 ["duplicate",()=>occlusionCancel()+occlusionCancel(),"ANDROID_CONTROL_NOT_UNIQUE"],
 ["disabled",()=>occlusionCancel(undefined,{enabled:"false"}),"ANDROID_CONTROL_DISABLED"],
 ["ineligible",()=>occlusionCancel(undefined,{clickable:"false"}),"ANDROID_CONTROL_NOT_UNIQUE"],
] as const)("OCCLUSION: %s target preserves original strict failure before reveal",async(_name,target,cause)=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(target()+occlusionFooter()));const failure=await occlusionFailure(f.a);
 expect(failure.cause).toBe(cause);expect(f.calls).toEqual([]);expect(f.captures()).toBe(1);excluded(failure);
});
it("OCCLUSION: clickable structural WebViews and static overlapping rows are not competing actions",async()=>{
 let shown=false;const staticOverlay=navigationFixtureNode({bounds:"[0,0][411,824]"});
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel(shown?"[186,600][249,644]":undefined)+occlusionFooter()+staticOverlay,true));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.tap("Cancel");expect(f.swipes()).toHaveLength(1);expect(occlusionTapCalls(f.calls)).toEqual([["shell","input","tap","217","622"]]);
});
it("OCCLUSION: an actionable descendant grants no parent activation authority",async()=>{
 const body=navigationFixtureNode({class:"android.widget.Button",text:"Cancel",clickable:"true",bounds:"[186,600][249,644]"},navigationFixtureButton("Workspace",{bounds:"[190,605][240,640]"}));
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(body));const failure=await occlusionFailure(f.a);expect(failure.cause).toBe("ANDROID_CONTROL_HIT_UNKNOWN");expect(f.calls).toEqual([]);excluded(failure);
});
it.each(["duplicate","disabled"])("OCCLUSION: fresh post-reveal %s target cannot inherit the prior target",async mode=>{
 let shown=false;const f=navigationFixtureAdapter(()=>occlusionFixtureTree((shown?(mode==="duplicate"?occlusionCancel("[186,600][249,644]")+occlusionCancel("[260,600][320,644]"):occlusionCancel("[186,600][249,644]",{enabled:"false"})):occlusionCancel())+occlusionFooter()));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};const failure=await occlusionFailure(f.a);
 expect(failure.cause).toBe(mode==="duplicate"?"ANDROID_CONTROL_NOT_UNIQUE":"ANDROID_CONTROL_DISABLED");expect(f.swipes()).toHaveLength(1);expect(f.captures()).toBe(2);expect(occlusionTapCalls(f.calls)).toEqual([]);excluded(failure);
});
it.each(["clickability mutation","partial capture","mixed capture"])("OCCLUSION: %s cannot erase a competing action or fall back to legacy authority",async mode=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel()+occlusionFooter())),original=f.a.tree.bind(f.a);
 f.a.tree=async()=>{const tree=await original();if(mode==="clickability mutation")tree[tree.length-1].clickable="false";else if(mode==="partial capture")tree.pop();else {const other=await original();tree[tree.length-1]=other[other.length-1];}return tree;};
 const failure=await occlusionFailure(f.a);expect(failure.cause).toBe("ANDROID_CONTROL_HIT_UNKNOWN");expect(f.calls).toEqual([]);excluded(failure);
});
it("OCCLUSION: unknown native structure cannot fall back to an apparently clear legacy row",async()=>{
 const xml=occlusionFixtureTree(occlusionCancel("[186,600][249,644]")),f=navigationFixtureAdapter(()=>xml.replace("<hierarchy>","<hierarchy> "));
 const failure=await occlusionFailure(f.a);expect(failure.cause).toBe("ANDROID_CONTROL_HIT_UNKNOWN");expect(f.calls).toEqual([]);excluded(failure);
});
it("OCCLUSION: known locked display never grants an obstruction recovery",async()=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel()+occlusionFooter()+navigationFixtureText("Welcome back")));const failure=await occlusionFailure(f.a);
 expect(failure.cause).toBe("ANDROID_CONTROL_CENTRE_COVERED");expect(f.calls).toEqual([]);excluded(failure);
});
it.each(["QA_PROCESS_RETENTION_FAILED","QA_PROCESS_GROUP_UNRECONCILED","QA_PROCESS_FAILED_OR_CANCELLED"])("OCCLUSION: %s reveal failure remains primary and no later capture/tap occurs",async code=>{
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel()+occlusionFooter()));f.a.run=async args=>{f.calls.push([...args]);throw Error(code);};const failure=await occlusionFailure(f.a);
 expect(failure).toMatchObject(code==="QA_PROCESS_RETENTION_FAILED"?{cause:"PRIVATE_RETENTION_FAILED",kind:"RETENTION"}:code==="QA_PROCESS_GROUP_UNRECONCILED"?{cause:"CHILD_GROUP_UNRECONCILED",kind:"CHILD_PROCESS"}:{cause:"CHILD_EXECUTION_FAILED",kind:"CHILD_PROCESS"});expect(f.captures()).toBe(1);expect(f.swipes()).toHaveLength(1);expect(occlusionTapCalls(f.calls)).toEqual([]);expect(failure.acquisitionFailures).toBe(0);excluded(failure);
});
it.each(["QA_PROCESS_RETENTION_FAILED","QA_PROCESS_GROUP_UNRECONCILED","QA_PROCESS_FAILED_OR_CANCELLED"])("OCCLUSION: %s fresh capture failure after reveal never uses the earlier target",async code=>{
 let captures=0;const a=new Android("source-only-adb","emulator-5580",root),calls:string[][]=[];
 a.captureTreeUsing(async()=>{if(++captures===1)return occlusionFixtureTree(occlusionCancel()+occlusionFooter());throw Error(code);});a.run=async args=>{calls.push([...args]);return "";};const failure=await occlusionFailure(a);
 expect(failure).toMatchObject(code==="QA_PROCESS_RETENTION_FAILED"?{cause:"PRIVATE_RETENTION_FAILED",kind:"RETENTION"}:code==="QA_PROCESS_GROUP_UNRECONCILED"?{cause:"CHILD_GROUP_UNRECONCILED",kind:"CHILD_PROCESS"}:{cause:"CHILD_EXECUTION_FAILED",kind:"CHILD_PROCESS"});expect(captures).toBe(2);expect(calls.filter(args=>args[2]==="swipe")).toHaveLength(1);expect(occlusionTapCalls(calls)).toEqual([]);expect(failure.acquisitionFailures).toBe(0);excluded(failure);
});
it("OCCLUSION: strict Unlock retains direct activation with a genuine metadata-only password field",async()=>{
 const f=navigationFixtureAdapter(()=>navigationFixtureTree(navigationFixtureText("Welcome back")+coldRestartPin()+navigationFixtureButton("Unlock app",{bounds:"[120,240][280,280]"})));
 await f.a.tap("Unlock app");expect(f.calls).toEqual([["shell","input","tap","200","260"]]);expect(f.captures()).toBe(1);expect(f.swipes()).toEqual([]);
});
it("OCCLUSION: observed target extent rejects the rendered footer padding gap as a reverse corridor",async()=>{
 // Component-only counterexample: nav 762..816 leaves 7px below, smaller than
 // the clipped 43px target. Neither the label nor a footer threshold decides.
 let shown=false;const blocker=navigationFixtureButton("Sync activity",{bounds:"[170,762][250,816]"});
 const f=navigationFixtureAdapter(()=>occlusionFixtureTree(occlusionCancel(shown?"[186,600][249,644]":undefined)+blocker));
 f.a.run=async args=>{f.calls.push([...args]);if(args[2]==="swipe")shown=true;return "";};
 await f.a.tap("Cancel");expect(f.captures()).toBe(2);expect(f.swipes()).toHaveLength(1);expect(navigationDirection(f.swipes()[0])).toBe("forward");expect(occlusionTapCalls(f.calls)).toEqual([["shell","input","tap","217","622"]]);
});

// DEC03 SOURCE_ONLY: strengthen F delivery preconditions; no device or handler claim.
it.each([
 ["draft-purpose","Student, vendor or purpose","Synthetic purpose"],
 ["draft-amount","Amount (₹)","1.00"],
] as const)("confirms a new exact nonpassword %s value before a later action",async(id,label,value)=>{
 let delivered=false,captures=0;const calls:string[][]=[];
 const a=new Android("source-only-adb","emulator-5580",root);
 a.captureTreeUsing(async()=>{captures++;return navigationFixtureTree(navigationFixtureField(id,label,{text:delivered?value:""}));},async field=>{
  expect(delivered).toBe(true);expect(captures).toBe(1);
  expect(field).toBe(id==="draft-purpose"?"DRAFT_PURPOSE":"DRAFT_AMOUNT");return "INTERACTIVE_IME" as const;
 });
 a.run=async args=>{calls.push([...args]);if(args[2]==="text")delivered=true;return "";};
 await a.confirmedDraftInput(value,label);
 expect(captures).toBe(2);expect(calls.map(args=>args[2])).toEqual(["tap","text","keyevent"]);
 expect(calls.filter(args=>args[2]==="text")).toHaveLength(1);
});
it.each(["UNCHANGED","PRIVATE_MISMATCH","WRONG_FIELD","ABSENT","DUPLICATE","FOREIGN","PASSWORD","DISABLED","BAD_BOUNDS","CONFLICT"] as const)("refuses successful commands without confirmed F delivery: %s",async condition=>{
 let captures=0,saveReached=false;const calls:string[][]=[];
 const original=navigationFixtureField("draft-purpose","Student, vendor or purpose");
 const value="Synthetic purpose",a=new Android("source-only-adb","emulator-5580",root);
 a.captureTreeUsing(async()=>{
  if(++captures===1)return navigationFixtureTree(original);
  const changes:Record<string,string>={text:value};
  if(condition==="UNCHANGED")changes.text="";
  if(condition==="PRIVATE_MISMATCH")changes.text=secret+pin+hostPath;
  if(condition==="FOREIGN")changes.package="foreign.app";
  if(condition==="PASSWORD")changes.password="true";
  if(condition==="DISABLED")changes.enabled="false";
  if(condition==="BAD_BOUNDS")changes.bounds="[0,0][0,1]";
  if(condition==="CONFLICT")changes.hint="Amount (₹)";
  let body=condition==="ABSENT"?"":navigationFixtureField("draft-purpose","Student, vendor or purpose",changes);
  if(condition==="DUPLICATE")body+=body;
  if(condition==="WRONG_FIELD")body=original+navigationFixtureField("draft-amount","Amount (₹)",{text:value});
  return navigationFixtureTree(body);
 },async()=>"INTERACTIVE_IME" as const);
 a.run=async args=>{calls.push([...args]);return "";};
 const error=await a.confirmedDraftInput(value,"Student, vendor or purpose").then(()=>{saveReached=true;throw Error("HARNESS_UNEXPECTED_PASS");},error=>error);
 const failure=a.failure(error);expect(saveReached).toBe(false);expect(captures).toBe(2);
 // Real helper framing rejects foreign packages and password value attributes first.
 const captureRefusal=condition==="FOREIGN"||condition==="PASSWORD";
 expect(failure.predicate).toBe(captureRefusal?"UI_TREE_NATIVE_HINT_CAPTURE":"DRAFT_PURPOSE_INPUT_READBACK");
 expect(failure.cause).toBe(captureRefusal?"ANDROID_NATIVE_HINT_CAPTURE_REFUSED":condition==="BAD_BOUNDS"?"ANDROID_CONTROL_NOT_VISIBLE":"ANDROID_INPUT_VALUE_NOT_CONFIRMED");
 if(captureRefusal){expect(failure.kind).toBe("UI_ACQUISITION");expect(failure.context).toContain("DRAFT_PURPOSE_INPUT_READBACK");}
 expect(calls.filter(args=>args[2]==="text")).toHaveLength(1);expect(calls.filter(args=>args[2]==="swipe")).toEqual([]);
 excluded(failure);expect(String(error)).not.toContain(value);expect(JSON.stringify(error)).not.toContain(value);
});
it.each(["QA_PROCESS_RETENTION_FAILED","QA_PROCESS_GROUP_UNRECONCILED"])("preserves primary readback failure without retry: %s",async code=>{
 let captures=0;const a=new Android("source-only-adb","emulator-5580",root);
 a.captureTreeUsing(async()=>{if(++captures===2)throw Error(code);return navigationFixtureTree(navigationFixtureField("draft-purpose","Student, vendor or purpose"));},async()=>"INTERACTIVE_IME" as const);a.run=async()=>"";
 const failure=await a.confirmedDraftInput("Synthetic purpose","Student, vendor or purpose").then(()=>{throw Error("HARNESS_UNEXPECTED_PASS");},error=>a.failure(error));
 expect(captures).toBe(2);expect(failure.cause).toBe(code==="QA_PROCESS_RETENTION_FAILED"?"PRIVATE_RETENTION_FAILED":"CHILD_GROUP_UNRECONCILED");excluded(failure);
});

// Synthetic F only. No real input, window or instrumentation. The clock stub models a stale response.
type DraftGatePort=NonNullable<Parameters<Android["captureTreeUsing"]>[1]>;
const imeFields=[
 ["draft-purpose","Student, vendor or purpose","Synthetic purpose","DRAFT_PURPOSE"],
 ["draft-amount","Amount (₹)","1.00","DRAFT_AMOUNT"],
] as const;
function imeFixture(field:readonly [string,typeof imeFields[number][1],string,string],port:DraftGatePort|undefined,options:{wrong?:boolean;failBack?:boolean}={}) {
 const [id,label,value]=field,events:string[]=[];
 const a=new Android("source-only-adb","emulator-5580",root);
 let sent=false;
 a.captureTreeUsing(async()=>{
  events.push(sent?"read":"acquire");
  return navigationFixtureTree(navigationFixtureField(id,label,{text:sent&&!options.wrong?value:""}));
 },port);
 a.run=async args=>{
  events.push(args[2]==="keyevent"?args[3]:args[2]);
  if(args[2]==="text")sent=true;
  if(options.failBack&&args[2]==="keyevent")throw Error("QA_PROCESS_GROUP_UNRECONCILED");
  return "";
 };
 const invoke=()=>a.confirmedDraftInput(value,label);
 const failure=()=>invoke().then(()=>{throw Error("UNEXPECTED_IME_GATE_PASS");},error=>a.failure(error));
 return {events,invoke,failure};
}
it.each(imeFields)("F-IME withholds Back without a reported IME and still confirms %s",async(id,label,value,key)=>{
 const f=imeFixture([id,label,value,key],async field=>{
  expect(field).toBe(key);f.events.push("metadata");return "WITHHOLD_BACK" as const;
 });
 await f.invoke();
 expect(f.events).toEqual(["acquire","tap","text","metadata","read"]);
});
it("F-IME keeps exact field failure after withholding the key",async()=>{
 const f=imeFixture(imeFields[1],async()=>"WITHHOLD_BACK" as const,{wrong:true});
 const failure=await f.failure();
 expect(failure).toMatchObject({predicate:"DRAFT_AMOUNT_INPUT_READBACK",lastMilestone:"DRAFT_AMOUNT_IME_BACK_WITHHELD",cause:"ANDROID_INPUT_VALUE_NOT_CONFIRMED"});
 expect(f.events).toEqual(["acquire","tap","text","read"]);excluded(failure);
});
it.each(["ABSENT","NONCALLABLE"] as const)("F-IME refuses a %s metadata port before touching the form",async mode=>{
 const f=imeFixture(imeFields[0],mode==="ABSENT"?undefined:true as unknown as DraftGatePort);
 const failure=await f.failure();
 expect(failure).toMatchObject({predicate:"F_IME_PORT_ACQUIRE",cause:"ANDROID_NATIVE_HINT_CAPTURE_REFUSED"});
 expect(f.events).toEqual([]);excluded(failure);
});
it.each(["UNKNOWN","UNSETTLED","RETENTION","FAILED","EXPIRED"] as const)("F-IME denies a %s decision before Back or proof",async mode=>{
 let time=1;
 const now=vi.spyOn(performance,"now").mockImplementation(()=>time);
 try {
  const f=imeFixture(imeFields[0],async()=>{
   f.events.push("metadata");
   if(mode==="UNSETTLED")throw Error("QA_PROCESS_GROUP_UNRECONCILED");
   if(mode==="RETENTION")throw Error("QA_PROCESS_RETENTION_FAILED");
   if(mode==="FAILED")throw Error("ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
   if(mode==="UNKNOWN")return secret as unknown as "INTERACTIVE_IME";
   time+=30_000;return "INTERACTIVE_IME" as const;
  });
  const failure=await f.failure();
  expect(failure.predicate).toBe(mode==="EXPIRED"?"DRAFT_PURPOSE_IME_BACK_COMMAND":"DRAFT_PURPOSE_IME_METADATA_ACQUIRE");
  expect(failure.cause).toBe(mode==="RETENTION"?"PRIVATE_RETENTION_FAILED":mode==="UNSETTLED"?"CHILD_GROUP_UNRECONCILED":"ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
  expect(f.events).toEqual(["acquire","tap","text","metadata"]);excluded(failure);
 } finally {now.mockRestore();}
});
it("F-IME consumes a positive decision once even if Back fails",async()=>{
 const f=imeFixture(imeFields[1],async field=>{
  expect(field).toBe("DRAFT_AMOUNT");f.events.push("metadata");return "INTERACTIVE_IME" as const;
 },{failBack:true});
 const failure=await f.failure();
 expect(failure).toMatchObject({predicate:"DRAFT_AMOUNT_IME_BACK_COMMAND",cause:"CHILD_GROUP_UNRECONCILED"});
 expect((await f.failure()).predicate).toBe("F_IME_PORT_ACQUIRE");
 expect(f.events).toEqual(["acquire","tap","text","metadata","KEYCODE_BACK"]);excluded(failure);
});

it("keeps F refusal and zero queue mandatory after both exact draft-input confirmations",()=>{
 const source=readFileSync("apps/nalanda-cross-platform/tests/native/android.ts","utf8");const f=source.slice(source.indexOf('await record("F-remote-reference-draft-refusal"'),source.indexOf('await record("D-explicit-lock-and-os-background"'));
 expect(f).toContain('await a.confirmedDraftInput("Synthetic purpose", "Student, vendor or purpose")');expect(f).toContain('await a.confirmedDraftInput("1.00", "Amount (₹)")');
 expect(f).toContain('await a.tap("Save encrypted draft")');expect(f).toContain('await a.text("Connect once and download current reference data before creating an offline draft."); await a.text("0 items")');
});

function appleLightHandoff() {
 const lines=readFileSync("apps/nalanda-cross-platform/tests/native/execute.ts","utf8").split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const once=(prefix:string)=>{
  const matches=lines.flatMap((line,index)=>line.startsWith(prefix)?[index]:[]);
  expect(matches,prefix).toHaveLength(1);
  return matches[0]!;
 };
 const light=once('await verifyAppleAppearance(command,serial,"light",setup)');
 expect(lines.filter(line=>line.includes('verifyAppleAppearance(command,serial,"light",setup)'))).toHaveLength(1);
 return {lines,once,light};
}

it("Apple target readiness keeps the owned startup and a build-only preparation before live checks",()=>{
 const {lines,once,light}=appleLightHandoff();
 const created=once("serial=ownedSimulatorId(created);");
 const boot=once('await run("ios-boot",');
 const build=once('await xcode("ios-build-ui-runner",');
 const digest=once('activeOperation="IOS_COPIED_PACKAGE_DIGEST";');
 expect(lines.slice(created+1,boot)).toEqual([
  'setup.createdState=appleQueriedOwnedState(JSON.parse(await run("ios-created-readback",tool,appleDeviceQuery(serial))),serial,runtime.identifier,ownedName);assert(setup.createdState==="Shutdown","IOS_CREATED_TARGET_STATE_REFUSED");',
  'setup.deviceQuery="OWNED_UUID_FILTER";',
 ]);
 expect(lines[boot]).toBe('await run("ios-boot",tool,["simctl","boot",serial]);await run("ios-boot-readiness",tool,["simctl","bootstatus",serial,"-b"],120_000);');
 expect(lines[build]).toBe('await xcode("ios-build-ui-runner",["build-for-testing","-project",project,"-scheme","NativeJourney","-destination",`platform=iOS Simulator,id=${serial}`,"-derivedDataPath",derived,"CODE_SIGNING_ALLOWED=NO",`NALANDA_SIM_APP=${packagePath}`]);');
 expect(boot).toBeLessThan(build);
 expect(build).toBeLessThan(digest);
 expect(lines[digest]).toContain('copiedHash=packageDigest(copied);assert(copiedHash===packageHash,"IOS_TEST_TARGET_PACKAGE_SUBSTITUTED");');
 expect(digest).toBeLessThan(light-1);
 expect(lines.slice(boot+1,light-1).filter(line=>line.includes("await "))).toEqual([lines[build]]);
});

it("Apple target readiness verifies the exact Booted owner immediately before each appearance",()=>{
 const {lines,once,light}=appleLightHandoff();
 const dark=once('await verifyAppleAppearance(command,serial,"dark",setup)');
 const proof='setup.bootState=appleQueriedOwnedState(JSON.parse(await command("ios-target-readback",appleDeviceQuery(serial))),serial,runtime.identifier,ownedName);assert(setup.bootState==="Booted","IOS_OWNED_BOOT_STATE_REFUSED");';
 expect(lines.flatMap((line,i)=>line.includes('command("ios-target-readback"')?[i]:[])).toEqual([light-1,dark-1]);
 expect(lines[light-1]).toBe(proof);
 expect(lines[dark-1]).toBe(proof);
 expect(lines[light+1]).toContain('await xcode("ios-real-ui-journey",[...testArgs,');
 expect(lines[dark+1]).toContain('await xcode("ios-dark-locked-layout",[...testArgs,');
});

it("Apple target readiness refuses cleanup mutation when the fresh ownership query throws",async()=>{
 const calls:{stage:string;args:string[]}[]=[];
 const result=await cleanupAppleTarget(async(stage,args)=>{
  calls.push({stage,args});
  throw Error(secret);
 },ownedId,ownedRuntime,ownedName,()=>false);
 expect(calls).toEqual([{stage:"ios-cleanup-ownership-readback",args:appleDeviceQuery(ownedId)}]);
 expect(result).toEqual({status:"UNRECONCILED",initialState:"NOT_OBSERVED",shutdownCommand:"NOT_EXECUTED",
  shutdownState:"NOT_OBSERVED",deleteCommand:"NOT_EXECUTED",finalState:"NOT_OBSERVED",cause:"IOS_CLEANUP_OWNERSHIP_UNVERIFIED"});
 excluded(result);
});

it("Apple light handoff requires a built runner and a verified copy before setting appearance",()=>{
 const {lines,once,light}=appleLightHandoff();
 const build=once('await xcode("ios-build-ui-runner",');
 const copy=once('activeOperation="IOS_COPIED_PACKAGE_DIGEST";');
 expect(lines[build]).toContain('platform=iOS Simulator,id=${serial}');
 expect(build).toBeLessThan(copy);
 expect(lines[copy]).toContain('copiedHash=packageDigest(copied);assert(copiedHash===packageHash,"IOS_TEST_TARGET_PACKAGE_SUBSTITUTED");');
 expect(copy).toBeLessThan(light);
});

it("Apple light handoff leaves no intervening work before the owned no-remote journey",()=>{
 const {lines,once,light}=appleLightHandoff();
 const args=once('const testArgs=["test-without-building",');
 const journey=once('await xcode("ios-real-ui-journey",[...testArgs,');
 expect(lines[args]).toContain('platform=iOS Simulator,id=${serial}');
 expect(args).toBeLessThan(light);
 expect(lines[light]).toBe('await verifyAppleAppearance(command,serial,"light",setup);');
 expect(journey).toBe(light+1);
 expect(lines[journey]).toContain('"-only-testing:NativeJourney/NativeJourney/testNoRemoteJourney"');
});

// The fake transport keeps only action kinds and host roles. No typed content is observed.
function textImeFixture(reset:boolean,port?:DraftGatePort){
  const a=new Android("source-only-adb","emulator-5580",root),events:string[]=[];
  a.captureTreeUsing(async()=>{
    events.push("acquire");
    return navigationFixtureTree(reset?navigationFixtureField("reset-confirmation","Type ERASE LOCAL DRAFTS"):coldRestartPin());
  },port);
  a.run=async args=>{events.push(args[2]==="keyevent"?args[3]:args[2]);return "";};
  const enter=()=>reset?a.input("SYNTHETIC"):a.input("SYNTHETIC",true,undefined,"B_SHORT");
  const fail=()=>enter().then(()=>{throw Error("UNEXPECTED_INPUT_SUCCESS");},error=>a.failure(error));
  return {events,enter,fail};
}
it.each([
  ["B_SHORT","INTERACTIVE_IME"],["B_SHORT","WITHHOLD_BACK"],
  ["RESET_CONFIRMATION","INTERACTIVE_IME"],["RESET_CONFIRMATION","WITHHOLD_BACK"],
] as const)("ORDERED-IME limits %s to one post-text decision for %s",async(slot,result)=>{
  const f=textImeFixture(slot==="RESET_CONFIRMATION",async observed=>{
    f.events.push(observed);return result;
  });
  await f.enter();
  expect(f.events).toEqual(["acquire","tap","text",slot,...(result==="INTERACTIVE_IME"?["KEYCODE_BACK"]:[])]);
});
it.each(["ABSENT","NONCALLABLE"] as const)("ORDERED-IME denies a %s port before any PIN or reset action",async mode=>{
  for(const reset of [false,true]){
    const f=textImeFixture(reset,mode==="ABSENT"?undefined:true as unknown as DraftGatePort);
    const failure=await f.fail();
    expect(failure).toMatchObject({predicate:reset?"RESET_CONFIRMATION_IME_PORT_ACQUIRE":"PIN_IME_PORT_ACQUIRE",cause:"ANDROID_NATIVE_HINT_CAPTURE_REFUSED"});
    expect(f.events).toEqual([]);excluded(failure);
  }
});
it("ORDERED-IME rejects invalid PIN roles and a PIN role on a reset before acquiring a field",async()=>{
  const a=new Android("source-only-adb","emulator-5580",root);
  let touched=false;
  a.captureTreeUsing(async()=>{touched=true;return "";},async()=>{touched=true;return "INTERACTIVE_IME" as const;});
  a.run=async()=>{touched=true;return "";};
  for(const enter of [
    ()=>a.input("SYNTHETIC",true),
    ()=>a.input("SYNTHETIC",true,undefined,"DRAFT_AMOUNT" as never),
    ()=>a.input("SYNTHETIC",false,undefined,"B_SHORT"),
  ]){
    const failure=await enter().then(()=>{throw Error("UNEXPECTED_ROLE_SUCCESS");},e=>a.failure(e));
    expect(failure.predicate).toMatch(/^(PIN|RESET_CONFIRMATION)_IME_PORT_ACQUIRE$/);
    expect(touched).toBe(false);excluded(failure);
  }
});
it.each(["UNKNOWN","EXPIRED","UNSETTLED"] as const)("ORDERED-IME consumes no Back for a %s PIN decision",async mode=>{
  let time=1;
  const now=vi.spyOn(performance,"now").mockImplementation(()=>time);
  try{
    const f=textImeFixture(false,async slot=>{
      f.events.push(slot);
      if(mode==="UNKNOWN")return secret as unknown as "INTERACTIVE_IME";
      if(mode==="UNSETTLED")throw Error("QA_PROCESS_GROUP_UNRECONCILED");
      time+=30_000;return "INTERACTIVE_IME" as const;
    });
    const failure=await f.fail();
    expect(failure).toMatchObject({
      predicate:mode==="EXPIRED"?"PIN_IME_DISMISS":"PIN_IME_METADATA_ACQUIRE",
      cause:mode==="UNSETTLED"?"CHILD_GROUP_UNRECONCILED":"ANDROID_NATIVE_HINT_CAPTURE_REFUSED",
    });
    expect((await f.fail()).predicate).toBe("PIN_IME_PORT_ACQUIRE");
    expect(f.events).toEqual(["acquire","tap","text","B_SHORT"]);excluded(failure);
  }finally{now.mockRestore();}
});
it.each(["DISABLED","ENABLED"] as const)("ORDERED-IME B still evaluates a fresh %s Unlock after withholding Back",async mode=>{
  const a=new Android("source-only-adb","emulator-5580",root),events:string[]=[];
  let typed=false;
  a.captureTreeUsing(async()=>{
    events.push(typed?"fresh":"initial");
    return navigationFixtureTree(navigationFixtureText("Welcome back")+coldRestartPin()+
      navigationFixtureButton("Unlock app",{enabled:typed&&mode==="ENABLED"?"true":"false"}));
  },async slot=>{events.push(slot);return "WITHHOLD_BACK" as const;});
  a.run=async args=>{events.push(args[2]);if(args[2]==="text")typed=true;return args[1]==="am"&&args[2]==="start"?"Status: ok":"";};
  const result=await journey(a,pin,async(id,action)=>{if(id==="B-invalid-pin"){a.beginScenario();await action();}})
    .then(()=>null,error=>a.failure(error));
  const common=["initial","initial","tap","text","B_SHORT","fresh"];
  if(mode==="ENABLED"){
    expect(result).toMatchObject({predicate:"B_SHORT_UNLOCK_DISABLED",kind:"ASSERTION"});
    expect(events).toEqual(common);excluded(result);
  }else{
    expect(result).toBeNull();expect(events).toEqual([...common,"force-stop","start"]);
  }
});
it("ORDERED-IME routes C lock and resume through distinct fresh PIN entries",async()=>{
  const a=new Android("source-only-adb","emulator-5580",root),roles:string[]=[],actions:string[]=[];
  a.captureTreeUsing(async()=>coldRestartReady(),async slot=>{roles.push(slot);return "WITHHOLD_BACK" as const;});
  // Isolate routing. Only navigation and non-input state assertions use fake ports here.
  a.tap=async()=>{};
  a.text=async()=>[];
  a.run=async args=>{actions.push(args[2]==="keyevent"?args[3]:args[2]);return args[1]==="am"&&args[2]==="start"?"Status: ok":"";};
  await journey(a,pin,async(id,action)=>{
    if(id==="C-local-vault-empty"||id==="D-explicit-lock-and-os-background")await action();
  });
  expect(roles).toEqual(["C_UNLOCK","D_LOCK","D_RESUME"]);
  expect(actions).toEqual(["tap","text","tap","text","KEYCODE_HOME","start","tap","text"]);
});

// Test only the existing G branch with its synthetic transport. Keep typed content out of observations.
const resetContextRun=(a:Android)=>journey(a,pin,async(id,action)=>{
  if(id==="G-reset-cancel-confirm"){a.beginScenario();await action();}
});
const resetContextFailure=(a:Android)=>resetContextRun(a).then(
  ()=>{throw Error("EXPECTED_G_FAILURE");},error=>a.failure(error),
);
it.each([
  ["AFTER_CANCEL",1],["AFTER_CONFIRM",2],["AFTER_RELAUNCH",3],
] as const)("G-CONTEXT distinguishes the existing Workspace wait %s",async(phase,target)=>{
  vi.useFakeTimers();
  const {a}=coldRestartJourneyFixture("G-reset-cancel-confirm");
  const tap=a.tap.bind(a),send=a.run;
  let unlocks=0,held=0;
  // Only the chosen synthetic activation settles without changing the locked screen.
  a.tap=async label=>{
    if(label!=="Unlock app"||++unlocks!==target)return tap(label);
    a.run=async args=>{
      if(args[2]==="tap"){held++;return "";}
      return send(args);
    };
    try {await tap(label);} finally {a.run=send;}
  };
  const pending=resetContextFailure(a);
  await vi.runAllTimersAsync();
  const failure=await pending;
  expect(unlocks).toBe(target);expect(held).toBe(1);
  expect(failure).toMatchObject({
    predicate:"STATE_WORKSPACE_WAIT",cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",kind:"ASSERTION",
    lastMilestone:"CONTROL_UNLOCK_ACTIVATE",context:[phase,"STATE_WORKSPACE_WAIT"],
    waitObservation:{predicate:"STATE_WORKSPACE_WAIT",completed:false,acquisitionFailures:0},
  });
  expect(failure.context).toEqual([phase,"STATE_WORKSPACE_WAIT"]);
  expect(failure.waitObservation?.successfulTrees).toBeGreaterThan(0);
  expect(failure.waitObservation?.negativeObservations).toBe(failure.waitObservation?.successfulTrees);
  excluded(failure);
},5000);
it("G-CONTEXT preserves the original inner process failure and same error object",async()=>{
  const {a}=coldRestartJourneyFixture("G-reset-cancel-confirm");
  const send=a.run,unlock=a.unlock.bind(a);
  let original:unknown;
  a.run=async args=>{
    if(args[2]==="text")throw Error("QA_PROCESS_GROUP_UNRECONCILED");
    return send(args);
  };
  a.unlock=async(...args)=>{
    try {await unlock(...args);}catch(error){original=error;throw error;}
  };
  const thrown=await resetContextRun(a).then(()=>{throw Error("EXPECTED_PROCESS_FAILURE");},error=>error);
  expect(thrown).toBe(original);
  const failure=a.failure(thrown);
  expect(failure).toMatchObject({predicate:"PIN_INPUT",kind:"CHILD_PROCESS",cause:"CHILD_GROUP_UNRECONCILED"});
  expect(failure.context).toEqual(["AFTER_CANCEL","PIN_INPUT"]);
  expect(a.failure(thrown).context).toEqual(["AFTER_CANCEL","PIN_INPUT"]);excluded(failure);
},5000);
it.each([1,2])("G-CONTEXT leaves subsequent empty-queue failure %s untagged",async target=>{
  vi.useFakeTimers();
  const {a}=coldRestartJourneyFixture("G-reset-cancel-confirm");
  const text=a.text.bind(a),tree=a.tree.bind(a);
  let checks=0;
  a.text=async label=>{
    if(label!=="0 items"||++checks!==target)return text(label);
    a.tree=async()=>{throw Error("QA_PROCESS_RETENTION_FAILED");};
    try {return await text(label);} finally {a.tree=tree;}
  };
  const pending=resetContextFailure(a);
  await vi.runAllTimersAsync();
  const failure=await pending;
  expect(checks).toBe(target);
  expect(failure).toMatchObject({predicate:"STATE_EMPTY_QUEUE_WAIT",kind:"RETENTION",cause:"PRIVATE_RETENTION_FAILED"});
  expect(failure.context).toEqual(["STATE_EMPTY_QUEUE_WAIT"]);excluded(failure);
},5000);
it("G-CONTEXT does not credit confirmation when the reset field command fails",async()=>{
  const {a}=coldRestartJourneyFixture("G-reset-cancel-confirm");
  const send=a.run;let entries=0;
  a.run=async args=>{
    if(args[2]==="text"&&++entries===2)throw Error("QA_PROCESS_RETENTION_FAILED");
    return send(args);
  };
  const failure=await resetContextFailure(a);
  expect(entries).toBe(2);
  expect(failure).toMatchObject({predicate:"RESET_CONFIRMATION_INPUT",cause:"PRIVATE_RETENTION_FAILED"});
  expect(failure.context).toEqual(["RESET_CONFIRMATION_INPUT"]);excluded(failure);
},5000);
it("G-CONTEXT leaves an unclassified exception unknown without copying its message",async()=>{
  const {a}=coldRestartJourneyFixture("G-reset-cancel-confirm");
  const original=Error(secret);
  a.unlock=async()=>{throw original;};
  await expect(resetContextRun(a)).rejects.toBe(original);
  const failure=a.failure(original);
  expect(failure).toMatchObject({predicate:"SCENARIO_ASSERTION",cause:"ASSERTION_OR_OPERATION_UNKNOWN"});
  expect(failure.context).toEqual([]);excluded(failure);
},5000);
it("G-CONTEXT never labels a direct unlock outside the G journey",async()=>{
  const {a}=coldRestartJourneyFixture("G-reset-cancel-confirm");
  const failure=await a.unlock(pin,"G_CANCEL").then(()=>{throw Error("UNEXPECTED_UNLOCK");},error=>a.failure(error));
  expect(failure.predicate).toBe("PIN_FIELD_UNIQUE");
  expect(failure.context).toEqual(["PIN_FIELD_UNIQUE"]);excluded(failure);
},5000);

it.each([
  ["zero-exit timeout", "Starting: Intent\nStatus: timeout\nWaitTime: 8123\nComplete\n"],
  ["missing result", ""],
  ["unknown status", "Status: pending\nComplete"],
  ["lookalike success", "Status: okay\nComplete"],
  ["duplicate success", "Status: ok\nStatus: ok\nComplete"],
  ["contradiction", "Status: ok\r\nStatus: timeout\r\nComplete"],
  ["indented conflict", "Status: ok\n\tstatus : timeout\nComplete"],
  ["error", "Error: " + secret + "\nStatus: ok\nComplete"],
  ["exception", hostPath + " Exception " + pin + "\nStatus: ok\nComplete"],
] as const)("LAUNCH-STATUS refuses %s before reading the first screen", async (_kind, output) => {
  const device = new Android("source-only-adb", "emulator-5580", root);
  const calls: string[][] = [];
  let captures = 0;
  device.run = async args => { calls.push([...args]); return output; };
  device.captureTreeUsing(async () => { captures++; throw Error("UNEXPECTED_CAPTURE"); });

  const failure = await journey(device, pin, async (id, action) => {
    if (id === "A-clean-launch") { device.beginScenario(); await action(); }
  }).then(() => { throw Error("UNEXPECTED_LAUNCH_SUCCESS"); }, error => device.failure(error));

  expect(calls).toEqual([["shell", "am", "start", "-W", "-n", appId + "/.MainActivity"]]);
  expect(captures).toBe(0);
  expect(failure).toMatchObject({ cause: "ANDROID_ACTIVITY_LAUNCH_REFUSED", successfulTrees: 0, waitObservation: null });
  excluded(failure);
});

it.each([
  ["fresh", "Starting: Intent\nStatus: ok\nLaunchState: COLD\nWaitTime: 201\nComplete\n"],
  ["resume", "Warning: Activity not started, its current task has been brought to the front\r\nStatus: ok\r\nWaitTime: 12\r\nComplete\r\n"],
] as const)("LAUNCH-STATUS accepts %s and preserves the independent window refusal", async (_kind, output) => {
  const device = new Android("source-only-adb", "emulator-5580", root);
  let starts = 0, captures = 0;
  device.run = async args => {
    expect(args).toEqual(["shell", "am", "start", "-W", "-n", appId + "/.MainActivity"]);
    starts++;
    return output;
  };
  device.captureTreeUsing(async () => { captures++; throw Error("ANDROID_NATIVE_HINT_CAPTURE_REFUSED"); });

  const failure = await journey(device, pin, async (id, action) => {
    if (id === "A-clean-launch") { device.beginScenario(); await action(); }
  }).then(() => { throw Error("UNEXPECTED_LOCKED_SUCCESS"); }, error => device.failure(error));

  expect(starts).toBe(1);
  expect(captures).toBe(1);
  expect(failure).toMatchObject({
    predicate: "UI_TREE_NATIVE_HINT_CAPTURE", cause: "ANDROID_NATIVE_HINT_CAPTURE_REFUSED", successfulTrees: 0,
  });
  excluded(failure);
});

const cColdFailure=(a:Android)=>journey(a,pin,async(id,action)=>{
  if(id==="C-local-vault-empty"){a.beginScenario();await action();}
}).then(()=>{throw Error("UNEXPECTED_C_SUCCESS");},error=>a.failure(error));

it.each(["April fee","Science lab supplies","Hall booking","Recent drafts"])("C cold lock refuses a transient %s leak before the heading",async label=>{
  let reads=0;
  const f=inputFixtureAdapter(()=>++reads===1?navigationFixtureTree(navigationFixtureText(label)):coldRestartReady());
  const failure=await cColdFailure(f.a);
  expect(failure).toMatchObject({predicate:"C_LOCKED_FORM_READY",cause:"ANDROID_LOCKED_CONTENT_LEAK",kind:"ASSERTION",
    waitObservation:{completed:false,successfulTrees:1,negativeObservations:0}});
  expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
});

it.each([
  ["substring",()=>navigationFixtureText("Welcome back later"),"ANDROID_TEXT_TARGET_INELIGIBLE"],
  ["editable",()=>navigationFixtureField("","",{text:"Welcome back"}),"ANDROID_TEXT_TARGET_INELIGIBLE"],
  ["button",()=>navigationFixtureButton("Welcome back"),"ANDROID_TEXT_TARGET_INELIGIBLE"],
  ["duplicate",()=>navigationFixtureText("Welcome back")+navigationFixtureText("Welcome back"),"ANDROID_TEXT_NOT_UNIQUE"],
  ["empty bounds",()=>navigationFixtureNode({text:"Welcome back",bounds:"[0,0][0,0]"}),"ANDROID_CONTROL_BOUNDS_INVALID"],
] as const)("C cold lock refuses %s heading before PIN entry",async(_label,heading,cause)=>{
  const f=inputFixtureAdapter(()=>navigationFixtureTree(heading()+coldRestartPin()));
  const failure=await cColdFailure(f.a);
  expect(failure).toMatchObject({predicate:"STATE_LOCKED_WAIT",cause,kind:"ASSERTION"});
  expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
});

it("C cold lock preserves a fatal helper refusal after the initial blank WebView",async()=>{
  let reads=0;
  const f=inputFixtureAdapter(()=>{
    if(++reads===1)return coldRestartLoadingTree();
    throw Error("ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
  });
  const failure=await cColdFailure(f.a);
  expect(failure).toMatchObject({context:["C_LOCKED_FORM_READY","STATE_LOCKED_WAIT","UI_TREE","UI_TREE_NATIVE_HINT_CAPTURE"],
    predicate:"UI_TREE_NATIVE_HINT_CAPTURE",cause:"ANDROID_NATIVE_HINT_CAPTURE_REFUSED",kind:"UI_ACQUISITION",
    successfulTrees:1,negativePredicateObservations:1,acquisitionFailures:0,
    waitObservation:{completed:false,successfulTrees:1,negativeObservations:1,acquisitionFailures:0}});
  expect(f.captures()).toBe(2);expect(f.calls).toEqual([]);excluded(failure);
});

it("C cold lock refuses a ready heading arriving at the original deadline",async()=>{
  let now=0;
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>now);
  try{
    const f=inputFixtureAdapter(()=>{now=60_000;return coldRestartReady();});
    const failure=await cColdFailure(f.a);
    expect(failure).toMatchObject({predicate:"STATE_LOCKED_WAIT",cause:"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY",elapsedMs:60_000});
    expect(f.captures()).toBe(1);expect(f.calls).toEqual([]);excluded(failure);
  }finally{clock.mockRestore();}
});
