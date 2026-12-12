import {beforeEach,expect,it,vi} from "vitest";
import path from "node:path";
import {createHash} from "node:crypto";
import {evidenceReader} from "../scripts/portable/product-build-scan";
import {registeredPrebuildBundle} from "../scripts/portable/product-trust-policy";

// No authority, key or filesystem fixture. Exercise only the byte reader.
// Every filesystem input is synthetic and every access outside the fixture fails.
const testIO=vi.hoisted(()=>({
 paths:new Map<string,{dir:boolean;uid?:number;mode:number;ino:number;dev:number;nlink:number;linked:boolean;bytes:Buffer;redirect?:string;reportedSize?:number}>(),
 touched:[] as string[],reads:[] as string[],mutate:""
}));
vi.mock("node:fs",async original=>{
 const fs=await original<typeof import("node:fs")>();
 function entry(p:string) {
  testIO.touched.push(p);
  const file=testIO.paths.get(p);
  if(!file)throw Error("FIXTURE_PATH_ABSENT");
  return file;
 }
 const realpathSync=Object.assign((p:string)=>entry(p).redirect??p,{native:(p:string)=>entry(p).redirect??p});
 return {...fs,realpathSync,
  lstatSync:(p:string)=>{
   const item=entry(p);
   return {...item,isDirectory:()=>item.dir,isFile:()=>!item.dir,isSymbolicLink:()=>item.linked,
    size:item.reportedSize??item.bytes.length,mtimeMs:11,ctimeMs:12};
  },
  readFileSync:(p:string)=>{
   const file=entry(p);testIO.reads.push(p);
   if(testIO.mutate)entry(testIO.mutate).ino++;
   return Buffer.from(file.bytes);
  }
 };
});
const workspace=path.resolve("SYNTHETIC-CHECKOUT");
const custody=path.resolve("SYNTHETIC-EXTERNAL-CUSTODY");
const grant="a".repeat(64),blob=createHash("sha256").update("fixture-blob").digest("hex");
const root=path.join(custody,"inputs-"+grant);
const directory=path.join(root,"blobs"),metadata=path.join(root,"envelope.json"),payload=path.join(directory,blob);
beforeEach(()=>{
 testIO.paths.clear();testIO.touched=[];testIO.reads=[];testIO.mutate="";
 for(const [index,p] of [custody,root,directory,metadata,payload].entries()){
  const dir=index<3;
  testIO.paths.set(p,{dir,mode:dir?0o700:0o600,uid:process.getuid?.(),ino:index+1,dev:1,nlink:dir?2:1,linked:false,bytes:Buffer.from(dir?"":p===metadata?"fixture-envelope":"fixture-blob")});
 }
});
const open=()=>registeredPrebuildBundle(workspace,custody,grant);
it("reads only the authorization-specific envelope and blob outside the checkout",()=>{
 const bundle=open();
 expect(bundle.envelope.toString()).toBe("fixture-envelope");expect(bundle.reader(blob).toString()).toBe("fixture-blob");
 expect(testIO.reads).toEqual([metadata,payload]);
 expect(testIO.touched.every(p=>p===custody||p.startsWith(custody+path.sep))).toBe(true);
});
it.each([workspace,path.join(workspace,"private-prebuild-evidence"),path.join(workspace,".git","authority"),"relative",custody+path.sep+".."+path.sep+"alias"])("refuses non-external or noncanonical custody before any read: %s",p=>{
 expect(()=>registeredPrebuildBundle(workspace,p,grant)).toThrow("PRODUCT_INPUT_CHECKOUT_OVERLAP");
 expect(testIO.touched).toEqual([]);
});
it("rejects a bundle containing the checkout",()=>{
 expect(()=>registeredPrebuildBundle(path.join(root,"checkout"),custody,grant)).toThrow("PRODUCT_INPUT_CHECKOUT_OVERLAP");
 expect(testIO.touched).toEqual([]);
});
it("does not use a different grant's bundle or fall back to the checkout",()=>{
 expect(()=>registeredPrebuildBundle(workspace,custody,"f".repeat(64))).toThrow("FIXTURE_PATH_ABSENT");
 expect(testIO.reads).toEqual([]);
 expect(testIO.touched.every(p=>p===custody||p===path.join(custody,"inputs-"+"f".repeat(64)))).toBe(true);
});
it("rejects malformed authorization and blob identities before reading them",()=>{
 expect(()=>registeredPrebuildBundle(workspace,custody,"../"+grant)).toThrow("PRODUCT_INPUT_AUTHORIZATION_DIGEST");
 expect(testIO.touched).toEqual([]);
 const bundle=open();
 for(const p of ["",blob.toUpperCase(),"../"+blob,"a".repeat(63)])expect(()=>bundle.reader(p)).toThrow("PRODUCT_BLOB_NAME");
 expect(testIO.reads).toEqual([metadata]);
});
it.each(["outside","directory-mode","wrong-owner","symlink","hardlink","too-large","replaced-file","replaced-root"])("refuses invalid input custody: %s",mode=>{
 const item=testIO.paths.get(payload)!;
 const bundle=open();
 switch(mode){
  case "outside": item.redirect=path.join(workspace,blob);break;
  case "directory-mode":testIO.paths.get(directory)!.mode=0o755;break;
  case "wrong-owner":item.uid=(process.getuid?.()??0)+1;break;
  case "symlink":item.linked=true;break;
  case "hardlink":item.nlink=2;break;
  case "too-large":item.reportedSize=1024*1024*1024+1;break;
  case "replaced-file":testIO.mutate=payload;break;
  case "replaced-root":testIO.mutate=root;break;
 }
 expect(()=>bundle.reader(blob)).toThrow(/PRODUCTION_CUSTODY_(?:PATH_UNSAFE|BOUND|CHANGED)/);
});
it("refuses the oversized envelope before reading bytes",()=>{
 testIO.paths.get(metadata)!.reportedSize=12*1024*1024+1;
 expect(open).toThrow("PRODUCTION_CUSTODY_BOUND");
 expect(testIO.reads).toEqual([]);
});

it.each(["prebuild","acquired"])("rechecks the digest on every %s blob read",source=>{
 const read=source==="prebuild"?open().reader:evidenceReader(directory);
 expect(read(blob).toString()).toBe("fixture-blob");
 testIO.paths.get(payload)!.bytes=Buffer.from("updated-blob");
 expect(()=>read(blob)).toThrow("PRODUCT_BLOB_CONTENT_CHANGED");
});
