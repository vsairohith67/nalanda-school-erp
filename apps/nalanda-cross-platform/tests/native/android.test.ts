import { expect, it } from "vitest";
import { Android, appId, center, control, nodes } from "./android";
import { androidState } from "./diagnostics";
// SOURCE_ONLY: XML/transport boundary tests, never emulator evidence.
it("selects only the intended package's unique enabled action and real bounds", () => {
  const t = nodes(`<hierarchy><node package="${appId}" text="Unlock app" clickable="true" enabled="true" bounds="[20,30][100,70]"/><node package="other.app" text="Unlock app" clickable="true" enabled="true" bounds="[0,0][1,1]"/></hierarchy>`);
  expect(center(control(t, "Unlock app"))).toEqual(["60", "50"]);
  expect(() => control([...t, t[0]], "Unlock app")).toThrow("ANDROID_CONTROL_NOT_UNIQUE");
  expect(() => control([{ ...t[0], enabled: "false" }], "Unlock app")).toThrow("ANDROID_CONTROL_DISABLED");
  expect(() => center({bounds:"[0,0][0,1]"})).toThrow("ANDROID_CONTROL_NOT_VISIBLE");
});
it("refuses absent/stale hierarchy and decodes accessible labels", () => {
  expect(() => nodes("old plain output")).toThrow("ANDROID_ACCESSIBILITY_TREE_INVALID");
  expect(nodes('<hierarchy><node text="Security &amp; device"/></hierarchy>')[0].text).toBe("Security & device");
});

// UNIT_OR_CONTRACT: static accessibility fixtures only; never a device verdict.
const staticNode = (text: string, extra: Record<string, string> = {}) => ({package: appId, class: "android.widget.TextView", text, ...extra});
const heading = staticNode("Recent drafts");
const queueCases: [string, Record<string, string>[], "UNKNOWN"|"ZERO"|"NONZERO"|"AMBIGUOUS"][] = [
  ["zero text", [heading, staticNode("0 items")], "ZERO"],
  ["zero description", [heading, staticNode("", {class: "android.view.View", "content-desc": "0 items"})], "ZERO"],
  ["duplicate text and description", [heading, staticNode("0 items", {"content-desc": "0 items"})], "ZERO"],
  ...["1", "10", "20", "100"].map(count => [count + " items", [heading, staticNode(count + " items")], "NONZERO"] as [string, Record<string, string>[], "NONZERO"]),
  ["embedded zero", [heading, staticNode("draft 0 items archived")], "UNKNOWN"],
  ["leading zero", [heading, staticNode("00 items")], "UNKNOWN"],
  ["private prefix", [heading, staticNode("fixture-private 0 items")], "UNKNOWN"],
  ["editable zero", [heading, staticNode("0 items", {editable: "true"})], "UNKNOWN"],
  ["input zero", [heading, staticNode("0 items", {class: "android.widget.EditText"})], "UNKNOWN"],
  ["password zero", [heading, staticNode("0 items", {password: "true"})], "UNKNOWN"],
  ["foreign zero", [heading, staticNode("0 items", {package: "foreign.app"})], "UNKNOWN"],
  ["foreign heading", [staticNode("Recent drafts", {package: "foreign.app"}), staticNode("0 items")], "UNKNOWN"],
  ["editable heading", [staticNode("Recent drafts", {editable: "true"}), staticNode("0 items")], "UNKNOWN"],
  ["absent heading", [staticNode("0 items")], "UNKNOWN"],
  ["split labels", [heading, staticNode("0"), staticNode(" items")], "UNKNOWN"],
  ["conflicting counts", [heading, staticNode("0 items"), staticNode("10 items")], "AMBIGUOUS"],
  ["conflicting same-node labels", [heading, staticNode("0 items", {"content-desc": "20 items"})], "AMBIGUOUS"],
];
it.each(queueCases)("accepts the empty queue only from a complete scoped zero counter: %s", (_name, tree, category) => {
  const adapter = new Android("fixture-only-adb", "emulator-5580", ".");
  expect(adapter.has(tree, "0 items")).toBe(category === "ZERO");
  const projected = androidState(tree);
  expect(projected.queueCount).toBe(category);
  expect(projected.states.EMPTY_QUEUE).toBe(category === "ZERO");
  expect(JSON.stringify(projected)).not.toContain("fixture-private");
});

// UNIT_OR_CONTRACT: actual adapter methods over finite XML transport fixtures only.
const fieldContracts = [
  {kind: "DRAFT_PURPOSE", label: "Student, vendor or purpose", combined: "Student, vendor or purpose e.g. April fee · NPS-1042", placeholder: "e.g. April fee · NPS-1042"},
  {kind: "DRAFT_AMOUNT", label: "Amount (₹)", combined: "Amount (₹) 0.00", placeholder: "0.00"},
  {kind: "RESET_CONFIRMATION", label: "Type ERASE LOCAL DRAFTS", combined: null, placeholder: null},
] as const;
const privateFieldValue = "fixture-private-typed-value";
const fieldNode = (extra: Record<string,string> = {}) => ({package: appId, class: "android.widget.EditText", password: "false", text: privateFieldValue, bounds: "[10,10][30,30]", ...extra});
function fieldAdapter(tree: Record<string,string>[]) {
  const adapter=new Android("fixture-only-adb","emulator-5580",".");const calls:string[][]=[];
  const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;");
  const xml="<hierarchy>"+tree.map(node=>"<node "+Object.entries(node).map(([key,value])=>key+'="'+escape(value)+'"').join(" ")+"/>").join("")+"</hierarchy>";
  adapter.captureTreeUsing(async()=>xml, async()=>"INTERACTIVE_IME" as const);
  adapter.run=async args=>{calls.push(args);return "";};
  return {adapter,calls};
}
for(const contract of fieldContracts) {
  for(const property of ["content-desc","hint"] as const)it("targets exactly one semantic "+contract.kind+" using "+property+" while ignoring its private value",async()=>{
    const {adapter,calls}=fieldAdapter([fieldNode({[property]:contract.label})]);
    await adapter.input("Synthetic purpose",false,contract.label);
    expect(calls.filter(args=>args[1]==="input").map(args=>args.slice(2))).toEqual([["tap","20","20"],["text","Synthetic%spurpose"],["keyevent","KEYCODE_BACK"]]);
    const projected=androidState([fieldNode({[property]:contract.label})]);expect(projected.inputMatches[contract.kind]).toMatchObject({matches:1,category:"ONE",conflicts:0});expect(JSON.stringify(projected)).not.toContain(privateFieldValue);
  });
  if(contract.combined!==null)it("accepts only the complete source-defined hint representation for "+contract.kind,async()=>{
    const {adapter}=fieldAdapter([fieldNode({hint:contract.combined!})]);await adapter.input("Synthetic purpose",false,contract.label);
  });
  const cases:[string,Record<string,string>[],string][]=[
    ["absent",[],"NONE"],
    ["duplicate",[fieldNode({hint:contract.label}),fieldNode({hint:contract.label})],"MULTIPLE"],
    ["foreign",[fieldNode({hint:contract.label,package:"foreign.app"})],"NONE"],
    ["wrong class",[fieldNode({hint:contract.label,class:"android.widget.TextView"})],"NONE"],
    ["password",[fieldNode({hint:contract.label,password:"true"})],"NONE"],
    ["typed value spoof",[fieldNode({text:contract.label})],"NONE"],
    ["private prefix",[fieldNode({hint:privateFieldValue+" "+contract.label})],"NONE"],
    ["partial label",[fieldNode({hint:contract.label.slice(0,-1)})],"NONE"],
    ["conflicting identities",[fieldNode({hint:contract.label,"content-desc":fieldContracts.find(other=>other.kind!==contract.kind)!.label})],"CONFLICT"],
    ["other field placeholder hint conflicts",[fieldNode({"content-desc":contract.label,hint:fieldContracts.find(other=>other.kind!==contract.kind && other.placeholder!==null)!.placeholder!})],"CONFLICT"],
    ["other field placeholder description conflicts",[fieldNode({hint:contract.label,"content-desc":fieldContracts.find(other=>other.kind!==contract.kind && other.placeholder!==null)!.placeholder!})],"CONFLICT"],
    ["conflict cannot hide behind another candidate",[fieldNode({hint:contract.label}),fieldNode({hint:contract.label,"content-desc":fieldContracts.find(other=>other.kind!==contract.kind)!.label})],"CONFLICT"],
  ];
  if(contract.placeholder!==null)cases.push(["legacy placeholder only",[fieldNode({hint:contract.placeholder})],"NONE"]);
  it.each(cases)("refuses "+contract.kind+" %s without guessing or sending input",async(_name,tree,category)=>{
    const {adapter,calls}=fieldAdapter(tree);let diagnostic;try{await adapter.input("Synthetic purpose",false,contract.label);}catch(error){diagnostic=adapter.failure(error);}
    expect(diagnostic).toMatchObject({predicate:contract.kind+"_FIELD_UNIQUE",cause:"ANDROID_INPUT_NOT_UNIQUE"});expect(calls.some(args=>args[1]==="input")).toBe(false);
    const projected=androidState(tree);expect(projected.inputMatches[contract.kind].category).toBe(category);expect(JSON.stringify(projected)).not.toContain(privateFieldValue);
  });
}
it("defaults reset to its explicit semantic label and refuses arbitrary selectors before acquisition",async()=>{
 const {adapter}=fieldAdapter([fieldNode({hint:"Type ERASE LOCAL DRAFTS"})]);await adapter.input("ERASE LOCAL DRAFTS");
 const refused=fieldAdapter([fieldNode({hint:privateFieldValue})]);await expect(refused.adapter.input("Synthetic purpose",false,privateFieldValue as any)).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(refused.calls).toEqual([]);
});
it.each(["duplicate","foreign","wrong class"])("keeps PIN field package/class/password uniqueness for %s",async condition=>{
 const pin=fieldNode({password:"true",text:"12345678"});const tree=condition==="duplicate"?[pin,pin]:[{...pin,...(condition==="foreign"?{package:"foreign.app"}:{class:"android.widget.TextView"})}];const {adapter,calls}=fieldAdapter(tree);
 await expect(adapter.input("12345678",true,undefined,"B_SHORT")).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(calls.some(args=>args[1]==="input")).toBe(false);expect(JSON.stringify(androidState(tree))).not.toContain("12345678");
});

// API35 AOSP dump omits hint; these counts diagnose channels, NEVER select text.
it("observes missing hint channels and source-known text resemblance without accepting typed identity",async()=>{
 const tree=[fieldNode({text:"Student, vendor or purpose","content-desc":""})];const projected=androidState(tree);
 expect(projected.inputChannels).toEqual({fields:1,text:{attributes:1,nonempty:1},description:{attributes:1,nonempty:0},hint:{attributes:0,nonempty:0},resourceId:{attributes:0,nonempty:0}});
 expect(projected.inputMatches.DRAFT_PURPOSE).toMatchObject({matches:0,category:"NONE",textResemblance:1});
 const {adapter,calls}=fieldAdapter(tree);await expect(adapter.input("Synthetic purpose",false,"Student, vendor or purpose")).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(calls.some(args=>args[1]==="input")).toBe(false);
});
it("keeps private unknown text out of resemblance and every projected value",()=>{
 const projected=androidState([fieldNode({text:privateFieldValue,hint:privateFieldValue,"content-desc":privateFieldValue})]);
 for(const row of Object.values(projected.inputMatches))expect(row).toMatchObject({matches:0,textResemblance:0});expect(JSON.stringify(projected)).not.toContain(privateFieldValue);
});
it("excludes password and foreign fields before reading channel values",()=>{
 const password=fieldNode({password:"true"}),foreign=fieldNode({package:"foreign.app"});for(const node of [password,foreign])for(const key of ["text","hint","content-desc","resource-id"])Object.defineProperty(node,key,{get:()=>{throw Error("PRIVATE_FIELD_READ");},enumerable:true});
 expect(androidState([password,foreign]).inputChannels).toEqual({fields:0,text:{attributes:0,nonempty:0},description:{attributes:0,nonempty:0},hint:{attributes:0,nonempty:0},resourceId:{attributes:0,nonempty:0}});
});
it("bounds all channel and source-resemblance counts without exposing field text",()=>{
 const projected=androidState(Array.from({length:1002},()=>fieldNode({text:"0.00"})));expect(projected.inputChannels.fields).toBe(1000);expect(projected.inputChannels.text).toEqual({attributes:1000,nonempty:1000});expect(projected.inputMatches.DRAFT_AMOUNT.textResemblance).toBe(1000);expect(projected.inputMatches.DRAFT_AMOUNT.matches).toBe(0);
});

// UNIT_OR_CONTRACT: resource ids are genuine product HTML ids, not entered values.
const idContracts=fieldContracts.map(field=>({...field,id:{DRAFT_PURPOSE:"draft-purpose",DRAFT_AMOUNT:"draft-amount",RESET_CONFIRMATION:"reset-confirmation"}[field.kind]}));
const blankNativeField=(id:string,extra:Record<string,string>={})=>fieldNode({text:"","content-desc":"","resource-id":id,...extra});
it("targets the actual blank two-field native shape by exact purpose and amount ids",async()=>{
 const tree=[blankNativeField("draft-purpose"),blankNativeField("draft-amount",{bounds:"[40,10][60,30]"})],{adapter,calls}=fieldAdapter(tree);
 await adapter.input("Synthetic purpose",false,"Student, vendor or purpose");await adapter.input("1.00",false,"Amount (₹)");
 expect(calls.filter(args=>args[1]==="input").map(args=>args.slice(2))).toEqual([["tap","20","20"],["text","Synthetic%spurpose"],["keyevent","KEYCODE_BACK"],["tap","50","20"],["text","1.00"],["keyevent","KEYCODE_BACK"]]);
 const projected=androidState(tree);expect(projected.inputChannels).toEqual({fields:2,text:{attributes:2,nonempty:0},description:{attributes:2,nonempty:0},hint:{attributes:0,nonempty:0},resourceId:{attributes:2,nonempty:2}});for(const kind of ["DRAFT_PURPOSE","DRAFT_AMOUNT"])expect(projected.inputMatches[kind]).toMatchObject({matches:1,category:"ONE",resourceIdMatches:1,textResemblance:0});
});
it("uses the genuine reset confirmation id while preserving its default semantic field contract",async()=>{
 const {adapter,calls}=fieldAdapter([blankNativeField("reset-confirmation")]);await adapter.input("ERASE LOCAL DRAFTS");expect(calls.find(args=>args[2]==="text")?.[3]).toBe("ERASE%sLOCAL%sDRAFTS");
});
it.each(["draft-purpose-extra","prefix-draft-purpose","DRAFT-PURPOSE"," draft-purpose","draft-purpose ","com.nalandaps.erp:id/draft-purpose","draft-purpose draft-amount",privateFieldValue])("refuses unknown or lookalike resource ids",async id=>{
 const tree=[blankNativeField(id)],{adapter,calls}=fieldAdapter(tree);let failure;try{await adapter.input("Synthetic purpose",false,"Student, vendor or purpose");}catch(error){failure=adapter.failure(error);}expect(failure).toMatchObject({predicate:"DRAFT_PURPOSE_FIELD_UNIQUE",cause:"ANDROID_INPUT_NOT_UNIQUE"});expect(calls.some(args=>args[1]==="input")).toBe(false);const projected=androidState(tree);expect(projected.inputMatches.DRAFT_PURPOSE).toMatchObject({matches:0,category:"NONE",resourceIdMatches:0});expect(JSON.stringify(projected)).not.toContain(privateFieldValue);
});
it.each(["duplicate","foreign","password","wrong class","zero bounds"])("preserves native field guards for exact ids: %s",async condition=>{
 const first=blankNativeField("draft-purpose"),tree=condition==="duplicate"?[first,first]:[{...first,...(condition==="foreign"?{package:"foreign.app"}:condition==="password"?{password:"true"}:condition==="wrong class"?{class:"android.widget.TextView"}:{bounds:"[0,0][0,1]"})}],{adapter,calls}=fieldAdapter(tree);let failure;try{await adapter.input("Synthetic purpose",false,"Student, vendor or purpose");}catch(error){failure=adapter.failure(error);}expect(failure).toMatchObject({predicate:condition==="zero bounds"?"DRAFT_PURPOSE_FIELD_BOUNDS":"DRAFT_PURPOSE_FIELD_UNIQUE",cause:condition==="zero bounds"?"ANDROID_CONTROL_NOT_VISIBLE":"ANDROID_INPUT_NOT_UNIQUE"});expect(calls.some(args=>args[1]==="input")).toBe(false);
});
for(const field of idContracts){
 const other=idContracts.find(candidate=>candidate.kind!==field.kind && candidate.placeholder!==null)!;
 const conflicts:[string,Record<string,string>][]=[
  ["other name in description",{"content-desc":other.label}],
  ["other name in hint",{hint:other.label}],
  ["other combined hint",{hint:other.combined!}],
  ["other legacy placeholder description",{"content-desc":other.placeholder!}],
  ["other legacy placeholder hint",{hint:other.placeholder!}],
 ];
 it.each(conflicts)("refuses "+field.kind+" id conflicting with %s",async(_name,attributes)=>{
  const tree=[blankNativeField(field.id,attributes)],{adapter,calls}=fieldAdapter(tree);await expect(adapter.input("Synthetic purpose",false,field.label)).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(calls.some(args=>args[1]==="input")).toBe(false);expect(androidState(tree).inputMatches[field.kind]).toMatchObject({matches:0,category:"CONFLICT",conflicts:1,resourceIdMatches:1});
 });
 it("keeps consistent "+field.kind+" id and semantic names as one identity",async()=>{const {adapter}=fieldAdapter([blankNativeField(field.id,{hint:field.label})]);await adapter.input("Synthetic purpose",false,field.label);});
}
it("does not let typed names or ids spoof a different genuine resource id",async()=>{
 const tree=[blankNativeField("draft-purpose",{text:"Amount (₹)"})],correct=fieldAdapter(tree);await correct.adapter.input("Synthetic purpose",false,"Student, vendor or purpose");
 const wrong=fieldAdapter(tree);await expect(wrong.adapter.input("1.00",false,"Amount (₹)")).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(wrong.calls.some(args=>args[1]==="input")).toBe(false);
 const typedId=fieldAdapter([fieldNode({text:"draft-amount"})]);await expect(typedId.adapter.input("1.00",false,"Amount (₹)")).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(typedId.calls.some(args=>args[1]==="input")).toBe(false);
});
it("does not hide an id-name conflict behind another valid matching id",async()=>{
 const {adapter,calls}=fieldAdapter([blankNativeField("draft-purpose"),blankNativeField("draft-purpose",{hint:"Amount (₹)"})]);await expect(adapter.input("Synthetic purpose",false,"Student, vendor or purpose")).rejects.toThrow("ANDROID_FINITE_PREDICATE_FAILED");expect(calls.some(args=>args[1]==="input")).toBe(false);
});
it("bounds known id counts and withholds private unknown ids from all projection fields",()=>{
 const known=androidState(Array.from({length:1002},()=>blankNativeField("draft-purpose")));expect(known.inputChannels.resourceId).toEqual({attributes:1000,nonempty:1000});expect(known.inputMatches.DRAFT_PURPOSE).toMatchObject({matches:1000,category:"MULTIPLE",resourceIdMatches:1000});
 const unknown=androidState([blankNativeField(privateFieldValue)]);expect(unknown.inputMatches.DRAFT_PURPOSE.resourceIdMatches).toBe(0);expect(JSON.stringify(unknown)).not.toContain(privateFieldValue);
});
