import {beforeEach,expect,it,vi} from "vitest";
import path from "node:path";

// Only the real loader's I/O boundary is replaced. No directory, private input,
// authorization, key, Git command, bootstrap or producer is created/executed.
const boundary=vi.hoisted(()=>({calls:[] as string[],publicFile:"",registration:""}));
vi.mock("node:fs",async importOriginal=>{
 const actual=await importOriginal<typeof import("node:fs")>();
 return {...actual,
  existsSync:(file:unknown)=>{boundary.calls.push("PUBLIC_EXISTS");if(file!==boundary.publicFile)throw Error("UNEXPECTED_PUBLIC_PATH");return true;},
  readFileSync:(file:unknown)=>{boundary.calls.push("PUBLIC_REGISTRATION_READ");if(file!==boundary.publicFile)throw Error("PRIVATE_READ_FORBIDDEN");return Buffer.from(boundary.registration);},
  lstatSync:()=>{boundary.calls.push("PRIVATE_STAT");throw Error("PRIVATE_CUSTODY_ACCESS_FORBIDDEN");},
  openSync:()=>{boundary.calls.push("PRIVATE_OPEN");throw Error("PRIVATE_CUSTODY_ACCESS_FORBIDDEN");}
 };
});
vi.mock("node:child_process",async importOriginal=>{
 const actual=await importOriginal<typeof import("node:child_process")>();
 return {...actual,execFileSync:()=>{boundary.calls.push("GIT_OR_BOOTSTRAP_PROCESS");throw Error("PROCESS_FORBIDDEN");}};
});
import {loadProductionInputPolicy,nativeProductionRegistration} from "../scripts/portable/product-trust-policy";
const workspace=path.resolve("TEST-ONLY-NEVER-CREATED-REGISTRATION-LOADER");
beforeEach(()=>{
 boundary.calls.length=0;
 const native=nativeProductionRegistration(process.arch);
 boundary.publicFile=path.join(workspace,native.relative);
 boundary.registration=JSON.stringify({contract:"NALANDA_BUILD_AUTHORITY_V1",architecture:native.architecture,custodyDirectory:path.join(workspace,"PRIVATE-CUSTODY-NEVER-ACCESSED")});
});
it.each(["BUILD_SCAN_ONLY_NOT_ADMITTED","ACQUIRE_DEPENDENCIES_ONLY"] as const)("loader refuses matching-architecture V1 before custody, Git or bootstrap for %s",operation=>{
 expect(()=>loadProductionInputPolicy(workspace,operation)).toThrow("PRODUCTION_REGISTRATION_INVALID");
 expect(boundary.calls).toEqual(["PUBLIC_EXISTS","PUBLIC_REGISTRATION_READ"]);
});
