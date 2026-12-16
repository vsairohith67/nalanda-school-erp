import assert from "node:assert/strict";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { producerProcess, type ProducerProcessObserver, type ProducerProcessObservation } from "../../../../scripts/portable/producer-process";

export const hintReaderPackage = "com.nalandaps.qa.snapshot";
export const hintReaderComponent = `${hintReaderPackage}/.SnapshotInstrumentation`;
const sourceRoot = "apps/nalanda-cross-platform/tests/native/android-hint-reader/";
const protocol = "NPS_NATIVE_HINT_TREE_V1";
const imeProtocol = "NPS_NATIVE_DRAFT_IME_V1";
export type DraftField = "DRAFT_PURPOSE" | "DRAFT_AMOUNT";
export type TextImeDecision = "INTERACTIVE_IME" | "WITHHOLD_BACK";
// Host-only slots. No role, field, value or window identifier is sent to the helper.
const textImeOrder = [
  "B_SHORT", "C_UNLOCK", "DRAFT_PURPOSE", "DRAFT_AMOUNT",
  "D_LOCK", "D_RESUME", "E_WRONG", "E_COLD",
  "G_CANCEL", "RESET_CONFIRMATION", "G_NEW", "G_COLD",
] as const;
export type TextImeSlot = typeof textImeOrder[number];
export type PinImeSlot = Exclude<TextImeSlot,DraftField|"RESET_CONFIRMATION">;
const limit = 65536;
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const refusal = "ANDROID_NATIVE_HINT_CAPTURE_REFUSED";
export type HelperStage = "android-helper-install"|"android-helper-uninstall";
export type HelperRun = (args: string[], stage?: HelperStage, rejectStderr?: boolean) => Promise<string>;
// Fixed diagnostic categories only. They never authorise a failed capture.
export const nativeHintGuards = ["NONCE","AUTOMATION","SERVICE_INFO","SERVICE_CONFIGURATION","IDLE_READINESS","ROOT_OWNERSHIP","WINDOW_OWNERSHIP","DISPLAY_REGION","ROOT_VISIBILITY","NODE_TREE","SERIALIZATION","REQUEST_MODE","ROOT_LOOKUP","ROOT_MISSING","ROOT_PACKAGE_LOOKUP","ROOT_PACKAGE_MISSING","ROOT_PACKAGE_COMPARISON","ROOT_PACKAGE_MISMATCH","IME_WINDOWS","IME_WINDOW_SCOPE","IME_APP_AUTHORITY","IME_OTHER_WINDOW","IME_AMBIGUOUS","TREE_WINDOW_LIST","TREE_WINDOW_SCOPE","TREE_WINDOW_FOCUS","TREE_WINDOW_MISSING","TREE_WINDOW_REFRESH","TREE_SIGNAL_MISSING","TREE_SIGNAL_CONFLICT","TREE_SIGNAL_MISMATCH"] as const;
export type NativeHintGuard = typeof nativeHintGuards[number];
export type HintCaptureFailure = {
  stage: "ADMISSION"|"INSTRUMENTATION"|"BUNDLE"|"CANONICAL_TREE"|"RECONCILIATION";
  guard: "ADMISSION"|"INSTRUMENTATION_OPERATION"|"FINAL_FRAME"|"PAYLOAD_METADATA"|"PAYLOAD_INTEGRITY"|"UTF8_XML_FRAME"|"TREE_FRAMING"|"TREE_STRUCTURE"|"TREE_ENTITY"|"TREE_ATTRIBUTE"|"TREE_METADATA"|"TREE_ATTRIBUTE_SCOPE"|"TREE_SECRET_REDACTION"|"TREE_SECRET_ANCESTRY"|"TREE_COMPLETION"|"NATIVE_REFUSAL"|"HOST_SETTLEMENT"|"INSTALLED_IDENTITY"|"OWNED_STOP"|"PROCESS_QUERY"|"PROCESS_ABSENCE";
  nativeGuard?: NativeHintGuard;
};
function noteHintGuard(trace: HintCaptureFailure|undefined, stage: HintCaptureFailure["stage"], guard: HintCaptureFailure["guard"]) {
  if(trace){trace.stage=stage;trace.guard=guard;}
}
/** A failure-only exact frame projection. It never returns XML or capture authority. */
export function projectNativeHintRefusal(output:string,nonce:string):NativeHintGuard|null {
  return projectRefusalFor(output,nonce,protocol);
}
function projectRefusalFor(output:string,nonce:string,expected:typeof protocol|typeof imeProtocol):NativeHintGuard|null {
  if(typeof output!=="string" || typeof nonce!=="string" || !/^[a-f0-9]{32}$/.test(nonce) || Buffer.byteLength(output,"utf8")>1024) return null;
  const fields=new Map<string,string>();let finished=false;
  for(const line of output.split(/\r?\n/)) {
    if(line==="")continue;
    if(line==="INSTRUMENTATION_CODE: 0"){if(finished)return null;finished=true;continue;}
    const match=/^INSTRUMENTATION_RESULT: (nps_[a-z0-9]+)=(.*)$/.exec(line);
    if(finished || !match || !["nps_protocol","nps_nonce","nps_status","nps_guard"].includes(match[1]) || fields.has(match[1]))return null;
    fields.set(match[1],match[2]);
  }
  if(!finished || fields.size!==4 || fields.get("nps_protocol")!==expected || fields.get("nps_nonce")!==nonce || fields.get("nps_status")!=="REFUSED")return null;
  return nativeHintGuards.find(value=>value===fields.get("nps_guard"))??null;
}

function parseDraftIme(output:string,nonce:string,trace:HintCaptureFailure):TextImeDecision {
  noteHintGuard(trace,"BUNDLE","FINAL_FRAME");
  assert(typeof output==="string" && Buffer.byteLength(output,"utf8")<=1024 && /^[a-f0-9]{32}$/.test(nonce),refusal);
  const fields=new Map<string,string>();
  let finished=false;
  for (const line of output.split(/\r?\n/)) {
    if (line==="") continue;
    if (line==="INSTRUMENTATION_CODE: -1") {assert(!finished,refusal);finished=true;continue;}
    const match=/^INSTRUMENTATION_RESULT: (nps_protocol|nps_nonce|nps_status|nps_ime)=([A-Za-z0-9_]+)$/.exec(line);
    assert(!finished && match && !fields.has(match[1]),refusal);
    fields.set(match[1],match[2]);
  }
  const decision=fields.get("nps_ime");
  assert(finished && fields.size===4 && fields.get("nps_protocol")===imeProtocol && fields.get("nps_nonce")===nonce && fields.get("nps_status")==="PASS",refusal);
  assert(decision==="INTERACTIVE_IME" || decision==="WITHHOLD_BACK",refusal);
  return decision;
}

export type HelperState = {
  absent: boolean; installAttempts: number; installed: boolean; hashVerified: boolean;
  captures: number; remote: "NOT_EXECUTED"|"SETTLED"|"UNKNOWN";
  cleanup: "NOT_EXECUTED"|"VERIFIED"|"UNRECONCILED";
  captureFailure?: Readonly<HintCaptureFailure>;
};
export function helperState(): HelperState {
  return {absent:false,installAttempts:0,installed:false,hashVerified:false,captures:0,remote:"NOT_EXECUTED",cleanup:"NOT_EXECUTED"};
}

/** Only a complete, request-bound final instrumentation Bundle is a capture. */
export function parseHintBundle(output: string, nonce: string, trace?:HintCaptureFailure): string {
  noteHintGuard(trace,"BUNDLE","FINAL_FRAME");
  assert(/^[a-f0-9]{32}$/.test(nonce) && Buffer.byteLength(output,"utf8") <= 100000, refusal);
  const fields = new Map<string,string>();let finished = false;
  const allowed = new Set(["nps_protocol","nps_nonce","nps_status","nps_payload","nps_bytes","nps_sha256"]);
  for (const line of output.split(/\r?\n/)) {
    if (line === "") continue;
    if (line === "INSTRUMENTATION_CODE: -1") {assert(!finished,refusal);finished=true;continue;}
    const match = /^INSTRUMENTATION_RESULT: (nps_[a-z0-9]+)=(.*)$/.exec(line);
    assert(!finished && match && allowed.has(match[1]) && !fields.has(match[1]),refusal);
    fields.set(match[1],match[2]);
  }
  assert(finished && fields.size === 6 && fields.get("nps_protocol") === protocol && fields.get("nps_nonce") === nonce && fields.get("nps_status") === "PASS",refusal);
  noteHintGuard(trace,"BUNDLE","PAYLOAD_METADATA");
  const encoded = fields.get("nps_payload")!, size = fields.get("nps_bytes")!, sha = fields.get("nps_sha256")!;
  assert(/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) && /^(?:[1-9][0-9]{0,4})$/.test(size) && /^[a-f0-9]{64}$/.test(sha),refusal);
  noteHintGuard(trace,"BUNDLE","PAYLOAD_INTEGRITY");
  const bytes=Buffer.from(encoded,"base64");
  assert(bytes.length > 0 && bytes.length <= limit && bytes.length === Number(size) && bytes.toString("base64") === encoded && digest(bytes) === sha,refusal);
  noteHintGuard(trace,"BUNDLE","UTF8_XML_FRAME");
  const xml=bytes.toString("utf8");
  assert(Buffer.from(xml,"utf8").equals(bytes) && xml.startsWith("<hierarchy>") && xml.endsWith("</hierarchy>") && !/<!|<\?/.test(xml),refusal);
  return canonicalHintXml(xml,trace);
}
function canonicalHintXml(xml:string,trace?:HintCaptureFailure):string {
  noteHintGuard(trace,"CANONICAL_TREE","TREE_FRAMING");
  // This protocol has only hierarchy/node elements and attributes: no text, DTD or PI.
  const tags:string[]=[];let start=0,quote="";
  for(let i=0;i<xml.length;i++) {
    if(i===start)assert(xml[i]==="<",refusal);
    if(quote){if(xml[i]===quote)quote="";}
    else if(xml[i]==='"'||xml[i]==="'")quote=xml[i];
    else if(xml[i]===">"){tags.push(xml.slice(start,i+1));start=i+1;}
  }
  assert(start===xml.length && quote==="",refusal);
  let depth=0, roots=0, nodes=0, rootNodes=0;const secrets:boolean[]=[];const canonical:string[]=[];
  const named:Record<string,string>={amp:"&",lt:"<",gt:">",quot:'"',apos:"'"};
  const decode=(value:string)=>{
    noteHintGuard(trace,"CANONICAL_TREE","TREE_ENTITY");
    assert(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) && !/&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[a-fA-F0-9]+);)/.test(value),refusal);
    return value.replace(/&([^;]+);/g,(_all,entity:string)=>{
      if(Object.hasOwn(named,entity))return named[entity];
      const n=entity.startsWith("#x")?parseInt(entity.slice(2),16):Number(entity.slice(1));
      assert(Number.isSafeInteger(n) && (n===9||n===10||n===13||n>=32&&n<=0xd7ff||n>=0xe000&&n<=0xfffd||n>=0x10000&&n<=0x10ffff),refusal);return String.fromCodePoint(n);
    });
  };
  const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll("'","&apos;");
  for(const tag of tags) {
    noteHintGuard(trace,"CANONICAL_TREE","TREE_STRUCTURE");
    if(tag==="<hierarchy>"){assert(depth===0 && roots++===0,refusal);depth++;secrets.push(false);canonical.push(tag);}
    else if(tag==="</hierarchy>"){assert(depth===1,refusal);depth--;secrets.pop();canonical.push(tag);}
    else if(tag==="</node>"){assert(depth>1,refusal);depth--;secrets.pop();canonical.push(tag);}
    else {
      assert(depth>=1 && depth<=129 && ++nodes<=1000 && /^<node\s/.test(tag),refusal);
      if(depth===1)assert(++rootNodes===1,refusal);
      const attrs=new Map<string,string>();let at=5;
      const attr=/\s+([\w-]+)=(?:"([^"<]*)"|'([^'<]*)')/y;
      while(at<tag.length) {
        attr.lastIndex=at;const item=attr.exec(tag);if(!item)break;
        noteHintGuard(trace,"CANONICAL_TREE","TREE_ATTRIBUTE");
        assert(!attrs.has(item[1]),refusal);attrs.set(item[1],decode(item[2]??item[3]));at=attr.lastIndex;
      }
      noteHintGuard(trace,"CANONICAL_TREE","TREE_ATTRIBUTE");
      assert(/^\s*\/?>$/.test(tag.slice(at)),refusal);
      const metadata=["package","class","password","focused","clickable","enabled","bounds"],values=["text","content-desc","resource-id","hint"];
      noteHintGuard(trace,"CANONICAL_TREE","TREE_METADATA");
      assert(metadata.every(key=>attrs.has(key)) && attrs.get("package")==="com.nalandaps.erp" && ["password","focused","clickable","enabled"].every(key=>/^(?:true|false)$/.test(attrs.get(key)!)) && /^\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]$/.test(attrs.get("bounds")!),refusal);
      noteHintGuard(trace,"CANONICAL_TREE","TREE_ATTRIBUTE_SCOPE");
      assert([...attrs.keys()].every(key=>metadata.includes(key)||values.includes(key)),refusal);
      noteHintGuard(trace,"CANONICAL_TREE","TREE_SECRET_REDACTION");
      assert(attrs.get("password")==="true" ? values.every(key=>!attrs.has(key)) : values.every(key=>attrs.has(key)),refusal);
      noteHintGuard(trace,"CANONICAL_TREE","TREE_SECRET_ANCESTRY");
      const secret=attrs.get("password")==="true";assert(!secrets.includes(true)||secret,refusal);
      canonical.push("<node "+[...attrs].map(([key,value])=>`${key}="${escape(value)}"`).join(" ")+(tag.endsWith("/>")?"/>":">"));
      if(!tag.endsWith("/>")){depth++;secrets.push(secret);}
    }
  }
  noteHintGuard(trace,"CANONICAL_TREE","TREE_COMPLETION");
  assert(roots===1 && nodes>0 && rootNodes===1 && depth===0 && secrets.length===0,refusal);
  return canonical.join("");
}

/** Only the freshly generated one-alias, nonrotation helper producer may use this.
 * Reference parser only; not called by the runtime ownership/admission path.
 * The CLI is not an all-history verifier. Every printed certificate is bound to
 * the freshly exported owned alias DER; human fingerprint values grant no trust.
 */
export function ownedHelperCertificate(output:string, expectedDer:Buffer) {
  const refuse=(kind:"EXPECTED_DER"|"STREAM"|"GROUP"|"PEM"|"IDENTITY"):never=>{throw Error("ANDROID_HINT_READER_CERTIFICATE_"+kind+"_REFUSED");};
  const require=(value:unknown,kind:Parameters<typeof refuse>[0])=>{if(!value)refuse(kind);};
  require(Buffer.isBuffer(expectedDer) && expectedDer.length>0 && expectedDer.length<=16384,"EXPECTED_DER");
  const expected=Buffer.from(expectedDer);
  try {require(new X509Certificate(expected).raw.equals(expected),"EXPECTED_DER");} catch {refuse("EXPECTED_DER");}
  require(Buffer.byteLength(output,"utf8")>0 && Buffer.byteLength(output,"utf8")<=65536 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\r(?!\n)/.test(output),"STREAM");
  const lines=output.replaceAll("\r\n","\n").split("\n");if(lines.at(-1)==="")lines.pop();
  const prefixes=new Set<string>();let at=0,count=0,mode:"ordinary"|"ranged"|null=null;
  while(at<lines.length) {
    require(count<8,"GROUP");
    const header=/^(Signer #1|Signer \(minSdkVersion=([0-9]{1,10})(?: \(dev release=true\))?, maxSdkVersion=([0-9]{1,10})\)) certificate DN: [^\r\n]{0,4096}$/.exec(lines[at++]);
    require(header && !lines[at-1].includes("-----"),"GROUP");const prefix=header![1];require(!prefixes.has(prefix),"GROUP");prefixes.add(prefix);
    if(prefix==="Signer #1"){require(mode===null && count===0,"GROUP");mode="ordinary";}
    else {const min=Number(header![2]),max=Number(header![3]);require(mode!=="ordinary" && Number.isSafeInteger(min) && Number.isSafeInteger(max) && min<=max && max<=2147483647,"GROUP");mode="ranged";}
    // Nonverbose printCertificate emits three informational certificate fields.
    // Their spelling/values are not identity; interrupted/foreign groups refuse.
    for(let i=0;i<3;i++) {const line=lines[at++];require(typeof line==="string" && line.length<=8192 && line.startsWith(prefix+" certificate ") && !line.startsWith(prefix+" certificate DN:") && !line.includes("-----"),"GROUP");}
    require(lines[at++]==="-----BEGIN CERTIFICATE-----","PEM");const encodedLines:string[]=[];
    while(at<lines.length && lines[at]!=="-----END CERTIFICATE-----") {
      const line=lines[at++];require(/^[A-Za-z0-9+/]{1,64}={0,2}$/.test(line) && line.length<=64,"PEM");encodedLines.push(line);
    }
    require(at<lines.length && lines[at++]==="-----END CERTIFICATE-----" && encodedLines.length>0,"PEM");
    require(encodedLines.slice(0,-1).every(line=>line.length===64 && !line.includes("=")),"PEM");
    const encoded=encodedLines.join("");require(encoded.length<=21848,"PEM");const der=Buffer.from(encoded,"base64");
    require(der.length>0 && der.length<=16384 && der.toString("base64")===encoded,"PEM");
    try {require(new X509Certificate(der).raw.equals(der),"PEM");} catch {refuse("PEM");}
    require(der.equals(expected),"IDENTITY");count++;
  }
  require(count>0,"GROUP");
  return {sha256:digest(expected),printedCertificates:count,scope:"FRESH_ONE_ALIAS_NONROTATION_HELPER" as const};
}

const apiProtocol = "NPS_HELPER_APK_VERIFY_V1";
const apiReasons = ["INPUT","EXPECTED_DER","VERIFY","ERRORS","WARNINGS","SIGNER_SET","IDENTITY","LINEAGE","IGNORED_V1","STAMP","API_UNAVAILABLE","API_EXCEPTION"] as const;
type ApiReason = typeof apiReasons[number];
const apiRefusal = "ANDROID_HINT_READER_API_PROTOCOL_REFUSED";
function apiFrame(stdout:Buffer,stderr:Buffer):"PASS"|ApiReason|null {
  if(!Buffer.isBuffer(stdout)||!Buffer.isBuffer(stderr)||stdout.length===0||stdout.length>128||stderr.length!==0||!stdout.every(byte=>byte<=127))return null;
  const text=stdout.toString("ascii");
  if(text===`${apiProtocol} PASS\n`)return "PASS";
  for(const reason of apiReasons)if(text===`${apiProtocol} FAIL ${reason}\n`)return reason;
  return null;
}
/** One invocation, immutable finite snapshot; no raw failed stdout is returned or exposed. */
async function verifyOwnedHelperApi(run:(observe:ProducerProcessObserver)=>Promise<string>,unchanged:()=>void,observe?:ProducerProcessObserver):Promise<void> {
  type Snapshot=Readonly<Pick<ProducerProcessObservation,"exit"|"signal"|"timedOut"|"cancelled"|"startupFailed"|"outputLimit"|"terminationFailed"|"closed"> & {stageMatches:boolean;frame:"PASS"|ApiReason|null}>;
  let snapshot:Snapshot|null=null,calls=0,forwarded=false;
  const wrapped:ProducerProcessObserver=async outcome=>{
    assert(++calls===1,apiRefusal);
    // Copy fixed fields/frame BEFORE forwarding a possibly mutating async observer.
    snapshot=Object.freeze({exit:outcome.exit,signal:outcome.signal,timedOut:outcome.timedOut,cancelled:outcome.cancelled,startupFailed:outcome.startupFailed,outputLimit:outcome.outputLimit,terminationFailed:outcome.terminationFailed,closed:outcome.closed,stageMatches:outcome.stage==="android-helper-api-verify",frame:apiFrame(outcome.stdout,outcome.stderr)});
    await observe?.(outcome);forwarded=true;
  };
  const natural=(exit:number)=>calls===1 && forwarded && snapshot!==null && snapshot.stageMatches && snapshot.exit===exit && snapshot.signal===null && snapshot.closed===true && snapshot.timedOut===false && snapshot.cancelled===false && snapshot.startupFailed===false && snapshot.outputLimit===false && snapshot.terminationFailed===false;
  unchanged();let output:string;
  try {output=await run(wrapped);} catch(error) {
    const observed=snapshot as Snapshot|null;
    if(error instanceof Error && error.message==="QA_PROCESS_FAILED_OR_CANCELLED" && natural(1) && observed?.frame && observed.frame!=="PASS") {
      unchanged();throw Error(`ANDROID_HINT_READER_API_${observed.frame}_REFUSED`);
    }
    // In particular, original retention/startup/timeout/unsettled errors win.
    throw error;
  }
  const observed=snapshot as Snapshot|null;
  assert(natural(0) && observed?.frame==="PASS" && output===`${apiProtocol} PASS\n`,apiRefusal);
  unchanged();
}
/** Mandatory independent CLI verification always precedes the structured ownership gate. */
export async function verifyOwnedHelperApk(cli:()=>Promise<string>,api:(observe:ProducerProcessObserver)=>Promise<string>,unchanged:()=>void,observe?:ProducerProcessObserver):Promise<void> {
  unchanged();await cli();unchanged();await verifyOwnedHelperApi(api,unchanged,observe);
}
/** Private byte binding; every recheck repeats regular-file, symlink, size and path guards. */
export function helperInputBinding(files:Readonly<Record<string,{file:string;max?:number;expectedSha256?:string}>>) {
  const entries=Object.entries(files);assert(entries.length>0 && entries.length<=64,"ANDROID_HINT_READER_INPUT_SET_REFUSED");
  const saved=entries.map(([name,entry])=>{
    const real=ownFile(entry.file,entry.max),sha256=digest(readFileSync(real));
    assert(entry.expectedSha256===undefined || typeof entry.expectedSha256==="string" && /^[a-f0-9]{64}$/.test(entry.expectedSha256) && sha256===entry.expectedSha256,"ANDROID_HINT_READER_INPUT_CHANGED");
    return Object.freeze({name,file:entry.file,max:entry.max??5000000,real,sha256});
  });
  const hashes=Object.freeze(Object.fromEntries(saved.map(entry=>[entry.name,entry.sha256])));
  return Object.freeze({hashes,assertUnchanged:()=>{
    for(const entry of saved)assert(ownFile(entry.file,entry.max)===entry.real && digest(readFileSync(entry.real))===entry.sha256,"ANDROID_HINT_READER_INPUT_CHANGED");
  }});
}

/** APK binary-manifest readback; only this self-targeted, permission-free helper. */
export function validateHelperManifest(output:string) {
  assert(output.length <= 32768,"ANDROID_HINT_READER_MANIFEST_REFUSED");
  const entries:{name:string;indent:number;attrs:Map<string,string>}[]=[];let current:typeof entries[number]|undefined;
  for(const line of output.split(/\r?\n/)) {
    const element=/^(\s*)E: ([\w-]+) \(line=\d+\)$/.exec(line);
    if(element){current={name:element[2],indent:element[1].length,attrs:new Map()};entries.push(current);continue;}
    const attr=/^\s*A: ((?:android:)?[\w]+)(?:\([^)]*\))?=(.*)$/.exec(line);
    if(attr){assert(current && !current.attrs.has(attr[1]),"ANDROID_HINT_READER_MANIFEST_REFUSED");current.attrs.set(attr[1],attr[2]);continue;}
    assert(line==="" || /^\s*N: android=http:\/\/schemas\.android\.com\/apk\/res\/android$/.test(line),"ANDROID_HINT_READER_MANIFEST_REFUSED");
  }
  assert(entries.length===4 && entries[0].name==="manifest" && entries.slice(1).every(e=>e.indent===entries[0].indent+2),"ANDROID_HINT_READER_MANIFEST_REFUSED");
  const one=(name:string)=>{const matches=entries.filter(e=>e.name===name);assert(matches.length===1,"ANDROID_HINT_READER_MANIFEST_REFUSED");return matches[0].attrs;};
  const manifest=one("manifest"),sdk=one("uses-sdk"),instrumentation=one("instrumentation"),app=one("application");
  const known={manifest:["package","android:versionCode","android:versionName","platformBuildVersionCode","platformBuildVersionName","android:compileSdkVersion","android:compileSdkVersionCodename"],"uses-sdk":["android:minSdkVersion","android:targetSdkVersion"],instrumentation:["android:name","android:targetPackage","android:functionalTest","android:handleProfiling"],application:["android:debuggable","android:testOnly","android:allowBackup","android:label"]};
  for(const entry of entries)assert([...entry.attrs.keys()].every(key=>known[entry.name as keyof typeof known]?.includes(key)),"ANDROID_HINT_READER_MANIFEST_REFUSED");
  const literal=(attrs:Map<string,string>,key:string,value:string)=>assert(attrs.get(key)===`"${value}" (Raw: "${value}")`,"ANDROID_HINT_READER_MANIFEST_REFUSED");
  literal(manifest,"package",hintReaderPackage);literal(instrumentation,"android:name",`${hintReaderPackage}.SnapshotInstrumentation`);literal(instrumentation,"android:targetPackage",hintReaderPackage);
  assert(sdk.get("android:minSdkVersion")==="(type 0x10)0x1c" && sdk.get("android:targetSdkVersion")==="(type 0x10)0x23","ANDROID_HINT_READER_MANIFEST_REFUSED");
  assert(app.get("android:debuggable")==="(type 0x12)0xffffffff" && app.get("android:testOnly")==="(type 0x12)0xffffffff" && app.get("android:allowBackup")==="(type 0x12)0x0","ANDROID_HINT_READER_MANIFEST_REFUSED");
}

function ownFile(file:string,max=5000000) {
  const st=lstatSync(file);assert(st.isFile() && !st.isSymbolicLink() && st.size>0 && st.size<=max,"ANDROID_HINT_READER_FILE_REFUSED");return realpathSync(file);
}
export async function buildHintReader(aapt:string,productMetadata:string,workspace:string,output:string,observe?:ProducerProcessObserver) {
  assert(process.platform==="linux" && process.env.GITHUB_ACTIONS==="true" && process.env.RUNNER_ENVIRONMENT==="github-hosted","ANDROID_HINT_READER_BUILD_SCOPE_REFUSED");
  const sdkHome=realpathSync(process.env.ANDROID_HOME!),toolDir=path.dirname(realpathSync(aapt));
  assert(path.dirname(path.dirname(toolDir))===sdkHome,"ANDROID_HINT_READER_SDK_BINDING_REFUSED");
  const compile=[...productMetadata.matchAll(/\bcompileSdkVersion='([1-9][0-9]{1,2})'/g)];
  assert(compile.length===1,"ANDROID_HINT_READER_COMPILE_SDK_REFUSED");
  const androidJar=ownFile(path.join(sdkHome,"platforms",`android-${compile[0][1]}`,"android.jar"),100000000);
  const javaHome=realpathSync(process.env.JAVA_HOME!),tools={java:ownFile(path.join(javaHome,"bin/java"),100000000),javac:ownFile(path.join(javaHome,"bin/javac"),100000000),keytool:ownFile(path.join(javaHome,"bin/keytool"),100000000),aapt:ownFile(aapt,100000000),aapt2:ownFile(path.join(toolDir,"aapt2"),100000000),d8:ownFile(path.join(toolDir,"d8")),zipalign:ownFile(path.join(toolDir,"zipalign"),100000000),apksigner:ownFile(path.join(toolDir,"apksigner"))};
  const apksignerJar=ownFile(path.join(toolDir,"lib/apksigner.jar"),100000000),d8Jar=ownFile(path.join(toolDir,"lib/d8.jar"),100000000);
  const toolInputs=helperInputBinding({...Object.fromEntries(Object.entries(tools).map(([name,file])=>[name,{file,max:name==="d8"||name==="apksigner"?5000000:100000000}])),apksignerJar:{file:apksignerJar,max:100000000},d8Jar:{file:d8Jar,max:100000000},androidJar:{file:androidJar,max:100000000}});
  // This sibling is outside every native artifact upload path, including private
  // process evidence. Its ephemeral test keystore and helper APK are never uploaded.
  const temp=realpathSync(process.env.RUNNER_TEMP!);assert(realpathSync(path.dirname(output))===temp,"ANDROID_HINT_READER_BUILD_OUTPUT_REFUSED");
  const build=path.join(temp,"native-hint-reader-build-"+randomBytes(16).toString("hex"));assert(!existsSync(build),"ANDROID_HINT_READER_BUILD_OUTPUT_EXISTS");mkdirSync(build,{mode:0o700});
  const run=(stage:string,tool:string,args:string[],env?:Record<string,string>)=>producerProcess({stage,tool,args,env,timeoutMs:30000},build,undefined,observe);
  const version=(await run("android-helper-javac",tools.javac,["--version"])).trim();assert(/^javac 17\.[0-9]+\.[0-9]+(?:[+\w.-]*)?$/.test(version),"ANDROID_HINT_READER_JDK_REFUSED");
  const source=execFileSync("git",["rev-parse","HEAD"],{cwd:workspace,encoding:"utf8",windowsHide:true}).trim(),tree=execFileSync("git",["show","-s","--format=%T",source],{cwd:workspace,encoding:"utf8",windowsHide:true}).trim();
  const assertHead=()=>assert(execFileSync("git",["rev-parse","HEAD"],{cwd:workspace,encoding:"utf8",windowsHide:true}).trim()===source,"ANDROID_HINT_READER_SOURCE_MISMATCH");
  assertHead();
  const sources:Record<string,string>={};
  const builderSource="apps/nalanda-cross-platform/tests/native/android-hint-reader.ts",builderBytes=readFileSync(ownFile(path.join(workspace,...builderSource.split("/"))));
  assert(execFileSync("git",["show",`${source}:${builderSource}`],{cwd:workspace,windowsHide:true}).equals(builderBytes),"ANDROID_HINT_READER_SOURCE_MISMATCH");sources[builderSource]=digest(builderBytes);
  for(const name of ["SnapshotInstrumentation.java","AndroidManifest.xml","OwnedHelperApkVerifier.java"]) {
    const relative=sourceRoot+name,original=ownFile(path.join(workspace,...relative.split("/"))),bytes=readFileSync(original);
    assert(execFileSync("git",["show",`${source}:${relative}`],{cwd:workspace,windowsHide:true}).equals(bytes),"ANDROID_HINT_READER_SOURCE_MISMATCH");
    sources[relative]=digest(bytes);writeFileSync(path.join(build,name),bytes,{flag:"wx",mode:0o600});
  }
  const sourceInputs=helperInputBinding({builder:{file:path.join(workspace,...builderSource.split("/")),expectedSha256:sources[builderSource]},...Object.fromEntries(["SnapshotInstrumentation.java","AndroidManifest.xml","OwnedHelperApkVerifier.java"].flatMap((name,index)=>[["source"+index,{file:path.join(workspace,...(sourceRoot+name).split("/")),expectedSha256:sources[sourceRoot+name]}],["copy"+index,{file:path.join(build,name),expectedSha256:sources[sourceRoot+name]}]]))});
  const assertSource=()=>{sourceInputs.assertUnchanged();assertHead();};
  toolInputs.assertUnchanged();assertSource();
  const classes=path.join(build,"classes");mkdirSync(classes,{mode:0o700});
  await run("android-helper-javac",tools.javac,["-source","8","-target","8","-bootclasspath",androidJar,"-sourcepath","","-implicit:none","-d",classes,path.join(build,"SnapshotInstrumentation.java")]);
  const compiled=["SnapshotInstrumentation.class","SnapshotInstrumentation$BoundedBytes.class"].map(name=>ownFile(path.join(classes,"com/nalandaps/qa/snapshot",name)));
  await run("android-helper-dex",tools.d8,["--lib",androidJar,"--min-api","28","--output",build,...compiled]);ownFile(path.join(build,"classes.dex"));
  // Host verifier classes have a separate root and NEVER enter D8 or the APK.
  const hostClasses=path.join(build,"host-classes");mkdirSync(hostClasses,{mode:0o700});
  await run("android-helper-api-javac",tools.javac,["--release","17","-encoding","UTF-8","-proc:none","-classpath",apksignerJar,"-sourcepath","","-implicit:none","-d",hostClasses,path.join(build,"OwnedHelperApkVerifier.java")]);
  const hostNames=["OwnedHelperApkVerifier.class","OwnedHelperApkVerifier$Reason.class","OwnedHelperApkVerifier$Refused.class"],hostPackage=path.join(hostClasses,"com/nalandaps/qa/host");
  assert(JSON.stringify(readdirSync(hostPackage).sort())===JSON.stringify([...hostNames].sort()),"ANDROID_HINT_READER_HOST_CLASSES_REFUSED");
  const hostCompiled=hostNames.map(name=>ownFile(path.join(hostPackage,name)));
  const classInputs=helperInputBinding({...Object.fromEntries([...compiled,...hostCompiled].map((file,index)=>["class"+index,{file}])),dex:{file:path.join(build,"classes.dex")}});
  toolInputs.assertUnchanged();assertSource();classInputs.assertUnchanged();
  const unsigned=path.join(build,"unsigned.apk"),aligned=path.join(build,"aligned.apk"),apk=path.join(build,"helper.apk");
  await run("android-helper-manifest",tools.aapt2,["link","-I",androidJar,"--manifest",path.join(build,"AndroidManifest.xml"),"-o",unsigned]);
  await run("android-helper-package",tools.aapt,["add",unsigned,"classes.dex"]);
  await run("android-helper-align",tools.zipalign,["4",unsigned,aligned]);
  const password=randomBytes(24).toString("hex"),env={NALANDA_QA_HELPER_TEST_PASSWORD:password},key=path.join(build,"test-only.p12");
  await run("android-helper-keygen",tools.keytool,["-genkeypair","-keystore",key,"-storetype","PKCS12","-storepass:env","NALANDA_QA_HELPER_TEST_PASSWORD","-keypass:env","NALANDA_QA_HELPER_TEST_PASSWORD","-alias","synthetic-qa-only","-keyalg","RSA","-keysize","2048","-validity","2","-dname","CN=Synthetic Native QA Only","-noprompt"],env);chmodSync(key,0o600);
  const keySha256=digest(readFileSync(ownFile(key))),expectedCert=path.join(build,"expected-cert.der");
  assert(!existsSync(expectedCert),"ANDROID_HINT_READER_CERTIFICATE_EXPORT_REFUSED");
  await run("android-helper-export-cert",tools.keytool,["-exportcert","-keystore",key,"-storetype","PKCS12","-storepass:env","NALANDA_QA_HELPER_TEST_PASSWORD","-alias","synthetic-qa-only","-file",expectedCert],env);
  const expectedDer=readFileSync(ownFile(expectedCert,16384));chmodSync(expectedCert,0o600);
  assert(digest(readFileSync(ownFile(key)))===keySha256,"ANDROID_HINT_READER_KEYSTORE_CHANGED");
  await run("android-helper-sign",tools.apksigner,["sign","--ks",key,"--ks-key-alias","synthetic-qa-only","--ks-pass","env:NALANDA_QA_HELPER_TEST_PASSWORD","--key-pass","env:NALANDA_QA_HELPER_TEST_PASSWORD","--out",apk,aligned],env);
  assert(digest(readFileSync(ownFile(key)))===keySha256,"ANDROID_HINT_READER_KEYSTORE_CHANGED");
  assert(expectedDer.length>0 && expectedDer.length<=16384,"ANDROID_HINT_READER_CERTIFICATE_EXPECTED_DER_REFUSED");
  try {assert(new X509Certificate(expectedDer).raw.equals(expectedDer));}catch {throw Error("ANDROID_HINT_READER_CERTIFICATE_EXPECTED_DER_REFUSED");}
  const admissionInputs=helperInputBinding({apk:{file:apk},expectedDer:{file:expectedCert,max:16384,expectedSha256:digest(expectedDer)},keystore:{file:key,expectedSha256:keySha256}});
  const unchanged=()=>{toolInputs.assertUnchanged();assertSource();classInputs.assertUnchanged();admissionInputs.assertUnchanged();};
  // CLI crypto verification remains mandatory; human text grants no identity.
  await verifyOwnedHelperApk(()=>run("android-helper-verify",tools.apksigner,["verify",apk]),observer=>producerProcess({stage:"android-helper-api-verify",tool:tools.java,args:["-classpath",hostClasses+path.delimiter+apksignerJar,"com.nalandaps.qa.host.OwnedHelperApkVerifier",apk,expectedCert],timeoutMs:30000},build,undefined,observer),unchanged,observe);
  validateHelperManifest(await run("android-helper-metadata",tools.aapt,["dump","xmltree",apk,"AndroidManifest.xml"]));
  unchanged();ownFile(apk);const sha256=admissionInputs.hashes.apk;
  const sdkJars={"d8.jar":toolInputs.hashes.d8Jar,"apksigner.jar":toolInputs.hashes.apksignerJar};
  const receipt={classification:"TEST_ONLY_HELPER_NOT_PRODUCT_OR_PRODUCTION_TRUST",source,tree,run:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,sources,tools:Object.fromEntries(Object.entries(tools).map(([name,file])=>[name,digest(readFileSync(file))])),sdkJars,platformJarSha256:digest(readFileSync(androidJar)),compileSdk:Number(compile[0][1]),javac:version,apkSha256:sha256,certificateSha256:digest(expectedDer),certificateOwnership:"FRESH_ONE_ALIAS_NONROTATION_HELPER",certificateVerification:"PUBLIC_APKVERIFIER_ALL_EXPOSED_SCHEMES_AND_LINEAGES",hostClassHashes:hostCompiled.map(file=>digest(readFileSync(file)))};
  unchanged();writeFileSync(path.join(output,"hint-reader-build-private.json"),JSON.stringify(receipt),{flag:"wx",mode:0o600});
  return {apk,sha256};
}

export class AndroidHintReader {
  readonly state=helperState();
  private installationClaimed=false;
  private cleanupClaimed=false;
  private captureInFlight=false;
  private imeAttempts=0;
  private lastImeTree=0;
  private readonly artifact:Readonly<{apk:string;sha256:string}>;
  constructor(private readonly run:HelperRun,private readonly hostSettled:()=>boolean,artifact:{apk:string;sha256:string}) {this.artifact=Object.freeze({...artifact});}
  async install() {
    assert(!this.installationClaimed && this.state.installAttempts===0 && !this.state.installed,"ANDROID_HINT_READER_INSTALL_ONCE_REFUSED");this.installationClaimed=true;
    assert((await this.run(["shell","pm","list","packages",hintReaderPackage])).trim()==="","ANDROID_HINT_READER_PREEXISTING_PACKAGE_REFUSED");this.state.absent=true;
    assert(digest(readFileSync(ownFile(this.artifact.apk)))===this.artifact.sha256,"ANDROID_HINT_READER_ARTIFACT_CHANGED");
    this.state.installAttempts=1;
    assert((await this.run(["install","-t",this.artifact.apk],"android-helper-install")).split(/\r?\n/).includes("Success"),"ANDROID_HINT_READER_INSTALL_FAILED");this.state.installed=true;
    await this.verifyInstalled();this.state.hashVerified=true;
  }
  private async verifyInstalled() {
    const paths=(await this.run(["shell","pm","path",hintReaderPackage])).trim().split(/\r?\n/);
    assert(paths.length===1 && /^package:\/data\/app\/[A-Za-z0-9_./~+=-]+\/base\.apk$/.test(paths[0]),"ANDROID_HINT_READER_INSTALLED_PATH_REFUSED");
    const file=paths[0].slice(8),sum=(await this.run(["shell","sha256sum",file])).trim();
    assert(sum===`${this.artifact.sha256}  ${file}`,"ANDROID_HINT_READER_INSTALLED_HASH_REFUSED");
  }
  async capture() {
    const trace:HintCaptureFailure={stage:"ADMISSION",guard:"ADMISSION"};
    try {
      assert(this.state.hashVerified && this.state.cleanup==="NOT_EXECUTED" && this.state.remote!=="UNKNOWN" && this.state.captures+this.imeAttempts<1000,refusal);
    } catch(error) {this.state.captureFailure=Object.freeze({...trace});throw error;}
    const nonce=randomBytes(16).toString("hex");this.state.remote="UNKNOWN";this.captureInFlight=true;
    let output="";
    try {
      noteHintGuard(trace,"INSTRUMENTATION","INSTRUMENTATION_OPERATION");
      output=await this.run(["shell","am","instrument","-w","-r","-e","nonce",nonce,hintReaderComponent]);
      const xml=parseHintBundle(output,nonce,trace);
      await this.reconcile(trace);this.state.captures++;return xml;
    } catch(error) {
      const nativeGuard=trace.stage==="BUNDLE"?projectNativeHintRefusal(output,nonce):null;
      const failure:HintCaptureFailure=nativeGuard?{stage:"INSTRUMENTATION",guard:"NATIVE_REFUSAL",nativeGuard}:{...trace};
      this.state.captureFailure=Object.freeze(failure);
      if(error instanceof Error && /^QA_PROCESS_[A-Z_]+$/.test(error.message))throw error;
      throw Error(refusal);
    } finally {this.captureInFlight=false;}
  }
  // One decision per ordered text command. Metadata consumes shared capacity, never a tree.
  async imeAfterText(slot:TextImeSlot):Promise<TextImeDecision> {
    const trace:HintCaptureFailure={stage:"ADMISSION",guard:"ADMISSION"};
    try {
      assert(this.state.absent && this.state.installed && this.state.installAttempts===1 && this.state.hashVerified,refusal);
      assert(!this.captureInFlight && !this.cleanupClaimed && this.state.cleanup==="NOT_EXECUTED" && this.state.remote==="SETTLED" && !this.state.captureFailure,refusal);
      assert(this.imeAttempts<textImeOrder.length && slot===textImeOrder[this.imeAttempts],refusal);
      assert(this.state.captures>this.lastImeTree && this.state.captures+this.imeAttempts<1000 && this.hostSettled(),refusal);
    } catch(error) {this.state.captureFailure??=Object.freeze({...trace});throw error;}
    const nonce=randomBytes(16).toString("hex");
    this.lastImeTree=this.state.captures;this.imeAttempts++;
    this.state.remote="UNKNOWN";this.captureInFlight=true;
    let output="";
    try {
      noteHintGuard(trace,"INSTRUMENTATION","INSTRUMENTATION_OPERATION");
      output=await this.run(["shell","am","instrument","-w","-r","-e","nonce",nonce,"-e","nps_request",imeProtocol,hintReaderComponent],undefined,true);
      const decision=parseDraftIme(output,nonce,trace);
      await this.reconcile(trace);
      noteHintGuard(trace,"RECONCILIATION","HOST_SETTLEMENT");
      assert(this.hostSettled() && !this.state.captureFailure && !this.cleanupClaimed,refusal);
      return decision;
    } catch(error) {
      const nativeGuard=trace.stage==="BUNDLE"?projectRefusalFor(output,nonce,imeProtocol):null;
      const failure:HintCaptureFailure=nativeGuard?{stage:"INSTRUMENTATION",guard:"NATIVE_REFUSAL",nativeGuard}:{...trace};
      this.state.captureFailure=Object.freeze(failure);
      if(error instanceof Error && /^QA_PROCESS_[A-Z_]+$/.test(error.message))throw error;
      throw Error(refusal);
    } finally {this.captureInFlight=false;}
  }
  private async reconcile(trace?:HintCaptureFailure) {
    noteHintGuard(trace,"RECONCILIATION","HOST_SETTLEMENT");
    assert(this.hostSettled(),"ANDROID_HINT_READER_REMOTE_UNRECONCILED");
    noteHintGuard(trace,"RECONCILIATION","INSTALLED_IDENTITY");
    await this.verifyInstalled();
    noteHintGuard(trace,"RECONCILIATION","OWNED_STOP");
    await this.run(["shell","am","force-stop",hintReaderPackage]);
    noteHintGuard(trace,"RECONCILIATION","PROCESS_QUERY");
    const names=(await this.run(["shell","ps","-A","-o","NAME"],undefined,true)).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    noteHintGuard(trace,"RECONCILIATION","PROCESS_ABSENCE");
    assert(names.length>1 && names[0]==="NAME" && names.length<=1000 && names.slice(1).every(s=>s.length<=256 && !/\s/.test(s) && !s.endsWith("+")) && !names.slice(1).some(s=>s===hintReaderPackage || s.startsWith(hintReaderPackage+":")),"ANDROID_HINT_READER_REMOTE_UNRECONCILED");
    // API35 binder-death/AMS cleanup tears down this helper's automation when its
    // verified-owned process dies. This proves helper settlement, not global OS idleness.
    this.state.remote="SETTLED";
  }
  async cleanup() {
    if(this.state.installAttempts===0)return;
    assert(!this.captureInFlight && !this.cleanupClaimed,"ANDROID_HINT_READER_CLEANUP_CONCURRENCY_REFUSED");this.cleanupClaimed=true;
    try {
      assert(this.hostSettled() && this.state.absent,"ANDROID_HINT_READER_CLEANUP_OWNERSHIP_REFUSED");
      if(this.state.remote==="UNKNOWN")await this.reconcile();
      const installed=(await this.run(["shell","pm","list","packages",hintReaderPackage])).trim();
      if(installed!=="") {
        assert(installed===`package:${hintReaderPackage}`,"ANDROID_HINT_READER_CLEANUP_OWNERSHIP_REFUSED");
        // Reverify before every destructive boundary, even after a failed/uncertain install.
        await this.verifyInstalled();
        await this.run(["shell","am","force-stop",hintReaderPackage]);
        await this.verifyInstalled();
        assert((await this.run(["uninstall",hintReaderPackage],"android-helper-uninstall")).trim()==="Success","ANDROID_HINT_READER_UNINSTALL_FAILED");
      }
      assert((await this.run(["shell","pm","list","packages",hintReaderPackage])).trim()==="","ANDROID_HINT_READER_CLEANUP_ABSENCE_FAILED");
      this.state.cleanup="VERIFIED";
    } catch {this.state.cleanup="UNRECONCILED";throw Error("ANDROID_HINT_READER_CLEANUP_UNRECONCILED");}
  }
}
