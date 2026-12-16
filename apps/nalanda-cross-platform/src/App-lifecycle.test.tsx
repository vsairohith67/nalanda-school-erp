/// <reference types="node" />
import {it,expect,vi,beforeEach} from "vitest";
import { referenceHash, type StoredReference } from "./reference-refresh";
import { referenceJson } from "../../../lib/native-app/reference-observation";
import {setImmediate as nextDraftTurn} from "node:timers/promises";
// UNIT_OR_CONTRACT: real App closures; React scheduling, DOM and vault IO doubled.
const h=vi.hoisted(()=>({states:[] as any[],refs:[] as any[],effects:[] as any[],s:0,r:0,e:0,visibility:()=>{},sessions:[] as any[],stores:new WeakMap<object,any>(),kinds:[] as Array<string|null>,captureUpdates:false,uiUpdates:[] as Array<{kind:string;value:any}>}));
vi.mock("react",async original=>({...await original<typeof import("react")>(),useState:(initial:any)=>{const i=h.s++;if(!(i in h.states)){const value=typeof initial==="function"?initial():initial;h.states[i]=value;h.kinds[i]=Array.isArray(value)?"drafts":value&&typeof value==="object"&&"summary" in value&&"amount" in value&&"primaryRef" in value?"form":value===""?"text":null;}return [h.states[i],(v:any)=>{const value=typeof v==="function"?v(h.states[i]):v;const kind=h.kinds[i];if(h.captureUpdates&&kind)h.uiUpdates.push({kind,value});h.states[i]=value;}];},useRef:(initial:any)=>{const i=h.r++;return h.refs[i]??(h.refs[i]={current:initial});},useMemo:(f:any)=>f(),useEffect:(f:any)=>{h.effects[h.e++]=f;}}));
vi.mock("./native",()=>({appProfile:async()=>({name:"SYNTHETIC_QA",origin:null,remoteConfigured:true,minimumServerVersion:"0.1.0",appVersion:"0.1.0"}),observeDraftSave:vi.fn(),exportDiagnostics:async()=>{},isNativeRuntime:vi.fn(()=>true),VaultSession:{unlock:async()=>h.sessions.shift()},resetLocalCache:vi.fn(async()=>{}),recordDiagnostic:async()=>{}}));
vi.mock("./auth",()=>({APP_VERSION:"0.1.0",invalidateNativeCredentialWork:async()=>{},nativeCredentialGeneration:()=>0,
  usableNativeAccess: () => false,
  refreshNativeTokens: async (session: any) => session.auth.tokens,
  nativeSessionRequest: async (session: any, _tokens: unknown, operation: string) => session.auth.request(operation),
  versionAtLeast: (current: string, required: string) => current === required,
  sha256Hex: async (value: string) => referenceHash(value)
}));
vi.mock("./offline-adapter",()=>({NativeOfflineStorageAdapter:class{constructor(private owner:object & { storage?: any }){
  if (owner.storage) return owner.storage;
}drafts={list:async()=>h.stores.get(this.owner)?.rows??[],put:(draft:any)=>{const store=h.stores.get(this.owner);if(!store)throw Error("UNIT_UNEXPECTED_DRAFT_WRITE");return store.put(draft,this.owner);}};references={current:async()=>h.stores.get(this.owner)?.reference??null};referenceCommit={read:async()=>null};}}));
import {App} from "./App";
import {isNativeRuntime,observeDraftSave,resetLocalCache} from "./native";
function render(){h.s=h.r=h.e=0;const tree=App();h.effects[1]();return tree;}
function find(tree:any,predicate:(x:any)=>boolean):any{if(!tree||typeof tree!=="object")return; if(predicate(tree))return tree;for(const child of [tree.props?.children].flat(Infinity)){const found=find(child,predicate);if(found)return found;}}
beforeEach(()=>{h.states=[];h.refs=[];h.effects=[];h.sessions=[];h.stores=new WeakMap();h.kinds=[];h.captureUpdates=false;h.uiUpdates=[];vi.mocked(resetLocalCache).mockReset().mockResolvedValue(undefined);vi.stubGlobal("navigator",{onLine:true});vi.stubGlobal("document",{visibilityState:"visible",addEventListener:(_n:string,f:any)=>{h.visibility=f;},removeEventListener:()=>{}});});
it("wipe detaches the old vault before background and a subsequent App unlock uses a new session",async()=>{
 const old={initialize:async()=>{},getSecureJson:async()=>null,deviceId:async()=>"device",wipe:vi.fn(async()=>{}),lock:vi.fn(async()=>{throw Error("STALE_WIPED_VAULT");})};
 const fresh={...old,lock:vi.fn(async()=>{})};h.sessions=[old,fresh];
 await render().props.onUnlock("31415926");
 const workspace=render();find(workspace,x=>x.type==="button"&&x.props.children?.some?.((v:any)=>v==="Security")).props.onClick();
 const security=render();await find(security,x=>typeof x.props?.wipe==="function").props.wipe("ERASE LOCAL DRAFTS");expect(old.wipe).toHaveBeenCalledOnce();
 const locked=render();(document as any).visibilityState="hidden";h.visibility();await Promise.resolve();expect(old.lock).not.toHaveBeenCalled();
 (document as any).visibilityState="visible";await locked.props.onUnlock("27182818");expect(render().props.className).toBe("app-frame");
 vi.unstubAllGlobals();
});

function selectAppSection(label: "Security" | "Workspace") {
  const button = find(render(), node => node.type === "button" && node.props.children?.some?.((item: unknown) => item === label));
  button.props.onClick();
}

function draftFields() {
  return find(render(), node => typeof node.props?.setForm === "function").props;
}

function resetSection() {
  return find(render(), node => typeof node.props?.wipe === "function");
}

async function editBeforeReset(wipe: () => Promise<void>) {
  const session = {
    initialize: async () => {}, getSecureJson: async () => null,
    deviceId: async () => "unit-device", lock: async () => {}, wipe
  };
  h.sessions = [session, { ...session, wipe: vi.fn() }];
  await render().props.onUnlock("1".repeat(8));
  const fields = draftFields();
  const initial = { ...fields.form };
  // Double only the child field selections. No reference records enter storage.
  fields.setForm({ ...initial, type: "EXPENSE_DRAFT", primaryRef: "unit-vendor",
    secondaryRef: "unit-category", tertiaryRef: "unit-department", academicYear: "2025-26" });
  const input = (id: string) => find(render(), node => node.props?.id === id).props;
  input("draft-purpose").onChange({ target: { value: "Unit purpose" } });
  input("draft-amount").onChange({ target: { value: "12.34" } });
  const edited = { ...draftFields().form };
  expect(edited).toMatchObject({ summary: "Unit purpose", amount: "12.34", primaryRef: "unit-vendor",
    secondaryRef: "unit-category", tertiaryRef: "unit-department", type: "EXPENSE_DRAFT", academicYear: "2025-26" });
  selectAppSection("Security");
  return { initial, edited, input };
}

it("Native draft reset clears unsaved fields before a waiting replacement unlock", async () => {
  try {
    const wipe = vi.fn(async () => {});
    const { initial, input } = await editBeforeReset(wipe);
    const pending = resetSection().props.wipe("ERASE LOCAL DRAFTS");
    const unlocking = render().props.onUnlock("2".repeat(8));
    expect(h.sessions).toHaveLength(1);
    await Promise.all([pending, unlocking]);
    expect(wipe).toHaveBeenCalledOnce();
    expect(h.sessions).toHaveLength(0);
    const workspace = render();
    const selected = find(workspace, node => node.type === "button" && node.props.className === "active");
    expect(selected?.props.children).toContain("Workspace");
    expect(find(workspace, node => node.type === "span" && node.props.children === "0 items")).toBeDefined();
    expect(draftFields().form).toEqual(initial);
    expect(input("draft-purpose").value).toBe("");
    expect(input("draft-amount").value).toBe("");
  } finally { vi.unstubAllGlobals(); }
});

it("Native draft reset cancellation preserves edits without erasing the vault", async () => {
  try {
    const wipe = vi.fn(async () => {});
    const { edited } = await editBeforeReset(wipe);
    const click = (label: string) => {
      const section = resetSection();
      find(section.type(section.props), node => node.type === "button" && node.props.children === label).props.onClick();
    };
    click("Reset app data");
    click("Cancel");
    expect(wipe).not.toHaveBeenCalled();
    selectAppSection("Workspace");
    expect(draftFields().form).toEqual(edited);
  } finally { vi.unstubAllGlobals(); }
});

it("Native draft reset keeps a rejected wipe locked and blocks a replacement session", async () => {
  try {
    const failure = new Error("UNIT_WIPE_REFUSED");
    const wipe = vi.fn(async () => { throw failure; });
    await editBeforeReset(wipe);
    await resetSection().props.wipe("ERASE LOCAL DRAFTS");
    expect(wipe).toHaveBeenCalledOnce();
    expectResetCard("failed", failure.message);
    expect(vi.mocked(resetLocalCache)).not.toHaveBeenCalled();
    (document as any).visibilityState = "hidden"; h.visibility();
    await Promise.resolve(); await Promise.resolve();
    expectResetCard("failed", failure.message);
    (document as any).visibilityState = "visible";
    await expect(render().props.onUnlock("2".repeat(8))).rejects.toBe(failure);
    expect(h.sessions).toHaveLength(1);
    expect(find(render(), node => node.props?.id === "draft-purpose")).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});

const missingReferenceText = "Connect once and download current reference data before creating an offline draft.";

function localDraftNotice(screen: any) {
  const panel = find(screen, node => node.props?.className === "panel draft-panel");
  const children = panel.props.children;
  const saveIndex = children.findIndex((item: any) => item?.props?.children === "Save encrypted draft");
  expect(saveIndex).toBeGreaterThan(0);
  const region = children[saveIndex - 1];
  expect(region.type).toBe("div");
  const status = region.props.children[0];
  expect(status.type).toBe("span");
  expect(status.props).toMatchObject({ role: "status", "aria-atomic": "true" });
  expect(find(status, node => node.type === "button")).toBeUndefined();
  return { region, status, dismiss: find(region, node => node.props?.["aria-label"] === "Dismiss message") };
}

function namedDraftNotices(tree: any): any[] {
  if (!tree || typeof tree !== "object") return [];
  return [
    ...(tree.props?.id === "native-app-notice" ? [tree] : []),
    ...[tree.props?.children].flat(Infinity).flatMap(child => namedDraftNotices(child))
  ];
}

function expectEmptyDraftNotice(screen: any) {
  const local = localDraftNotice(screen);
  expect(local.region.props.className).toBeUndefined();
  expect(local.status.props.id).toBeUndefined();
  expect(local.status.props.children).toBe("");
  expect(find(local.region, node => node.type === "button")).toBeUndefined();
  expect(local.dismiss).toBeUndefined();
  return local;
}

async function attemptDraftWithoutReferences(section: "Workspace" | "Finance drafts", amount: string, beforeSave: (screen: any) => void) {
  vi.mocked(observeDraftSave).mockClear();
  h.sessions = [{
    initialize: async () => {}, getSecureJson: async () => null,
    deviceId: async () => "unit-only", lock: async () => {}
  }];
  await render().props.onUnlock("1".repeat(8));
  find(render(), node => node.type === "button" && node.props.children?.some?.((part: unknown) => part === (section === "Finance drafts" ? "Finance drafts " : section))).props.onClick();
  const field = (id: string) => find(render(), node => node.props?.id === id).props;
  field("draft-purpose").onChange({ target: { value: "Synthetic purpose" } });
  field("draft-amount").onChange({ target: { value: amount } });
  const before = render();
  beforeSave(before);
  const save = find(before, node => node.type === "button" && node.props.children === "Save encrypted draft");
  await save.props.onClick();
  return render();
}

it.each(["Workspace", "Finance drafts"] as const)("Draft refusal placement keeps the exact reason beside Save on %s", async section => {
  try {
    const screen = await attemptDraftWithoutReferences(section, "1.00", before => {
      expectEmptyDraftNotice(before);
      expect(namedDraftNotices(before)).toEqual([]);
      expect(vi.mocked(observeDraftSave).mock.calls).toEqual([]);
    });
    const { region, status, dismiss } = localDraftNotice(screen);
    expect(region.props.className).toBe("notice");
    expect(status.props.id).toBe("native-app-notice");
    expect(status.props.children).toBe(missingReferenceText);
    expect(namedDraftNotices(screen)).toEqual([status]);
    expect(dismiss.type).toBe("button");
    expect(region.props.children[1]).toBe(dismiss);
    expect(find(screen, node => node.type === "span" && node.props.children === "0 items")).toBeDefined();
    expect(vi.mocked(observeDraftSave).mock.calls).toEqual([["DRAFT_SAVE_ENTERED"], ["DRAFT_SAVE_REFERENCE_REQUIRED"]]);
    dismiss.props.onClick();
    const dismissed = render();
    expectEmptyDraftNotice(dismissed);
    expect(namedDraftNotices(dismissed)).toEqual([]);
    expect(draftFields().form).toMatchObject({ summary: "Synthetic purpose", amount: "1.00" });
  } finally { vi.unstubAllGlobals(); }
});

it("Draft refusal placement keeps validation ahead of reference checks and outside the draft panel", async () => {
  try {
    const screen = await attemptDraftWithoutReferences("Workspace", "0", before => {
      expectEmptyDraftNotice(before);
      expect(namedDraftNotices(before)).toEqual([]);
      expect(vi.mocked(observeDraftSave).mock.calls).toEqual([]);
    });
    const notice = (node: any) => node.props?.id === "native-app-notice";
    const global = find(screen, notice);
    expect(global.props.children[0]).toBe("Enter a valid positive amount.");
    expect(find(find(screen, node => node.props?.className === "panel draft-panel"), notice)).toBeUndefined();
    expect(namedDraftNotices(screen)).toEqual([global]);
    expectEmptyDraftNotice(screen);
    expect(vi.mocked(observeDraftSave).mock.calls).toEqual([["DRAFT_SAVE_ENTERED"], ["DRAFT_SAVE_VALIDATION_AMOUNT"]]);
  } finally { vi.unstubAllGlobals(); }
});


// UNIT/CONTRACT: inspect the actual LockScreen response from the real App closure.
// React scheduling, storage and platform events remain the existing synthetic doubles.
const resetFailureText = "Local reset did not finish. Close the app and contact the owner before unlocking again.";
function expectResetCard(state: "pending" | "failed", rawFailure?: string) {
  const locked = render();
  expect(typeof locked.type).toBe("function");
  const screen = locked.type(locked.props);
  expect(locked.props.resetPending).toBe(state === "pending");
  expect(locked.props.resetFailed).toBe(state === "failed");
  const message = state === "pending" ? "Resetting local data…" : resetFailureText;
  const role = state === "pending" ? "status" : "alert";
  expect(find(screen, node => node.props?.role === role)?.props.children).toBe(message);
  expect(find(screen, node => node.type === "input")).toBeUndefined();
  expect(find(screen, node => node.type === "button")).toBeUndefined();
  expect(find(screen, node => node.props?.id === "draft-purpose")).toBeUndefined();
  if (rawFailure) expect(JSON.stringify(screen)).not.toContain(rawFailure);
  return locked;
}
function resetGate() {
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = () => done(); reject = fail; });
  return { promise, resolve, reject };
}

it("RESET_ALERT: cache rejection shows a fixed pre-PIN alert and preserves the original unlock barrier", async () => {
  const cacheEntered = resetGate(), cacheDone = resetGate();
  let pending: Promise<void> | undefined;
  try {
    const failure = new Error("UNIT_ONLY_PRIVATE_CACHE_FAILURE /unit-only/private-cache");
    vi.mocked(resetLocalCache).mockImplementationOnce(() => { cacheEntered.resolve(); return cacheDone.promise; });
    const wipe = vi.fn(async () => {});
    await editBeforeReset(wipe);
    pending = resetSection().props.wipe("ERASE LOCAL DRAFTS");
    await cacheEntered.promise;
    expectResetCard("pending");
    // The background lock is dispatched before the original reset rejects.
    (document as any).visibilityState = "hidden"; h.visibility();
    await Promise.resolve(); await Promise.resolve();
    cacheDone.reject(failure); await pending;
    await Promise.resolve(); await Promise.resolve();
    expect(wipe).toHaveBeenCalledOnce();
    expect(vi.mocked(resetLocalCache)).toHaveBeenCalledExactlyOnceWith("ERASE LOCAL DRAFTS");
    expectResetCard("failed", failure.message);
    (document as any).visibilityState = "visible";
    await expect(render().props.onUnlock("2".repeat(8))).rejects.toBe(failure);
    expect(h.sessions).toHaveLength(1);
    expectResetCard("failed", failure.message);
  } finally {
    (document as any).visibilityState = "visible";
    cacheDone.resolve(); await pending?.catch(() => undefined);
    vi.unstubAllGlobals();
  }
});

it("RESET_ALERT: both wipe stages keep the pending card through background and success restores normal unlock", async () => {
  const vaultEntered = resetGate(), vaultDone = resetGate();
  const cacheEntered = resetGate(), cacheDone = resetGate();
  let pending: Promise<void> | undefined;
  try {
    const wipe = vi.fn(() => { vaultEntered.resolve(); return vaultDone.promise; });
    vi.mocked(resetLocalCache).mockImplementationOnce(() => { cacheEntered.resolve(); return cacheDone.promise; });
    await editBeforeReset(wipe);
    pending = resetSection().props.wipe("ERASE LOCAL DRAFTS");
    await vaultEntered.promise;
    expectResetCard("pending");
    expect(vi.mocked(resetLocalCache)).not.toHaveBeenCalled();
    (document as any).visibilityState = "hidden"; h.visibility();
    await Promise.resolve(); await Promise.resolve();
    expectResetCard("pending");
    expect(h.sessions).toHaveLength(1);
    vaultDone.resolve(); await cacheEntered.promise;
    expect(wipe).toHaveBeenCalledOnce();
    expect(vi.mocked(resetLocalCache)).toHaveBeenCalledExactlyOnceWith("ERASE LOCAL DRAFTS");
    expectResetCard("pending");
    (document as any).visibilityState = "visible";
    cacheDone.resolve(); await pending;
    await Promise.resolve(); await Promise.resolve();
    const locked = render(), screen = locked.type(locked.props);
    expect(locked.props.resetPending).toBe(false);
    expect(locked.props.resetFailed).toBe(false);
    expect(find(screen, node => node.type === "input" && node.props.type === "password")).toBeDefined();
    expect(find(screen, node => node.type === "button" && node.props.children?.some?.((part: unknown) => part === "Unlock app"))).toBeDefined();
    expect(find(screen, node => node.props?.role === "alert")).toBeUndefined();
    expect(find(screen, node => node.props?.children === "Resetting local data…")).toBeUndefined();
    expect(h.sessions).toHaveLength(1);
  } finally {
    // Release owned synthetic work even when the old implementation fails an
    // assertion; no late state mutation may spill into the next case.
    (document as any).visibilityState = "visible";
    vaultDone.resolve(); cacheDone.resolve();
    await pending?.catch(() => undefined);
    vi.unstubAllGlobals();
  }
});


// UNIT/CONTRACT: real App Save/Queue/Reset/background handlers, synthetic storage
// and session lifetimes only. No generated client, real vault, keys or network.
function boundaryStoredDraft() {
  return { id: "unit-existing-draft", type: "FEE_PAYMENT", summary: "Synthetic queued draft", amountPaise: 100,
    state: "DRAFT_SAVED_LOCALLY", updatedAt: "2026-01-01T00:00:00.000Z", clientMutationId: "unit-existing-mutation",
    payload: { admissionNo: "UNIT-001", amountPaid: "1.00" }, referenceSnapshotVersion: "unit-reference-1",
    baseEntityVersion: "unit-student-v1", createdClientAt: "2026-01-01T00:00:00.000Z" };
}
async function draftOperationFixture(options: {offline?: boolean; initialRows?: any[]} = {}) {
  vi.stubGlobal("navigator", { onLine: !options.offline });
  const events: string[] = [], tasks = new Set<Promise<unknown>>();
  const own = <T,>(value: T | Promise<T>): Promise<T> => { const task=Promise.resolve(value);tasks.add(task);void task.catch(()=>undefined);return task; };
  const putEntered=resetGate(),putDone=resetGate(),putSettled=resetGate();
  const wipeEntered=resetGate(),wipeDone=resetGate(),lockEntered=resetGate(),lockDone=resetGate();
  const unlockEntered=resetGate(),unlockDone=resetGate();
  const store: any = { rows: [...(options.initialRows ?? [])], writes: [], writeOwners: [],
    reference: { schemaVersion: 1, snapshotVersion: "unit-reference-1", hardExpiresAt: "2999-01-01T00:00:00.000Z",
      students: [{ id:"unit-student",admissionNo:"UNIT-001",entityVersion:"unit-student-v1" }],
      vendors:[],expenseCategories:[],expenseDepartments:[],miscIncomeItems:[] } };
  store.put = (draft: any, owner: {open:boolean}) => own((async () => {
    const value={...draft,payload:{...draft.payload}};store.writes.push(value);store.writeOwners.push(owner);events.push("put:start");putEntered.resolve();
    try {if(!owner.open)throw Error("UNIT_WRITE_AFTER_SESSION_CLOSE");await putDone.promise;if(!owner.open)throw Error("UNIT_WRITE_AFTER_SESSION_CLOSE");store.rows=[...store.rows.filter((row:any)=>row.id!==value.id),value];events.push("put:committed");}
    catch(error){events.push("put:rejected");throw error;}
    finally{putSettled.resolve();}
  })());
  const old: any = { open:true,initialize:vi.fn(async()=>{}),getSecureJson:async()=>null,deviceId:async()=>"unit-device",
    wipe:vi.fn(()=>own((async()=>{events.push("wipe:start");wipeEntered.resolve();await wipeDone.promise;old.open=false;store.rows=[];store.reference=null;events.push("wipe:done");})())),
    lock:vi.fn(()=>own((async()=>{events.push("lock:start");lockEntered.resolve();await lockDone.promise;old.open=false;events.push("lock:done");})())) };
  const fresh: any = { open:false,initialize:vi.fn(()=>own((async()=>{events.push("unlock:start");unlockEntered.resolve();await unlockDone.promise;fresh.open=true;events.push("unlock:ready");})())),
    getSecureJson:async()=>null,deviceId:async()=>"unit-device",wipe:vi.fn(async()=>{}),lock:vi.fn(async()=>{}) };
  h.stores.set(old,store);h.stores.set(fresh,store);h.sessions=[old,fresh];
  await render().props.onUnlock("1".repeat(8));
  const initialForm={...draftFields().form};
  draftFields().setForm({...initialForm,primaryRef:"UNIT-001",summary:"Synthetic boundary purpose",amount:"1.00"});
  const editedForm={...draftFields().form};
  selectAppSection("Security");const reset=resetSection().props.wipe;
  selectAppSection("Workspace");
  const save=find(render(),node=>node.type==="button"&&node.props.children==="Save encrypted draft").props.onClick;
  const queue=()=>find(render(),node=>node.type==="button"&&node.props.children==="Queue").props.onClick();
  const trackUi=()=>{h.uiUpdates=[];h.captureUpdates=true;};
  const cleanup=async()=>{
    h.captureUpdates=false;(document as any).visibilityState="visible";
    putDone.resolve();wipeDone.resolve();lockDone.resolve();unlockDone.resolve();
    let count=-1;while(count!==tasks.size){count=tasks.size;await Promise.allSettled([...tasks]);}
    vi.unstubAllGlobals();
  };
  return {old,fresh,store,events,own,initialForm,editedForm,save,reset,queue,trackUi,cleanup,
    putEntered,putDone,putSettled,wipeEntered,wipeDone,lockEntered,lockDone,unlockEntered,unlockDone};
}
function expectDraftBoundaryMasked() {
  const locked=render();expect(typeof locked.props.onUnlock).toBe("function");
  expect(find(locked,node=>node.props?.id==="draft-purpose")).toBeUndefined();
  expect(find(locked,node=>node.props?.className==="draft-row")).toBeUndefined();
  return locked;
}

it("Draft operation boundary normal current save commits and publishes the saved draft",async()=>{
  const f=await draftOperationFixture();
  try {
    f.putDone.resolve();await f.own(f.save());
    expect(f.store.writes).toHaveLength(1);expect(f.store.writeOwners).toEqual([f.old]);expect(f.store.rows).toHaveLength(1);
    expect(f.store.rows[0]).toMatchObject({summary:"Synthetic boundary purpose",amountPaise:100,state:"DRAFT_SAVED_LOCALLY",referenceSnapshotVersion:"unit-reference-1",payload:{admissionNo:"UNIT-001",amountPaid:"1.00"}});
    expect(find(render(),node=>node.props?.id==="native-app-notice").props.children[0]).toBe("Draft saved locally. It is not a receipt or server-posted transaction.");
    expect(draftFields().form).toMatchObject({summary:"",amount:""});
    expect(find(render(),node=>node.type==="span"&&node.props.children==="1 items")).toBeDefined();
    expect(f.old.wipe).not.toHaveBeenCalled();expect(f.old.lock).not.toHaveBeenCalled();
  }finally{await f.cleanup();}
});

it("Draft operation boundary reset drains its old write and rejects repeated stale callbacks",async()=>{
  const f=await draftOperationFixture();
  try {
    const saving=f.own(f.save());await f.putEntered.promise;
    vi.mocked(resetLocalCache).mockImplementationOnce(async()=>{f.events.push("cache:done");});
    const resetting=f.own(f.reset("ERASE LOCAL DRAFTS"));const locked=expectDraftBoundaryMasked();f.trackUi();
    const unlocking=f.own(locked.props.onUnlock("2".repeat(8)));
    const repeatedSave=f.own(f.save()),repeatedReset=f.own(f.reset("ERASE LOCAL DRAFTS"));
    // One check-phase turn drains currently runnable microtasks, without a
    // delay, retry or product deadline. The storage gate remains unresolved.
    await nextDraftTurn();
    expect(f.store.writes).toHaveLength(1);expect(f.old.wipe).not.toHaveBeenCalled();
    expect(vi.mocked(resetLocalCache)).not.toHaveBeenCalled();expect(f.fresh.initialize).not.toHaveBeenCalled();expect(h.sessions).toHaveLength(1);
    f.putDone.resolve();await saving;await f.wipeEntered.promise;
    expect(h.uiUpdates).toEqual([]);expect(f.store.writeOwners).toEqual([f.old]);expect(f.old.wipe).toHaveBeenCalledOnce();expect(f.store.rows).toHaveLength(1);
    h.captureUpdates=false;f.wipeDone.resolve();await resetting;await f.unlockEntered.promise;
    expect(f.events.indexOf("put:committed")).toBeLessThan(f.events.indexOf("wipe:start"));
    expect(f.events.indexOf("wipe:done")).toBeLessThan(f.events.indexOf("cache:done"));
    expect(f.events.indexOf("cache:done")).toBeLessThan(f.events.indexOf("unlock:start"));
    f.unlockDone.resolve();await Promise.all([unlocking,repeatedSave,repeatedReset]);
    expect(f.store.rows).toEqual([]);expect(draftFields().form).toEqual(f.initialForm);expect(namedDraftNotices(render())).toEqual([]);
    const rowsBefore=[...f.store.rows];const formBefore={...draftFields().form};f.trackUi();
    await Promise.all([f.own(f.save()),f.own(f.reset("ERASE LOCAL DRAFTS"))]);
    expect(render().props.className).toBe("app-frame");expect(draftFields().form).toEqual(formBefore);expect(f.store.rows).toEqual(rowsBefore);
    expect(h.uiUpdates).toEqual([]);expect(f.store.writes).toHaveLength(1);expect(f.old.wipe).toHaveBeenCalledOnce();
    expect(f.fresh.wipe).not.toHaveBeenCalled();expect(f.old.lock).not.toHaveBeenCalled();expect(vi.mocked(resetLocalCache)).toHaveBeenCalledOnce();
  }finally{await f.cleanup();}
});

it("Draft operation boundary background lock waits for a save before replacement unlock",async()=>{
  const f=await draftOperationFixture();
  try {
    const saving=f.own(f.save());await f.putEntered.promise;const formAtBoundary={...draftFields().form};
    (document as any).visibilityState="hidden";h.visibility();const locked=expectDraftBoundaryMasked();f.trackUi();
    (document as any).visibilityState="visible";const unlocking=f.own(locked.props.onUnlock("2".repeat(8)));
    await nextDraftTurn();
    expect(f.old.lock).not.toHaveBeenCalled();expect(f.fresh.initialize).not.toHaveBeenCalled();expect(h.sessions).toHaveLength(1);
    f.putDone.resolve();await saving;await f.lockEntered.promise;expect(h.uiUpdates).toEqual([]);
    expect(f.store.rows).toHaveLength(1);expect(f.store.writeOwners).toEqual([f.old]);expect(f.fresh.initialize).not.toHaveBeenCalled();
    expect(f.events.indexOf("put:committed")).toBeLessThan(f.events.indexOf("lock:start"));
    h.captureUpdates=false;f.lockDone.resolve();await f.unlockEntered.promise;
    expect(f.events.indexOf("lock:done")).toBeLessThan(f.events.indexOf("unlock:start"));
    f.unlockDone.resolve();await unlocking;
    expect(render().props.className).toBe("app-frame");expect(draftFields().form).toEqual(formAtBoundary);expect(namedDraftNotices(render())).toEqual([]);
    expect(f.old.lock).toHaveBeenCalledOnce();expect(f.old.wipe).not.toHaveBeenCalled();expect(f.store.writes).toHaveLength(1);
  }finally{await f.cleanup();}
});

it("Draft operation boundary late write error stays hidden and lock rejection retains its identity",async()=>{
  const f=await draftOperationFixture();
  try {
    const writeFailure=Error("UNIT_PRIVATE_DRAFT_WRITE_FAILURE"),lockFailure=Error("UNIT_LOCK_BARRIER_FAILURE");
    const saving=f.own(f.save());await f.putEntered.promise;
    (document as any).visibilityState="hidden";h.visibility();const locked=expectDraftBoundaryMasked();f.trackUi();
    (document as any).visibilityState="visible";const unlocking=f.own(locked.props.onUnlock("2".repeat(8)));
    await nextDraftTurn();
    expect(f.old.lock).not.toHaveBeenCalled();expect(f.fresh.initialize).not.toHaveBeenCalled();
    f.putDone.reject(writeFailure);await saving;await f.lockEntered.promise;
    expect(h.uiUpdates).toEqual([]);expect(f.store.writeOwners).toEqual([f.old]);expect(f.store.rows).toEqual([]);expect(f.events).toContain("put:rejected");
    f.lockDone.reject(lockFailure);await expect(unlocking).rejects.toBe(lockFailure);
    await expect(render().props.onUnlock("3".repeat(8))).rejects.toBe(lockFailure);
    expect(f.fresh.initialize).not.toHaveBeenCalled();expect(h.sessions).toHaveLength(1);expectDraftBoundaryMasked();
    expect(h.uiUpdates.some(update=>update.value===writeFailure.message)).toBe(false);
    expect(f.old.lock).toHaveBeenCalledOnce();expect(f.old.wipe).not.toHaveBeenCalled();
  }finally{await f.cleanup();}
});

it("Draft operation boundary offline queue state write drains before background lock",async()=>{
  const f=await draftOperationFixture({offline:true,initialRows:[boundaryStoredDraft()]});
  try {
    const queuing=f.own(f.queue());await f.putEntered.promise;
    expect(f.store.writes[0].state).toBe("SERVER_UNAVAILABLE");const formAtBoundary={...draftFields().form};
    (document as any).visibilityState="hidden";h.visibility();const locked=expectDraftBoundaryMasked();f.trackUi();
    (document as any).visibilityState="visible";const unlocking=f.own(locked.props.onUnlock("2".repeat(8)));
    await nextDraftTurn();
    expect(f.old.lock).not.toHaveBeenCalled();expect(f.fresh.initialize).not.toHaveBeenCalled();
    f.putDone.resolve();await queuing;await f.lockEntered.promise;
    expect(h.uiUpdates).toEqual([]);expect(f.store.writeOwners).toEqual([f.old]);expect(f.store.rows[0].state).toBe("SERVER_UNAVAILABLE");
    expect(f.events.indexOf("put:committed")).toBeLessThan(f.events.indexOf("lock:start"));
    h.captureUpdates=false;f.lockDone.resolve();await f.unlockEntered.promise;f.unlockDone.resolve();await unlocking;
    expect(render().props.className).toBe("app-frame");expect(namedDraftNotices(render())).toEqual([]);
    expect(draftFields().form).toEqual(formAtBoundary);expect(f.old.lock).toHaveBeenCalledOnce();expect(f.old.wipe).not.toHaveBeenCalled();
    expect(f.store.writes).toHaveLength(1);
  }finally{await f.cleanup();}
});

// In-memory sync boundaries. App and ReferenceRefresh run normally. The session,
// network, vault, outbox and accepted-result stores are isolated doubles.
it.each(["during refresh", "before dispatch", "after dispatch"] as const)("Draft operation boundary locks %s without losing the sync outcome", async phase => {
  const entered = resetGate(), finish = resetGate(), locked = resetGate();
  const events: string[] = [];
  const publicDeviceId = crypto.randomUUID(), sessionId = crypto.randomUUID();
  const pack = {
    schemaVersion: 1, mode: "FULL", truncated: false, snapshotVersion: "unit-v1", cursor: "unit-cursor",
    generatedAt: new Date().toISOString(), softStaleAt: new Date(Date.now() + 3600000).toISOString(),
    hardExpiresAt: new Date(Date.now() + 7200000).toISOString(),
    students: [], feeStructures: [], vendors: [], expenseCategories: [], expenseDepartments: [], miscIncomeItems: []
  };
  const requestHash = await referenceHash("unit request");
  const observation = {
    version: 1, responseId: crypto.randomUUID(), userId: "unit-user", deviceId: "unit-device",
    publicDeviceId, sessionId, requestHash, studentCount: 0, snapshotHash: await referenceHash(pack.snapshotVersion),
    contentHash: await referenceHash(referenceJson(pack)), populationHash: await referenceHash("[]")
  };
  const sync = vi.fn(async () => {
    events.push("issued"); entered.resolve(); await finish.promise;
    return { status: 200, body: JSON.stringify({ results: [{ outcome: "ACCEPTED" }] }) };
  });
  const auth = {
    tokens: { sessionId },
    request: async (kind: string) => {
      if (kind === "CONTEXT" && phase === "during refresh") {
        events.push("refresh"); entered.resolve(); await finish.promise;
      }
      if (kind === "CONTEXT") return { status: 200, body: JSON.stringify({
        nativeApiVersion: 1, serverVersion: "0.1.0", minimumSupportedAppVersion: "0.1.0",
        featureAvailability: { crossPlatformApps: true, offlineSync: true }, currentSyncSchemaVersion: 1,
        minimumSupportedSyncSchema: 1, user: { id: observation.userId }, device: { id: observation.deviceId, publicDeviceId }
      }) };
      if (kind === "REFERENCE_PACK") return { status: 200, body: JSON.stringify({ ...pack, observation }), requestHash };
      if (kind !== "SYNC") throw Error("UNEXPECTED_UNIT_REQUEST");
      return sync();
    }
  };
  const row = {
    id: "unit-draft", clientMutationId: "unit-mutation", type: "FEE_PAYMENT", summary: "Synthetic item",
    amountPaise: 123, createdClientAt: pack.generatedAt, updatedAt: pack.generatedAt, state: "DRAFT_SAVED_LOCALLY",
    referenceSnapshotVersion: pack.snapshotVersion, payload: { amount: "1.23" }, baseEntityVersion: null
  };
  let committed: StoredReference | null = null;
  const storage = {
    drafts: {
      list: async () => [row],
      put: async (item: { state: string }) => {
        events.push(item.state);
        if (item.state === "SYNCING" && phase === "before dispatch") { entered.resolve(); await finish.promise; }
      }
    },
    references: { current: async () => null },
    referenceCommit: {
      read: async () => committed,
      commit: async (value: StoredReference, current: () => void) => { current(); committed = value; }
    },
    outbox: { put: async () => { events.push("queued"); }, remove: async () => { events.push("removed"); } },
    acceptedResults: { put: async () => { events.push("recorded"); } }
  };
  let operation: Promise<void> | undefined;
  let cleanup: (() => void) | undefined;
  try {
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const session = {
      auth, storage, initialize: async () => {}, getSecureJson: async () => ({ sessionId, publicDeviceId }),
      deviceId: async () => publicDeviceId, lock: async () => { events.push("locked"); locked.resolve(); }
    };
    h.sessions = [session];
    const login = render();
    cleanup = h.effects[0]();
    await login.props.onUnlock("1".repeat(8));
    operation = find(render(), n => n.type === "button" && n.props.children === "Queue").props.onClick() as Promise<void>;
    await Promise.race([entered.promise, operation.then(() => { throw Error("UNIT_SYNC_BOUNDARY_NOT_REACHED"); })]);
    (document as any).visibilityState = "hidden";
    h.visibility();
    expect(typeof render().props.onUnlock).toBe("function");
    await nextDraftTurn();
    expect(events).not.toContain("locked");
    finish.resolve();
    await Promise.all([operation, locked.promise]);
    expect(sync).toHaveBeenCalledTimes(phase === "after dispatch" ? 1 : 0);
    expect(events).toEqual({
      "during refresh": ["QUEUED", "refresh", "locked"],
      "before dispatch": ["QUEUED", "queued", "SYNCING", "QUEUED", "locked"],
      "after dispatch": ["QUEUED", "queued", "SYNCING", "issued", "SYNCED", "recorded", "removed", "locked"]
    }[phase]);
  } finally {
    finish.resolve(); await operation?.catch(() => undefined);
    cleanup?.(); vi.unstubAllGlobals();
  }
});

it.each([false, true])("Device support placement preserves the action order with remoteConfigured=%s", async remoteConfigured => {
  const f = await draftOperationFixture();
  try {
    selectAppSection("Security");
    const section = resetSection();
    const diagnosticExport = vi.fn();
    const panel = section.type({ ...section.props, remoteConfigured, diagnosticExport });
    const children = panel.props.children.flat(Infinity).filter(Boolean);
    const buttons = children.filter((child: any) => child.type === "button");
    expect(buttons.map((button: any) => button.props.children)).toEqual([
      remoteConfigured ? "Connect through system browser" : "No remote server configured",
      "Refresh encrypted reference data", "Prepare redacted diagnostics", "Reset app data"
    ]);
    expect(buttons.slice(0, 2).map((button: any) => button.props.disabled)).toEqual([!remoteConfigured, !remoteConfigured]);
    expect(buttons[2].props.disabled).toBeFalsy();
    const details = children.filter((child: any) => child.props?.className === "security-list");
    expect(details).toHaveLength(1);
    expect(details[0].props.children).toHaveLength(4);
    expect(children.indexOf(details[0]) < children.indexOf(buttons[0])).toBe(remoteConfigured);
    expect(children.indexOf(details[0]) > children.indexOf(buttons[2])).toBe(!remoteConfigured);
    expect(children.indexOf(details[0])).toBeLessThan(children.indexOf(buttons[3]));
    expect(find(panel, node => node.type === "textarea" || node.props?.id === "reset-confirmation")).toBeUndefined();
    expect(diagnosticExport).not.toHaveBeenCalled();
    expect(f.old.wipe).not.toHaveBeenCalled();
  } finally { await f.cleanup(); }
});


// UNIT/CONTRACT: real App/domain handlers, existing valid synthetic references
// and gated memory storage; no real reference admission, money, SDK or device.
function nativePaiseSave(f: Awaited<ReturnType<typeof draftOperationFixture>>, type: "FEE_PAYMENT" | "EXPENSE_DRAFT" | "MISC_INCOME", amount: string) {
  const pack=f.store.reference;
  let primaryRef="UNIT-001",secondaryRef="",tertiaryRef="";
  if(type==="EXPENSE_DRAFT") {
    primaryRef="unit-paise-vendor";secondaryRef="unit-paise-category";tertiaryRef="unit-paise-department";
    pack.vendors.push({id:primaryRef,name:"Synthetic vendor"});
    pack.expenseCategories.push({id:secondaryRef,name:"Synthetic category"});
    pack.expenseDepartments.push({id:tertiaryRef,name:"Synthetic department"});
  } else if(type==="MISC_INCOME") {
    primaryRef="unit-paise-item";
    if(!pack.miscIncomeItems.some((item:any)=>item.id===primaryRef))pack.miscIncomeItems.push({id:primaryRef,entityVersion:"unit-item-v1",rates:[{id:"unit-paise-rate",academicYear:"2026-27",amount:"2.70",entityVersion:"unit-rate-v1"}]});
  }
  const fields=draftFields();
  fields.setForm({...fields.form,type,primaryRef,secondaryRef,tertiaryRef,academicYear:"2026-27"});
  const input=(id:string)=>find(render(),node=>node.props?.id===id).props;
  input("draft-purpose").onChange({target:{value:"Synthetic paise control"}});
  input("draft-amount").onChange({target:{value:amount}});
  vi.mocked(observeDraftSave).mockClear();
  // Reacquire the real handler after editing; f.save captured the earlier form.
  return find(render(),node=>node.type==="button"&&node.props.children==="Save encrypted draft").props.onClick;
}

it.each(["2.675","0.001"])("Native paise refuses %s with valid fee references before storage",async amount=>{
  const f=await draftOperationFixture();
  try {
    const save=nativePaiseSave(f,"FEE_PAYMENT",amount);
    // A regression accepting the invalid input must fail assertions, not hang.
    f.putDone.resolve();await f.own(save());
    expect(f.store.writes).toEqual([]);expect(f.store.rows).toEqual([]);
    const notice=find(render(),node=>node.props?.id==="native-app-notice");
    expect(notice.props.children[0]).toBe("Enter a valid positive amount.");
    expect(vi.mocked(observeDraftSave).mock.calls).toEqual([["DRAFT_SAVE_ENTERED"],["DRAFT_SAVE_VALIDATION_AMOUNT"]]);
    expect(draftFields().form.amount).toBe(amount);
  }finally{await f.cleanup();}
});

it.each([
  ["FEE_PAYMENT","2.67",267],
  ["EXPENSE_DRAFT","9999999.99",999999999],
] as const)("Native paise stores exact %s decimal %s without local/payload divergence",async(type,amount,paise)=>{
  const f=await draftOperationFixture();
  try {
    const save=nativePaiseSave(f,type,amount);f.putDone.resolve();await f.own(save());
    expect(f.store.writes).toHaveLength(1);expect(f.store.rows).toHaveLength(1);
    const stored=f.store.rows[0];expect(stored.type).toBe(type);expect(stored.amountPaise).toBe(paise);
    expect(Number.isSafeInteger(stored.amountPaise)).toBe(true);
    if(type==="FEE_PAYMENT")expect(stored.payload.amountPaid).toBe("2.67");
    else expect(stored.payload).toMatchObject({grossAmount:"9999999.99",netAmount:"9999999.99",taxAmount:"0.00",deductionAmount:"0.00"});
    expect(f.store.writeOwners).toEqual([f.old]);
  }finally{await f.cleanup();}
});

it("Native paise requires exact misc rate equality and preserves a committed amount on mismatch",async()=>{
  const f=await draftOperationFixture();
  try {
    let save=nativePaiseSave(f,"MISC_INCOME","2.7");f.putDone.resolve();await f.own(save());
    expect(f.store.writes).toHaveLength(1);expect(f.store.rows).toHaveLength(1);
    const stored=f.store.rows[0];expect(stored.amountPaise).toBe(270);
    expect(stored.payload.lines).toEqual([{itemId:"unit-paise-item",expectedRateId:"unit-paise-rate",expectedRateVersion:"unit-rate-v1",quantity:1,discountAmount:"0.00"}]);
    save=nativePaiseSave(f,"MISC_INCOME","2.71");await f.own(save());
    expect(f.store.writes).toHaveLength(1);expect(f.store.rows).toEqual([stored]);
    expect(f.store.rows[0].amountPaise).toBe(270);
    const notice=find(render(),node=>node.props?.id==="native-app-notice");
    expect(notice.props.children[0]).toBe("Use the current configured rate of ₹2.70 for this offline draft.");
    expect(draftFields().form.amount).toBe("2.71");
  }finally{await f.cleanup();}
});

function appLaunchPage(address: string, bridge?: unknown) {
  const page: { location: URL; __TAURI_INTERNALS__?: unknown } = { location: new URL(address) };
  if (bridge !== undefined) page.__TAURI_INTERNALS__ = bridge;
  vi.stubGlobal("window", page);
  vi.mocked(isNativeRuntime).mockImplementation(() => "__TAURI_INTERNALS__" in page);
  return page;
}

function restoreLaunchPage() {
  vi.mocked(isNativeRuntime).mockReset();
  vi.unstubAllGlobals();
}

function requireBlockedLaunch() {
  const screen = render();
  expect(screen.type).toBe("main");
  expect(screen.props.className).toBe("lock-screen");
  expect(find(screen, node => node.props?.role === "alert")?.props.children).toContain("could not start securely");
  expect(find(screen, node => node.props?.className === "app-frame" || node.props?.onUnlock ||
    node.type === "input" || node.type === "button" || node.props?.className === "draft-row")).toBeUndefined();
  expect(h.states[h.kinds.indexOf("drafts")]).toEqual([]);
}

for (const address of ["tauri://localhost/", "http://tauri.localhost/", "https://tauri.localhost/"]) {
  it("Packaged launch blocks missing native support on " + address, () => {
    try {
      const page = appLaunchPage(address);
      requireBlockedLaunch();
      expect(h.effects[0]()).toBeUndefined();
      page.__TAURI_INTERNALS__ = { invoke: vi.fn() };
      requireBlockedLaunch();
    } finally { restoreLaunchPage(); }
  });
}

it("Packaged launch rejects a malformed bridge before showing the PIN", () => {
  try {
    appLaunchPage("tauri://localhost/", { invoke: "unavailable" });
    requireBlockedLaunch();
  } finally { restoreLaunchPage(); }
});

it("Packaged launch refuses a bridge whose access throws", () => {
  try {
    const page = appLaunchPage("https://tauri.localhost/");
    Object.defineProperty(page, "__TAURI_INTERNALS__", { get: () => { throw Error("synthetic bridge error"); } });
    requireBlockedLaunch();
  } finally { restoreLaunchPage(); }
});

it("Packaged launch retains ordinary lock and restores only session drafts", async () => {
  try {
    const invoke = vi.fn();
    appLaunchPage("tauri://localhost/", { invoke });
    const locked = render();
    expect(typeof locked.props.onUnlock).toBe("function");
    expect(h.states[h.kinds.indexOf("drafts")]).toEqual([]);
    const session = { initialize: vi.fn(async () => {}), getSecureJson: async () => null, deviceId: async () => "unit" };
    h.sessions = [session];
    await locked.props.onUnlock("1".repeat(8));
    expect(session.initialize).toHaveBeenCalledOnce();
    expect(render().props.className).toBe("app-frame");
    expect(h.states[h.kinds.indexOf("drafts")]).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  } finally { restoreLaunchPage(); }
});

it("Packaged launch refuses a stale unlock callback after bridge loss", async () => {
  try {
    const page = appLaunchPage("http://tauri.localhost/", { invoke: vi.fn() });
    const locked = render();
    const open = vi.fn();
    h.sessions = [{ initialize: open }];
    delete page.__TAURI_INTERNALS__;
    await expect(locked.props.onUnlock("1".repeat(8))).rejects.toThrow("could not start securely");
    expect(open).not.toHaveBeenCalled();
    expect(h.sessions).toHaveLength(1);
    requireBlockedLaunch();
  } finally { restoreLaunchPage(); }
});

it("Packaged launch discards an opened session when native support disappears during restoration", async () => {
  try {
    const page = appLaunchPage("https://tauri.localhost/", { invoke: vi.fn() });
    const lock = vi.fn(async () => {});
    h.sessions = [{ lock, initialize: async () => { delete page.__TAURI_INTERNALS__; },
      getSecureJson: async () => null, deviceId: async () => "unit" }];
    const locked = render();
    await expect(locked.props.onUnlock("1".repeat(8))).rejects.toThrow("VAULT_UNLOCK_CANCELLED");
    expect(lock).toHaveBeenCalledOnce();
    requireBlockedLaunch();
  } finally { restoreLaunchPage(); }
});

it("Packaged launch preserves browser preview on the Vite origin", () => {
  try {
    appLaunchPage("http://127.0.0.1:1420/");
    const workspace = render();
    expect(workspace.props.className).toBe("app-frame");
    const drafts = h.states[h.kinds.indexOf("drafts")];
    expect(drafts).toHaveLength(3);
    expect(drafts.map((item: { id: string }) => item.id)).toEqual(["preview-1", "preview-2", "preview-3"]);
  } finally { restoreLaunchPage(); }
});
