import assert from "node:assert/strict";
import type { DraftField, PinImeSlot, TextImeDecision, TextImeSlot, HelperStage } from "./android-hint-reader";
import { producerProcess, type ProducerProcessObserver } from "../../../../scripts/portable/producer-process";
import { androidDraftSaveReport, androidState, androidQueueCount, androidInputKey, androidInputFields, type AndroidInputLabel, androidCause, childCause, controlKey, stateKey, processMetadata } from "./diagnostics";

type AcquisitionFailure = {predicate:string;cause:string;kind:string;child:ReturnType<typeof processMetadata>|null};
// F only. These are exact display categories from the existing state projection.
// They cannot establish Save delivery, viewport movement or a successful assertion.
const refusalNoticeKeys = ["VALIDATION_TYPE","VALIDATION_SUMMARY","VALIDATION_AMOUNT","REFERENCE_REQUIRED","VAULT_UNAVAILABLE","LOCAL_SAVED"] as const;
function refusalFrame(state:ReturnType<typeof androidState>,afterReveals:number) {
  const save=state.controls.SAVE, notice=state.draftSaveNotice;
  const field=(value?:string)=>value==="NONE"||value==="ONE"||value==="MULTIPLE"||value==="CONFLICT"?value:"UNKNOWN";
  return {
    afterReveals,
    noticeElementObserved:notice.noticeElementObserved,
    exactKnownNotices:refusalNoticeKeys.filter(key=>notice.exactKnownNotices.includes(key)),
    purpose:field(state.inputMatches.DRAFT_PURPOSE?.category),
    amount:field(state.inputMatches.DRAFT_AMOUNT?.category),
    save:!save?"UNKNOWN":save.count===0?"NONE":save.count>1?"MULTIPLE":
      save.actionable===1&&save.enabled===1?"ONE_ENABLED_ACTIONABLE":"ONE_OTHER",
    noRemoteBanner:state.states.NO_REMOTE_BANNER,
    queueCount:state.queueCount,
  } as const;
}
type RefusalFrame=ReturnType<typeof refusalFrame>;
type RefusalWindow={
  firstEvaluated:RefusalFrame|null;lastEvaluated:RefusalFrame|null;completedReveals:number;
  everKnownNotices:RefusalFrame["exactKnownNotices"];everNoticeElementObserved:boolean;
};
type WaitObservation = {predicate:string;completed:boolean;successfulTrees:number;negativeObservations:number;acquisitionFailures:number;lastAcquisition:AcquisitionFailure|null;refusalWindow?:RefusalWindow};
type DraftObservationPhase="PRECHECK"|"WORKSPACE_CAPTURE"|"SECURITY_TAP"|"SECURITY_CAPTURE"|"DIAGNOSTIC_TAP"|"REPORT_CAPTURE"|"REPORT_PROJECTION";
type DraftObservationHit="NOT_EVALUATED"|"CLEAR"|"COVERED"|"UNKNOWN";
type Failure = {predicate:string; context:string[]; cause:string; kind:"ASSERTION"|"UI_ACQUISITION"|"CHILD_PROCESS"|"RETENTION"; elapsedMs:number; lastMilestone:string|null; child:ReturnType<typeof processMetadata>|null; state:ReturnType<typeof androidState>|null; stateAgeMs:number|null; acquisitionFailures:number; lastAcquisitionCause:string|null;lastAcquisition:AcquisitionFailure|null;successfulTrees:number;negativePredicateObservations:number;waitObservation:WaitObservation|null;draftSaveObservation?:(ReturnType<typeof androidDraftSaveReport>&{collection:string;cause?:string;phase:DraftObservationPhase;lastTapHit:DraftObservationHit})};
class AndroidFailure extends Error {
  constructor(readonly diagnostic:Failure) {super("ANDROID_FINITE_PREDICATE_FAILED");}
}
type NamedPredicate="SETUP_ADB_TARGET"|"SETUP_EMULATOR_RUNTIME"|"SETUP_OWNED_AVD"|"SETUP_BOOT_COMPLETED"|"SETUP_API_ABI"|"SETUP_PACKAGE_COMPATIBILITY"|"SETUP_PACKAGE_MANAGER"|"SETUP_EMPTY_SANDBOX"|"SETUP_EXACT_PACKAGE_INSTALL"|"B_EMPTY_UNLOCK_DISABLED"|"B_SHORT_STATE_ACQUIRE"|"B_SHORT_UNLOCK_DISABLED"|"C_LOCKED_FORM_READY"|"F_REMOTE_DISABLED"|"F_REFERENCE_DISABLED"|"H_FONT_SCALE_APPLIED"|"H_PIN_FIELD_READY"|"H_IME_VISIBLE"|"H_ORIGINAL_SETTING_VALID"|"H_SETTING_RESTORED";

export const appId = "com.nalandaps.erp";
export type UiNode = Record<string, string>;
export function nodes(xml: string): UiNode[] {
  assert(xml.length < 2_000_000 && xml.includes("<hierarchy"), "ANDROID_ACCESSIBILITY_TREE_INVALID");
  const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const result=[...xml.matchAll(/<node\s+([^>]+)>/g)].map(m => Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], decode(a[2])])));
  rememberCapture(xml,result,decode);return result;
}
type Direction="forward"|"reverse";
type TextBudget={deadline:number;swipes:number;movement:boolean};
type QueueDiscovery={budget:TextBudget;phase:"heading-pending"|"heading-ready"|"counter-pending"|"complete"|"failed"};
const textBudget=():TextBudget=>({deadline:Date.now()+60_000,swipes:0,movement:true});
type Rect=Readonly<{left:number;top:number;right:number;bottom:number}>;
type NodeProvenance=Readonly<{parent:UiNode|null;package:string;class:string;password:string;enabled:string;clickable:string;bounds:string}>;
type Capture=Readonly<{members:readonly UiNode[];root:UiNode;metadata:ReadonlyMap<UiNode,NodeProvenance>}>;
const captures=new WeakMap<UiNode[],Capture>();
// Sidecar authority is published only after a whole balanced, single-own-root parse.
// Legacy flat attrs remain unchanged even when structure cannot grant navigation.
function rememberCapture(xml:string,rows:UiNode[],decode:(value:string)=>string) {
  try {
    if(!xml.startsWith("<hierarchy>")||!xml.endsWith("</hierarchy>")||rows.length===0||rows.length>1000)return;
    const tags:string[]=[];let start=0,quote="";
    for(let i=0;i<xml.length;i++) {
      if(i===start&&xml[i]!=="<")return;
      if(quote){if(xml[i]===quote)quote="";}
      else if(xml[i]==='"'||xml[i]==="'")quote=xml[i];
      else if(xml[i]===">"){tags.push(xml.slice(start,i+1));start=i+1;}
    }
    if(start!==xml.length||quote)return;
    const metadata=new Map<UiNode,NodeProvenance>(),stack:UiNode[]=[];let at=0,opened=false,closed=false,root:UiNode|undefined;
    const keys=["package","class","password","focused","clickable","enabled","bounds","text","content-desc","resource-id","hint"];
    for(const tag of tags) {
      if(tag==="<hierarchy>"){if(opened||closed)return;opened=true;continue;}
      if(tag==="</hierarchy>"){if(!opened||closed||stack.length!==0)return;closed=true;continue;}
      if(!opened||closed)return;
      if(tag==="</node>"){if(!stack.length)return;stack.pop();continue;}
      if(!/^<node\s/.test(tag)||stack.length>128||at>=rows.length)return;
      const values=new Map<string,string>();let offset=5;const attr=/\s+([\w-]+)="([^"<]*)"/y;
      while(offset<tag.length) {
        attr.lastIndex=offset;const match=attr.exec(tag);if(!match)break;
        if(values.has(match[1])||!keys.includes(match[1]))return;values.set(match[1],decode(match[2]));offset=attr.lastIndex;
      }
      if(!/^\s*\/?>$/.test(tag.slice(offset)))return;
      const row=rows[at++];
      if(Object.keys(row).length!==values.size||[...values].some(([key,value])=>row[key]!==value))return;
      if(row.package!==appId||!["password","focused","clickable","enabled"].every(key=>/^(?:true|false)$/.test(row[key]))||typeof row.class!=="string"||typeof row.bounds!=="string")return;
      const parent=stack.length?stack[stack.length-1]:null;
      if(parent===null){if(root)return;root=row;}
      const parentMeta=parent===null?undefined:metadata.get(parent);if(parent!==null&&!parentMeta)return;
      if(parentMeta?.password==="true"&&row.password!=="true")return;
      const names=["text","content-desc","resource-id","hint"];
      if(row.password==="true"?!names.every(key=>!values.has(key)):!names.every(key=>values.has(key)))return;
      metadata.set(row,Object.freeze({parent,package:row.package,class:row.class,password:row.password,enabled:row.enabled,clickable:row.clickable,bounds:row.bounds}));
      if(!tag.endsWith("/>"))stack.push(row);
    }
    if(opened&&closed&&root&&stack.length===0&&at===rows.length)captures.set(rows,Object.freeze({members:Object.freeze([...rows]),root,metadata}));
  } catch { /* Unknown structure grants no gesture authority; keep legacy attrs. */ }
}
function capture(tree:UiNode[]):Capture|null {
  const value=captures.get(tree);if(!value||tree.length!==value.members.length)return null;
  for(let i=0;i<tree.length;i++) {
    const row=tree[i],meta=value.metadata.get(row);
    if(row!==value.members[i]||!meta||row.package!==meta.package||row.class!==meta.class||row.password!==meta.password||row.enabled!==meta.enabled||row.bounds!==meta.bounds)return null;
  }
  return value;
}
function rectangle(value:string):Rect|null {
  const match=/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(value);if(!match)return null;
  const [left,top,right,bottom]=match.slice(1).map(Number);
  return [left,top,right,bottom].every(n=>Number.isSafeInteger(n)&&n>=0)&&right>left&&bottom>top?Object.freeze({left,top,right,bottom}):null;
}
const contains=(outer:Rect,inner:Rect)=>outer.left<=inner.left&&outer.top<=inner.top&&outer.right>=inner.right&&outer.bottom>=inner.bottom;
/** Geometry only. Full immutable membership prevents omission of a sibling WebView. */
export function navigationSwipe(tree:UiNode[],direction:Direction):string[]|null {
  const value=capture(tree);if(!value||value.members.some(row=>value.metadata.get(row)!.password==="true"))return null;
  const root=value.metadata.get(value.root)!;if(root.parent!==null||root.package!==appId)return null;
  const bounds=rectangle(root.bounds);if(!bounds)return null;
  const views=value.members.filter(row=>value.metadata.get(row)!.class==="android.webkit.WebView");if(!views.length)return null;
  const ancestor=(outer:UiNode,inner:UiNode)=>{
    let current:UiNode|null=inner;
    for(let depth=0;current!==null&&depth<=129;depth++) {
      if(current===outer)return true;
      const meta=value.metadata.get(current);if(!meta)return false;current=meta.parent;
    }
    return false;
  };
  let region=bounds;
  for(let i=0;i<views.length;i++) {
    const meta=value.metadata.get(views[i])!,rect=rectangle(meta.bounds);
    if(meta.package!==appId||meta.password==="true"||meta.enabled!=="true"||!rect||!contains(bounds,rect))return null;
    for(let j=0;j<i;j++) {
      const other=value.metadata.get(views[j])!,otherRect=rectangle(other.bounds);if(!otherRect)return null;
      if(ancestor(views[j],views[i])){if(!contains(otherRect,rect))return null;}
      else if(ancestor(views[i],views[j])){if(!contains(rect,otherRect))return null;}
      else return null;
    }
    region={left:Math.max(region.left,rect.left),top:Math.max(region.top,rect.top),right:Math.min(region.right,rect.right),bottom:Math.min(region.bottom,rect.bottom)};
  }
  const x=region.left+Math.floor((region.right-region.left)/2),low=region.top+Math.floor((region.bottom-region.top)/4),high=region.bottom-Math.floor((region.bottom-region.top)/4);
  if(!(region.left<x&&x<region.right&&region.top<low&&low<high&&high<region.bottom))return null;
  return ["shell","input","swipe",String(x),String(direction==="forward"?high:low),String(x),String(direction==="forward"?low:high),"300"];
}
type TapHit={state:"CLEAR"}|{state:"UNKNOWN"}|{state:"COVERED";args:string[]};
/** Conservative competing-action geometry, not a complete native z-order hit test.
 * Never changes the tap point: an observed obstruction requires a fresh reveal.
 */
function tapHit(tree:UiNode[],target:UiNode):TapHit {
  const unknown:TapHit={state:"UNKNOWN"},value=capture(tree);
  if(!value||!value.metadata.has(target)||!navigationSwipe(tree,"forward"))return unknown;
  // Clickability is additional TAP authority only; text/navigation keep their
  // original sidecar semantics and cannot gain authority from this snapshot.
  if(value.members.some(row=>row.clickable!==value.metadata.get(row)!.clickable))return unknown;
  const ancestor=(outer:UiNode,inner:UiNode)=>{
    let current:UiNode|null=inner;
    for(let depth=0;current!==null&&depth<=129;depth++) {
      if(current===outer)return true;const meta=value.metadata.get(current);if(!meta)return false;current=meta.parent;
    }
    return false;
  };
  let region=rectangle(value.metadata.get(value.root)!.bounds)!;
  for(const row of value.members)if(value.metadata.get(row)!.class==="android.webkit.WebView") {
    const rect=rectangle(value.metadata.get(row)!.bounds)!;
    region={left:Math.max(region.left,rect.left),top:Math.max(region.top,rect.top),right:Math.min(region.right,rect.right),bottom:Math.min(region.bottom,rect.bottom)};
  }
  const targetRect=rectangle(value.metadata.get(target)!.bounds);if(!targetRect)return unknown;
  const [x,y]=center(target).map(Number); // The exact original activation point.
  if(!(region.left<x&&x<region.right&&region.top<y&&y<region.bottom))return unknown;
  const blockers:Rect[]=[];
  for(const row of value.members) {
    const meta=value.metadata.get(row)!;
    // Structural wrappers are not competing actions. An actionable descendant
    // cannot establish which action owns the centre, so it grants no tap.
    if(row===target||meta.clickable!=="true"||ancestor(row,target))continue;
    if(ancestor(target,row))return unknown;
    const rect=rectangle(meta.bounds);if(!rect)return unknown;
    blockers.push(rect);
  }
  // Inclusive edges deliberately refuse uncertain boundary hit targets.
  const covers=(rect:Rect,px:number,py:number)=>rect.left<=px&&px<=rect.right&&rect.top<=py&&py<=rect.bottom;
  if(!blockers.some(rect=>covers(rect,x,y)))return {state:"CLEAR"};
  const low=region.top+1,high=region.bottom-1;
  const blocked=blockers.filter(rect=>rect.left<=x&&x<=rect.right&&rect.bottom>=low&&rect.top<=high)
    .map(rect=>({low:Math.max(low,rect.top),high:Math.min(high,rect.bottom)})).sort((a,b)=>a.low-b.low);
  const merged:{low:number;high:number}[]=[];
  for(const interval of blocked) {
    const last=merged.at(-1);if(last&&interval.low<=last.high+1)last.high=Math.max(last.high,interval.high);else merged.push({...interval});
  }
  // A thin gap beyond an obstruction is not a target-sized reveal corridor.
  // Use this capture's clipped target extent, never a footer/device threshold.
  const above=y-targetRect.top,below=targetRect.bottom-y,candidates:number[]=[];
  const corridor=(start:number,end:number)=>{const first=start+above,last=end-below;if(first<=last)candidates.push(Math.max(first,Math.min(y,last)));};
  let next=low;
  for(const interval of merged){if(next<interval.low)corridor(next,interval.low-1);next=interval.high+1;}
  if(next<=high)corridor(next,high);
  const ordered=candidates.sort((a,b)=>Math.abs(a-y)-Math.abs(b-y));
  if(!ordered.length||(ordered.length>1&&Math.abs(ordered[0]-y)===Math.abs(ordered[1]-y)))return unknown;
  const args=navigationSwipe(tree,ordered[0]<y?"forward":"reverse");if(!args)return unknown;
  // Do not start or end the unchanged swipe on another disjoint action.
  if(blockers.some(rect=>covers(rect,Number(args[3]),Number(args[4]))||covers(rect,Number(args[5]),Number(args[6]))))return unknown;
  return {state:"COVERED",args};
}
const revealText=new Map<string,Direction>([
  ["Recent drafts","forward"],["0 items","forward"],["No remote server is configured.","reverse"],
  ["No remote server configured","forward"],["Reset app data","forward"],
  ["Connect once and download current reference data before creating an offline draft.","reverse"],
]);
function exactDisplay(tree:UiNode[],label:string) {
  return tree.filter(row=>row.package===appId&&row.password!=="true"&&["android.widget.TextView","android.widget.Button","android.view.View"].includes(row.class)&&(row.text===label||row["content-desc"]===label));
}
function knownLocked(tree:UiNode[]) {
  return tree.some(row=>row.package===appId&&row.password!=="true"&&row.class!=="android.widget.EditText"&&(row.text==="Welcome back"||row["content-desc"]==="Welcome back"));
}
function visibleText(tree:UiNode[],label:string,original:()=>boolean) {
  // Unknown legacy provenance can observe, but cannot supply a gesture viewport.
  if(!capture(tree))return {ready:original(),absent:false};
  assert(!knownLocked(tree),"ANDROID_TEXT_TARGET_INELIGIBLE");
  if(label==="0 items") {
    const count=androidQueueCount(tree);assert(count!=="NONZERO"&&count!=="AMBIGUOUS","ANDROID_EMPTY_QUEUE_NOT_ZERO");
    const headings=exactDisplay(tree,"Recent drafts");assert(headings.length<=1,"ANDROID_TEXT_NOT_UNIQUE");
    if(headings.length===1)assert(rectangle(headings[0].bounds),"ANDROID_CONTROL_BOUNDS_INVALID");
  }
  const rows=exactDisplay(tree,label);assert(rows.length<=1,"ANDROID_TEXT_NOT_UNIQUE");
  if(rows.length===1){assert(rectangle(rows[0].bounds),"ANDROID_CONTROL_BOUNDS_INVALID");return {ready:original(),absent:false};}
  assert(!tree.some(row=>row.package===appId&&(row.text===label||row["content-desc"]===label))&&!original(),"ANDROID_TEXT_TARGET_INELIGIBLE");return {ready:false,absent:true};
}
function absentNamedFieldCanMove(tree:UiNode[]) {
  const groups=(["DRAFT_PURPOSE","DRAFT_AMOUNT","RESET_CONFIRMATION"] as const).map(kind=>androidInputFields(tree,kind));
  if(groups.some(rows=>rows.length>1))return false;
  const rows=tree.filter(row=>row.package===appId&&row.class==="android.widget.EditText"&&row.password!=="true");
  return rows.every(row=>groups.filter(group=>group.includes(row)).length===1);
}
export function center(node: UiNode) {
  const b = node.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  assert(b, "ANDROID_CONTROL_BOUNDS_INVALID");
  const [x, y, right, bottom] = b.slice(1).map(Number);
  assert(right > x && bottom > y, "ANDROID_CONTROL_NOT_VISIBLE");
  return [Math.floor((x + right) / 2), Math.floor((y + bottom) / 2)].map(String);
}
export function control(tree: UiNode[], label: string) {
  const matches = tree.filter(n => n.package === appId && n.class!=="android.widget.EditText" && n.password!=="true" && (n.text === label || n["content-desc"] === label));
  const actionable = matches.filter(n => n.clickable === "true");
  assert.equal(actionable.length, 1, "ANDROID_CONTROL_NOT_UNIQUE");
  assert.equal(actionable[0].enabled, "true", "ANDROID_CONTROL_DISABLED");
  return actionable[0];
}
/** Actual ADB accessibility/input adapter. No WebView injection or invoke mock. */
const uiCommandTimeoutMs=30_000;
type TextImeProbe=(slot:TextImeSlot)=>Promise<TextImeDecision>;
const pinImeSlots:readonly PinImeSlot[]=["B_SHORT","C_UNLOCK","D_LOCK","D_RESUME","E_WRONG","E_COLD","G_CANCEL","G_NEW","G_COLD"];
export class Android {
  private milestone:string|null=null;
  private queueDiscovery:QueueDiscovery|null=null;
  private cached: {value:ReturnType<typeof androidState>; at:number}|null=null;
  private acquisitionFailures=0;
  private acquisitionCause:string|null=null;
  private lastAcquisition:AcquisitionFailure|null=null;
  private successfulTrees=0;
  private negativePredicateObservations=0;
  private waitObservation:WaitObservation|null=null;
  // Weak keys bind a comparison to the actual parsed tree without retaining it.
  private readonly refusalStates=new WeakMap<UiNode[],ReturnType<typeof androidState>>();
  private lastChild:ReturnType<typeof processMetadata>|null=null;
  private lastChildCause:string|null=null;
  private treeCapture:(()=>Promise<string>)|null=null;
  private textImeProbe:TextImeProbe|null=null;
  private hintCaptureFailed=false;
  private scenarioStarted=Date.now();
  private context:string[]=[];
  private unsettled=false;
  private preservedScenarioFailure:Failure|null=null;
  private draftSaveObservation:Failure["draftSaveObservation"]=undefined;
  private settingsRestore:{status:"NOT_EXECUTED"|"VERIFIED"|"UNRECONCILED";failure:Failure|null}={status:"NOT_EXECUTED",failure:null};
  beginScenario() {this.queueDiscovery=null;this.scenarioStarted=Date.now();this.milestone=null;this.acquisitionFailures=0;this.acquisitionCause=null;this.lastAcquisition=null;this.successfulTrees=0;this.negativePredicateObservations=0;this.waitObservation=null;this.preservedScenarioFailure=null;this.draftSaveObservation=undefined;}
  failure(error:unknown):Failure {
    if(this.preservedScenarioFailure)return this.draftSaveObservation ? {...this.preservedScenarioFailure,draftSaveObservation:this.draftSaveObservation} : this.preservedScenarioFailure;
    if(error instanceof AndroidFailure)return error.diagnostic;
    return this.diagnostic("SCENARIO_ASSERTION",error);
  }
  preserveScenarioFailure(error:unknown) {this.preservedScenarioFailure=this.failure(error);}
  settingsRestoration() {return this.settingsRestore;}
  // Failure-only observation through existing opt-in diagnostics. No wait loop,
  // scrolling, input/retry, JS injection, new IPC or private DB/log extraction.
  async observeDraftSaveFailure(error: unknown) {
    this.preserveScenarioFailure(error);
    let phase:DraftObservationPhase="PRECHECK",lastTapHit:DraftObservationHit="NOT_EVALUATED";
    this.draftSaveObservation={...androidDraftSaveReport([]),collection:"NOT_STARTED",phase,lastTapHit};
    if(this.unsettled || this.hintCaptureFailed || this.fatal(error)) return;
    const tapOnce=async(tree:UiNode[],label:string)=>{
      lastTapHit="NOT_EVALUATED";
      assert(capture(tree) && !knownLocked(tree) && !this.unsettled && !this.hintCaptureFailed,"ANDROID_CONTROL_HIT_UNKNOWN");
      const target=control(tree,label),hit=tapHit(tree,target);
      lastTapHit=hit.state;
      assert.equal(hit.state,"CLEAR","ANDROID_CONTROL_HIT_UNKNOWN");
      await this.run(["shell","input","tap",...center(target)]);
    };
    try {
      phase="WORKSPACE_CAPTURE";const workspace=await this.tree();
      phase="SECURITY_TAP";await tapOnce(workspace,"Security");
      phase="SECURITY_CAPTURE";const security=await this.tree();
      phase="DIAGNOSTIC_TAP";await tapOnce(security,"Prepare redacted diagnostics");
      phase="REPORT_CAPTURE";const report=await this.tree();
      phase="REPORT_PROJECTION";
      this.draftSaveObservation={...androidDraftSaveReport(report),collection:"ONE_SHOT_COMPLETED",phase,lastTapHit};
    } catch (observationError) {
      this.draftSaveObservation={...androidDraftSaveReport([]),collection:"ONE_SHOT_UNAVAILABLE",cause:androidCause(observationError),phase,lastTapHit};
    }
  }
  async restoreSettings(action:()=>Promise<void>) {
    if(this.unsettled){const failure=this.diagnostic("H_SETTINGS_RESTORE",Error("QA_PROCESS_GROUP_UNRECONCILED"));this.settingsRestore={status:"UNRECONCILED",failure};if(!this.preservedScenarioFailure)throw new AndroidFailure(failure);return;}
    try{await action();this.settingsRestore={status:"VERIFIED",failure:null};}
    catch(error){const failure=error instanceof AndroidFailure?error.diagnostic:this.diagnostic("H_SETTINGS_RESTORE",error);this.settingsRestore={status:"UNRECONCILED",failure};if(!this.preservedScenarioFailure)throw new AndroidFailure(failure);}
  }
  private diagnostic(predicate:string,error:unknown):Failure {
    const cause=androidCause(error), process=cause.startsWith("CHILD_")||cause==="PRIVATE_RETENTION_FAILED"?this.lastChild:null;
    return {predicate,context:[...this.context],cause:cause==="PRIVATE_RETENTION_FAILED"?cause:process?this.lastChildCause??cause:cause,kind:cause==="PRIVATE_RETENTION_FAILED"?"RETENTION":cause.startsWith("CHILD_")?"CHILD_PROCESS":cause==="ANDROID_UI_ACQUISITION_EXHAUSTED"||predicate.includes("ACQUIRE")||predicate.startsWith("UI_TREE")?"UI_ACQUISITION":"ASSERTION",elapsedMs:Date.now()-this.scenarioStarted,lastMilestone:this.milestone,child:process,state:this.cached?.value??null,stateAgeMs:this.cached?Date.now()-this.cached.at:null,acquisitionFailures:this.acquisitionFailures,lastAcquisitionCause:this.acquisitionCause,lastAcquisition:this.lastAcquisition,successfulTrees:this.successfulTrees,negativePredicateObservations:this.negativePredicateObservations,waitObservation:this.waitObservation?{...this.waitObservation}:null};
  }
  private async step<T>(predicate:string, action:()=>T|Promise<T>):Promise<T> {
    this.context.push(predicate);
    try {const result=await action();if(!predicate.startsWith("UI_TREE"))this.milestone=predicate;return result;}
    catch(error){throw error instanceof AndroidFailure?error:new AndroidFailure(this.diagnostic(predicate,error));}
    finally {this.context.pop();}
  }
  check<T>(predicate:NamedPredicate,action:()=>T|Promise<T>){return this.step(predicate,action);}
  private fatal(error:unknown) {return this.hintCaptureFailed || ["PRIVATE_RETENTION_FAILED","CHILD_GROUP_UNRECONCILED"].includes(error instanceof AndroidFailure?error.diagnostic.cause:androidCause(error));}
  captureTreeUsing(capture:()=>Promise<string>,ime?:TextImeProbe) {
    assert(this.treeCapture===null && this.successfulTrees===0,"ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
    this.treeCapture=capture;this.textImeProbe=ime??null;
  }
  constructor(readonly adb: string, readonly serial: string, readonly workspace: string, readonly observer?: ProducerProcessObserver) {
    assert(/^emulator-\d{4,5}$/.test(serial), "ANDROID_DISPOSABLE_EMULATOR_REQUIRED");
  }
  run(args: string[], helperStage?:HelperStage, rejectStderr=false) {
    let stderrBytes=0;
    const stage = helperStage ?? (args[0] === "install" ? "android-install" : args[0] === "uninstall" ? "android-uninstall" : "android-ui-command");
    return producerProcess({ stage, tool: this.adb, args: ["-s", this.serial, ...args], timeoutMs: uiCommandTimeoutMs }, this.workspace, undefined, r=>{stderrBytes=r.stderr.length;this.lastChild=processMetadata(r);this.lastChildCause=childCause(r);this.unsettled ||=r.terminationFailed===true;return this.observer?.(r);}).then(stdout=>{assert(!rejectStderr || stderrBytes===0,"ANDROID_NATIVE_HINT_CAPTURE_REFUSED");if(args[0]==="shell"&&((args[1]==="input"&&["tap","text","keyevent"].includes(args[2]))||(args[1]==="am"&&["start","force-stop"].includes(args[2])&&args.some(value=>value===appId||value.startsWith(appId+"/")))))this.queueDiscovery=null;return stdout;}).catch(error=>{if(androidCause(error)==="CHILD_GROUP_UNRECONCILED")this.unsettled=true;throw error;});
  }
  async tree() {
    return this.step("UI_TREE",async()=>{
      let xml:string;
      if(this.treeCapture) {
        xml=await this.step("UI_TREE_NATIVE_HINT_CAPTURE",async()=>{try{return await this.treeCapture!();}catch(error){this.hintCaptureFailed=true;throw error;}});
      } else {
        // Legacy transport remains available to existing source-only fixtures;
        // execute.ts always binds the verified helper before any real journey.
        await this.step("UI_TREE_REMOVE",()=>this.run(["shell", "rm", "-f", "/sdcard/nalanda-native-1b.xml"]));
        await this.step("UI_TREE_DUMP",()=>this.run(["shell", "uiautomator", "dump", "/sdcard/nalanda-native-1b.xml"]));
        xml=await this.step("UI_TREE_READ",()=>this.run(["shell", "cat", "/sdcard/nalanda-native-1b.xml"]));
      }
      const tree=await this.step("UI_TREE_PARSE",()=>nodes(xml));
      this.cached={value:androidState(tree),at:Date.now()};
      if(this.waitObservation?.refusalWindow && !this.waitObservation.completed && !this.preservedScenarioFailure)
        this.refusalStates.set(tree,this.cached.value);
      this.successfulTrees=Math.min(1000,this.successfulTrees+1);return tree;
    });
  }
  async wait(check:(tree:UiNode[])=>boolean,predicate="GENERIC_WAIT") {return this.waitFor(check,predicate);}
  private async waitFor(check:(tree:UiNode[])=>boolean,predicate:string,reveal?:string,shared?:TextBudget) {
    const observed:WaitObservation={predicate,completed:false,successfulTrees:0,negativeObservations:0,acquisitionFailures:0,lastAcquisition:null};this.waitObservation=observed;
    const budget=shared??textBudget(),deadline=budget.deadline;
    if(reveal!==undefined && predicate==="STATE_REFERENCE_REFUSAL_WAIT")
      observed.refusalWindow={firstEvaluated:null,lastEvaluated:null,completedReveals:0,everKnownNotices:[],everNoticeElementObserved:false};
    while(Date.now()<deadline) {
      let tree:UiNode[];
      // Only acquisition belongs in this catch. A contradictory predicate or
      // failed gesture must never become a recoverable capture/absence result.
      try {tree=await this.tree();observed.successfulTrees=Math.min(1000,observed.successfulTrees+1);}
      catch(error) {
        if(this.fatal(error))throw error;budget.movement=false;
        this.acquisitionFailures=Math.min(1000,this.acquisitionFailures+1);const diagnostic=this.failure(error);this.acquisitionCause=diagnostic.cause;this.lastAcquisition={predicate:diagnostic.predicate,cause:diagnostic.cause,kind:diagnostic.kind,child:diagnostic.child};observed.acquisitionFailures=Math.min(1000,observed.acquisitionFailures+1);observed.lastAcquisition=this.lastAcquisition;
        if(reveal&&Date.now()>=deadline)break;await new Promise(r=>setTimeout(r,500));continue;
      }
      if(reveal&&Date.now()>=deadline)break;
      const decision=reveal?visibleText(tree,reveal,()=>check(tree)):{ready:check(tree),absent:false};
      // Skip late captures and rejected predicates. Never substitute the last cached tree.
      const prior:RefusalWindow|undefined=observed.refusalWindow;
      if(prior) {
        const state=this.refusalStates.get(tree);
        const frame=state?refusalFrame(state,prior.completedReveals):null;
        observed.refusalWindow={
          ...prior,
          firstEvaluated:observed.negativeObservations===0?frame:prior.firstEvaluated,
          lastEvaluated:frame,
          everKnownNotices:refusalNoticeKeys.filter(key=>prior.everKnownNotices.includes(key)||frame?.exactKnownNotices.includes(key)),
          everNoticeElementObserved:prior.everNoticeElementObserved||frame?.noticeElementObserved===true,
        };
      }
      if(decision.ready){if(reveal&&Date.now()>=deadline)break;observed.completed=true;return tree;}
      this.negativePredicateObservations=Math.min(1000,this.negativePredicateObservations+1);observed.negativeObservations=Math.min(1000,observed.negativeObservations+1);
      const direction=reveal===undefined?undefined:revealText.get(reveal);
      if(direction&&decision.absent&&budget.movement&&!this.unsettled&&!this.hintCaptureFailed&&budget.swipes<3&&Date.now()<deadline) {
        const args=navigationSwipe(tree,direction);
        if(args){
          if(Date.now()>=deadline)break;
          budget.swipes++;
          await this.step(`${predicate}_REVEAL`,()=>this.run(args));
          if(observed.refusalWindow && !this.unsettled)
            observed.refusalWindow={...observed.refusalWindow,completedReveals:Math.min(3,observed.refusalWindow.completedReveals+1)};
          continue;
        }
      }
      if(reveal&&Date.now()>=deadline)break;await new Promise(r=>setTimeout(r,500));
    }
    if(observed.successfulTrees===0&&observed.acquisitionFailures>0)throw Error("ANDROID_UI_ACQUISITION_EXHAUSTED");
    throw Error("ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");
  }
  has(tree: UiNode[], text: string) { return text === "0 items" ? androidQueueCount(tree) === "ZERO" : tree.some(n => n.package === appId && (n.text?.includes(text) || n["content-desc"]?.includes(text))); }
  async text(text:string) {
    const predicate=`STATE_${stateKey(text)}_WAIT`;
    return this.step(predicate,async()=>{
      let queue:QueueDiscovery|null=null;
      if(text==="Recent drafts"||text==="0 items") {
        queue=this.queueDiscovery;
        if(queue)assert(queue.phase==="heading-ready","ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");
        else {queue={budget:textBudget(),phase:text==="Recent drafts"?"heading-pending":"counter-pending"};this.queueDiscovery=queue;}
        queue.phase=text==="Recent drafts"?"heading-pending":"counter-pending";
      }
      try {
        // Adjacent heading/counter discoveries share this one-use budget, not a tree.
        const tree=await this.waitFor(t=>this.has(t,text),predicate,revealText.has(text)?text:undefined,queue?.budget);
        if(queue){assert(this.queueDiscovery===queue,"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");queue.phase=text==="Recent drafts"?"heading-ready":"complete";}
        return tree;
      }catch(error){if(queue&&this.queueDiscovery===queue)queue.phase="failed";throw error;}
    });
  }
  async tap(label:string) {
    const key=controlKey(label);let tree=await this.step(`CONTROL_${key}_ACQUIRE`,()=>this.tree());
    for(let i=0;i<4;i++) {
      const present=tree.some(n=>n.package===appId&&(n.text===label||n["content-desc"]===label));
      if(!present) {
        let absent:unknown=Error("ANDROID_CONTROL_NOT_UNIQUE");
        try {await this.step(`CONTROL_${key}_RESOLVE`,()=>control(tree,label));}catch(error){absent=error;}
        const args=key!=="UNKNOWN_CONTROL"&&key!=="UNLOCK"&&!knownLocked(tree)&&!this.unsettled&&!this.hintCaptureFailed&&i<3?navigationSwipe(tree,i===2?"reverse":"forward"):null;
        if(!args)throw absent;
        tree=await this.step(`CONTROL_${key}_SCROLL_RECOVERY`,async()=>{await this.run(args);return this.tree();});
        continue;
      }
      // Present-but-ambiguous/disabled/ineligible and activation failures are
      // strict errors, not permission to hide a target with another gesture.
      const n=await this.step(`CONTROL_${key}_RESOLVE`,()=>control(tree,label));
      const bounds=await this.step(`CONTROL_${key}_BOUNDS`,()=>center(n));
      // PIN/Unlock retain their original handling. Real helper captures must
      // prove TAP geometry; unbranded legacy unit fixtures gain no authority.
      if(key!=="UNLOCK"&&(this.treeCapture!==null||captures.has(tree))) {
        const hit=await this.step(`CONTROL_${key}_HIT_TARGET`,()=>{const result=tapHit(tree,n);assert(result.state!=="UNKNOWN","ANDROID_CONTROL_HIT_UNKNOWN");return result;});
        if(hit.state==="COVERED") {
          await this.step(`CONTROL_${key}_HIT_TARGET`,()=>assert(key!=="UNKNOWN_CONTROL"&&!knownLocked(tree)&&!this.unsettled&&!this.hintCaptureFailed&&i<3,"ANDROID_CONTROL_CENTRE_COVERED"));
          tree=await this.step(`CONTROL_${key}_OCCLUSION_REVEAL`,async()=>{await this.run(hit.args);return this.tree();});
          continue;
        }
      }
      await this.step(`CONTROL_${key}_ACTIVATE`,()=>this.run(["shell","input","tap",...bounds]));this.queueDiscovery=null;return;
    }
  }
  private async typeInput(value:string,password:boolean,label:AndroidInputLabel) {
    const key=password?"PIN":androidInputKey(label);
    await this.step(`${key}_INPUT_VALIDATE`,()=>assert(key!=="UNKNOWN_INPUT" && /^[\w %.-]{1,120}$/.test(value), "ANDROID_TEST_INPUT_INVALID"));
    let tree=await this.step(`${key}_FIELD_ACQUIRE`,()=>this.tree()),fields=androidInputFields(tree,key);
    const preferred:Direction=key==="DRAFT_PURPOSE"?"reverse":"forward";
    for(let i=0;fields.length===0&&!password&&key!=="UNKNOWN_INPUT"&&i<3;i++) {
      if(this.unsettled||this.hintCaptureFailed||knownLocked(tree)||!absentNamedFieldCanMove(tree))break;
      const direction=i===0?preferred:preferred==="forward"?"reverse":"forward",args=navigationSwipe(tree,direction);
      if(!args)break;
      await this.step(`${key}_FIELD_REVEAL`,()=>this.run(args));
      tree=await this.step(`${key}_FIELD_ACQUIRE`,()=>this.tree());fields=androidInputFields(tree,key);
    }
    await this.step(`${key}_FIELD_UNIQUE`,()=>assert.equal(fields.length,1,"ANDROID_INPUT_NOT_UNIQUE"));
    // Real helper records always have enabled; preserve minimal legacy fixtures.
    if(!password&&(capture(tree)||fields[0].enabled!==undefined))await this.step(`${key}_FIELD_ENABLED`,()=>assert.equal(fields[0].enabled,"true","ANDROID_CONTROL_DISABLED"));
    const bounds=await this.step(`${key}_FIELD_BOUNDS`,()=>center(fields[0]));
    await this.step(`${key}_FIELD_FOCUS`,()=>this.run(["shell", "input", "tap", ...bounds]));this.queueDiscovery=null;
    await this.step(`${key}_INPUT`,()=>this.run(["shell", "input", "text", value.replaceAll(" ", "%s")]));
    return key;
  }
  protected get boundImeProbe():TextImeProbe|null {
    return this.treeCapture ? this.textImeProbe : null;
  }
  private requireImeProbe() {
    const bound=this.boundImeProbe;
    assert(typeof bound==="function" && !this.unsettled && !this.hintCaptureFailed,"ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
    return bound;
  }
  async input(value:string,password=false,label:AndroidInputLabel="Type ERASE LOCAL DRAFTS",pinSlot?:PinImeSlot) {
    const kind=password?"PIN":androidInputKey(label);
    const {probe,slot}=await this.step<{probe:TextImeProbe;slot:TextImeSlot}>(`${kind}_IME_PORT_ACQUIRE`,()=>{
      const probe=this.requireImeProbe();
      if(password) {
        assert(pinSlot!==undefined && pinImeSlots.includes(pinSlot),"ANDROID_TEST_INPUT_INVALID");
        return {probe,slot:pinSlot};
      }
      assert(pinSlot===undefined && (kind==="RESET_CONFIRMATION" || kind==="DRAFT_PURPOSE" || kind==="DRAFT_AMOUNT"),"ANDROID_TEST_INPUT_INVALID");
      return {probe,slot:kind};
    });
    const key=await this.typeInput(value,password,label);
    await this.afterText(key,slot,probe);
  }
  // F-only delivery precondition. Command exit is not confirmation of the field value.
  // Never publish either operand; one fresh capture, no retyping or new wait budget.
  async confirmedDraftInput(value:string,label:AndroidInputLabel) {
    const key=await this.step<DraftField>("F_INPUT_KIND",()=>{
      const field=androidInputKey(label);
      assert(field==="DRAFT_PURPOSE"||field==="DRAFT_AMOUNT","ANDROID_TEST_INPUT_INVALID");
      return field;
    });
    const probe=await this.step("F_IME_PORT_ACQUIRE",()=>this.requireImeProbe());
    await this.typeInput(value,false,label);
    await this.afterText(key,key,probe);
    await this.step(`${key}_INPUT_READBACK`,async()=>{
      const fresh=await this.tree(),fields=androidInputFields(fresh,key);
      assert(fields.length===1&&fields[0].enabled==="true","ANDROID_INPUT_VALUE_NOT_CONFIRMED");
      center(fields[0]);
      assert(fields[0].text===value,"ANDROID_INPUT_VALUE_NOT_CONFIRMED");
    });
  }
  private async afterText(key:string,slot:TextImeSlot,probe:TextImeProbe) {
    // One local decision only. A settled Back command is not evidence of dismissal.
    const started=performance.now();
    const decision=await this.step(`${key}_IME_METADATA_ACQUIRE`,async()=>{
      try {
        assert(!this.unsettled && !this.hintCaptureFailed,"ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
        const observed=await probe(slot);
        assert(observed==="INTERACTIVE_IME" || observed==="WITHHOLD_BACK","ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
        return observed;
      } catch(error) {this.hintCaptureFailed=true;throw error;}
    });
    // Retain the generic command-stage name only for an actual Back attempt.
    const action=decision==="WITHHOLD_BACK"?"BACK_WITHHELD":key==="PIN"||key==="RESET_CONFIRMATION"?"DISMISS":"BACK_COMMAND";
    await this.step(`${key}_IME_${action}`,async()=>{
      try {
        const age=performance.now()-started;
        assert(age>=0 && age<uiCommandTimeoutMs && !this.unsettled && !this.hintCaptureFailed,"ANDROID_NATIVE_HINT_CAPTURE_REFUSED");
        if(decision==="INTERACTIVE_IME")await this.run(["shell","input","keyevent","KEYCODE_BACK"]);
      } catch(error) {this.hintCaptureFailed=true;throw error;}
    });
  }
  async launch() {
    const result = await this.run(["shell", "am", "start", "-W", "-n", `${appId}/.MainActivity`]);
    // Android's activity manager can exit zero with a timed-out launch.
    // A positive result still needs the independent accessibility checks.
    const statuses = result.split(/[\r\n]/).filter(line => /^[ \t]*Status\b/i.test(line));
    assert(!/Error:|Exception/.test(result) && statuses.length === 1 && statuses[0] === "Status: ok", "ANDROID_ACTIVITY_LAUNCH_REFUSED");
    this.queueDiscovery=null;
  }
  async locked() {
    const t = await this.text("Welcome back");
    for (const forbidden of ["April fee", "Science lab supplies", "Hall booking", "Recent drafts"]) assert(!this.has(t, forbidden), "ANDROID_LOCKED_CONTENT_LEAK");
    return t;
  }
  // During the cold restart between B and C a WebView can precede the lock
  // screen. Check every capture for exposed drafts, even before the heading.
  async coldLockHeading() {
    const budget=textBudget(),predicate="STATE_LOCKED_WAIT";
    return this.step(predicate,()=>this.waitFor(tree=>{
      for(const forbidden of ["April fee","Science lab supplies","Hall booking","Recent drafts"]) {
        if(this.has(tree,forbidden))throw new AndroidFailure(this.diagnostic("C_LOCKED_FORM_READY",Error("ANDROID_LOCKED_CONTENT_LEAK")));
      }
      assert(Date.now()<budget.deadline,"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");
      if(!this.has(tree,"Welcome back"))return false;
      const headings=exactDisplay(tree,"Welcome back").filter(node=>
        node.class!=="android.widget.Button"&&node.editable!=="true"&&node.clickable!=="true");
      assert(headings.length<=1,"ANDROID_TEXT_NOT_UNIQUE");
      assert(headings.length===1,"ANDROID_TEXT_TARGET_INELIGIBLE");
      const heading=headings[0];
      if(this.treeCapture||heading.bounds!==undefined)assert(rectangle(heading.bounds),"ANDROID_CONTROL_BOUNDS_INVALID");
      return true;
    },predicate,undefined,budget));
  }
  /** E/G cold launches need a fresh form, not activity-start completion. No gestures. */
  async lockedForm() {
    const budget=textBudget(),predicate="STATE_LOCKED_FORM_WAIT";
    return this.step(predicate,()=>this.waitFor(tree=>{
      // Plain read-only waits do not otherwise post-check in-flight capture expiry.
      assert(Date.now()<budget.deadline,"ANDROID_EXPECTED_ACCESSIBILITY_STATE_NOT_READY");
      const headings=exactDisplay(tree,"Welcome back"),fields=androidInputFields(tree,"PIN");
      assert(headings.length<=1,"ANDROID_TEXT_NOT_UNIQUE");
      assert(fields.length<=1,"ANDROID_INPUT_NOT_UNIQUE");
      if(headings.length===1)assert(rectangle(headings[0].bounds),"ANDROID_CONTROL_BOUNDS_INVALID");
      if(fields.length===1){assert.equal(fields[0].enabled,"true","ANDROID_CONTROL_DISABLED");assert(rectangle(fields[0].bounds),"ANDROID_CONTROL_BOUNDS_INVALID");}
      for(const forbidden of ["April fee","Science lab supplies","Hall booking","Recent drafts"])assert(!this.has(tree,forbidden),"ANDROID_LOCKED_CONTENT_LEAK");
      return headings.length===1&&fields.length===1;
    },predicate,undefined,budget));
  }
  async unlock(pin: string,slot:Exclude<PinImeSlot,"B_SHORT"|"E_WRONG">) { await this.input(pin,true,undefined,slot); await this.tap("Unlock app"); await this.text("Workspace"); await this.tap("Workspace"); await this.text("Recent drafts"); }
}

export async function journey(a: Android, pin: string, record: (id: string, action: () => Promise<void>) => Promise<void>) {
  await record("A-clean-launch", async () => { await a.launch(); await a.locked(); await a.text("NO REMOTE SERVER CONFIGURED"); await a.text("App 0.1.0"); });
  await record("B-invalid-pin", async () => {
    const t = await a.locked();
    await a.check("B_EMPTY_UNLOCK_DISABLED",()=>assert(t.some(n => n.package === appId && (n.text === "Unlock app" || n["content-desc"] === "Unlock app") && n.enabled === "false")));
    await a.input("123", true,undefined,"B_SHORT");
    const invalid = await a.check("B_SHORT_STATE_ACQUIRE",()=>a.wait(()=>true,"B_SHORT_STATE_ACQUIRE"));
    await a.check("B_SHORT_UNLOCK_DISABLED",()=>assert(invalid.some(n => n.package === appId && (n.text === "Unlock app" || n["content-desc"] === "Unlock app") && n.enabled === "false")));
    await a.run(["shell", "am", "force-stop", appId]); await a.launch(); // empty PIN after real cold start
  });
  await record("C-local-vault-empty", async () => {
    // B starts a fresh activity. am start -W does not establish the WebView form's readiness.
    await a.check("C_LOCKED_FORM_READY",()=>a.coldLockHeading());
    await a.unlock(pin,"C_UNLOCK"); await a.text("0 items"); await a.text("No remote server is configured.");
  });
  await record("F-remote-reference-draft-refusal", async () => {
    await a.tap("Security");
    const t = await a.text("No remote server configured");
    for (const label of ["No remote server configured", "Download encrypted reference data"]) await a.check(label==="No remote server configured"?"F_REMOTE_DISABLED":"F_REFERENCE_DISABLED",()=>assert(t.some(n => n.package === appId && (n.text === label || n["content-desc"] === label) && n.enabled === "false")));
    await a.tap("Workspace");
    // Use ordinary visible fields only; missing references must refuse this draft.
    await a.confirmedDraftInput("Synthetic purpose", "Student, vendor or purpose");
    await a.confirmedDraftInput("1.00", "Amount (₹)");
    await a.tap("Save encrypted draft");
    try {
      await a.text("Connect once and download current reference data before creating an offline draft."); await a.text("0 items");
    } catch(error) { await a.observeDraftSaveFailure(error); throw error; }
  });
  await record("D-explicit-lock-and-os-background", async () => {
    await a.tap("Lock"); await a.locked(); await a.unlock(pin,"D_LOCK");
    await a.run(["shell", "input", "keyevent", "KEYCODE_HOME"]); await a.launch(); await a.locked(); await a.unlock(pin,"D_RESUME");
  });
  await record("E-cold-restart-wrong-pin", async () => {
    await a.run(["shell", "am", "force-stop", appId]); await a.launch(); await a.locked();
    await a.input(pin === "31415926" ? "27182818" : "31415926", true,undefined,"E_WRONG"); await a.tap("Unlock app"); await a.text("App PIN was not accepted."); await a.locked();
    // Relaunch clears the typed field, not the genuine failed-attempt counter.
    await a.run(["shell", "am", "force-stop", appId]); await a.launch(); await a.lockedForm(); await a.unlock(pin,"E_COLD");
  });
  await record("G-reset-cancel-confirm", async () => {
    // Only annotate a failed unlock. Keep the original predicate and error, with no pending phase.
    const failedUnlock=(error:unknown,phase:"AFTER_CANCEL"|"AFTER_CONFIRM"|"AFTER_RELAUNCH"):never=>{
      if(error instanceof AndroidFailure)error.diagnostic.context.unshift(phase);
      throw error;
    };
    await a.tap("Security"); await a.tap("Reset app data"); await a.tap("Cancel"); await a.text("Reset app data");
    await a.tap("Lock"); await a.locked();
    try { await a.unlock(pin,"G_CANCEL"); } catch(error) { failedUnlock(error,"AFTER_CANCEL"); } // cancellation preserved the vault
    await a.tap("Security"); await a.tap("Reset app data"); await a.input("ERASE LOCAL DRAFTS"); await a.tap("Erase this app's local data"); await a.locked();
    const replacement=pin === "31415926" ? "27182818" : "31415926";
    try { await a.unlock(replacement,"G_NEW"); } catch(error) { failedUnlock(error,"AFTER_CONFIRM"); }
    await a.text("0 items"); // unlock awaits the real reset barrier
    await a.run(["shell", "am", "force-stop", appId]); await a.launch(); await a.lockedForm();
    try { await a.unlock(replacement,"G_COLD"); } catch(error) { failedUnlock(error,"AFTER_RELAUNCH"); }
    await a.text("0 items");
  });
  await record("H-platform-accessibility-layout",async()=>{
    await a.tap("Lock");await a.locked();
    const keys=[["system","accelerometer_rotation"],["system","user_rotation"],["system","font_scale"]];
    const original:string[]=[];for(const k of keys)original.push(await a.run(["shell","settings","get",...k]));
    try {
      await a.run(["shell","settings","put","system","accelerometer_rotation","0"]);
      await a.run(["shell","settings","put","system","user_rotation","1"]);await a.locked();
      await a.run(["shell","settings","put","system","font_scale","1.3"]);
      await a.check("H_FONT_SCALE_APPLIED",async()=>assert((await a.run(["shell","settings","get","system","font_scale"])).trim()==="1.3"));await a.locked();
      const candidates=androidInputFields(await a.tree(),"PIN");const field=await a.check("H_PIN_FIELD_READY",()=>{assert.equal(candidates.length,1,"ANDROID_INPUT_NOT_UNIQUE");return candidates[0];});
      await a.run(["shell","input","tap",...center(field)]);
      const ime=await a.run(["shell","dumpsys","input_method"]);await a.check("H_IME_VISIBLE",()=>assert(/mInputShown=true|mIsInputViewShown=true/.test(ime),"ANDROID_SOFTWARE_KEYBOARD_NOT_SHOWN"));
      await a.run(["shell","input","keyevent","KEYCODE_BACK"]);await a.locked();
      await a.run(["shell","input","keyevent","KEYCODE_BACK"]);await a.launch();await a.locked();
    } catch(error){a.preserveScenarioFailure(error);throw error;} finally {
      await a.restoreSettings(async()=>{for(let i=0;i<keys.length;i++) {
        const v=original[i].trim();await a.check("H_ORIGINAL_SETTING_VALID",()=>assert(v==="null"||/^[\d.]+$/.test(v),"ANDROID_ORIGINAL_SETTING_INVALID"));
        await a.run(v==="null"?["shell","settings","delete",...keys[i]]:["shell","settings","put",...keys[i],v]);
        await a.check("H_SETTING_RESTORED",async()=>assert((await a.run(["shell","settings","get",...keys[i]])).trim()===v,"ANDROID_SETTING_RESTORE_FAILED"));
      }});
    }
  });
}
