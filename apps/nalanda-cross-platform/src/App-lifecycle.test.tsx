import {it,expect,vi,beforeEach} from "vitest";
// UNIT_OR_CONTRACT: real App closures; React scheduling, DOM and vault IO doubled.
const h=vi.hoisted(()=>({states:[] as any[],refs:[] as any[],effects:[] as any[],s:0,r:0,e:0,visibility:()=>{},sessions:[] as any[]}));
vi.mock("react",async original=>({...await original<typeof import("react")>(),useState:(initial:any)=>{const i=h.s++;if(!(i in h.states))h.states[i]=typeof initial==="function"?initial():initial;return [h.states[i],(v:any)=>{h.states[i]=typeof v==="function"?v(h.states[i]):v;}];},useRef:(initial:any)=>{const i=h.r++;return h.refs[i]??(h.refs[i]={current:initial});},useMemo:(f:any)=>f(),useEffect:(f:any)=>{h.effects[h.e++]=f;}}));
vi.mock("./native",()=>({exportDiagnostics:async()=>{},isNativeRuntime:()=>true,VaultSession:{unlock:async()=>h.sessions.shift()},resetLocalCache:async()=>{},recordDiagnostic:async()=>{}}));
vi.mock("./auth",()=>({APP_VERSION:"0.1.0",invalidateNativeCredentialWork:async()=>{},nativeCredentialGeneration:()=>0}));
vi.mock("./offline-adapter",()=>({NativeOfflineStorageAdapter:class{drafts={list:async()=>[]};references={current:async()=>null};referenceCommit={read:async()=>null};}}));
import {App} from "./App";
function render(){h.s=h.r=h.e=0;const tree=App();h.effects[1]();return tree;}
function find(tree:any,predicate:(x:any)=>boolean):any{if(!tree||typeof tree!=="object")return; if(predicate(tree))return tree;for(const child of [tree.props?.children].flat(Infinity)){const found=find(child,predicate);if(found)return found;}}
beforeEach(()=>{h.states=[];h.refs=[];h.effects=[];h.sessions=[];vi.stubGlobal("navigator",{onLine:true});vi.stubGlobal("document",{visibilityState:"visible",addEventListener:(_n:string,f:any)=>{h.visibility=f;},removeEventListener:()=>{}});});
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
    await expect(render().props.onUnlock("2".repeat(8))).rejects.toBe(failure);
    expect(h.sessions).toHaveLength(1);
    expect(find(render(), node => node.props?.id === "draft-purpose")).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});
