import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, renameSync, lstatSync } from "node:fs";
import {EventEmitter} from "node:events";
import {PassThrough} from "node:stream";
import {createHash} from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import {prepareWindowsSodium,sodiumArchiveDownload,withPreparedWindowsSodium,minimumCompilerExitCode,type SodiumResponse} from "../scripts/portable/native-minimum-compile.mjs";

const root = path.resolve(".");
const source = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("SOURCE_ONLY pinned Windows libsodium acquisition; no compiler or signature acceptance",()=>{
 const archive="libsodium-1.0.22-stable-msvc.zip",lock=()=>source("apps/nalanda-cross-platform/src-tauri/Cargo.lock");
 const bytes=Buffer.from("invented archive control; not a signed library");
 function requestControl(kind:string,calls:unknown[],length?:number) {
  return (url:string,options:unknown,callback:(incoming:SodiumResponse)=>void)=>{
   calls.push({url,options});const child=new EventEmitter() as EventEmitter&{end:()=>void;destroy:()=>void};child.destroy=vi.fn();
   child.end=()=>queueMicrotask(()=>{
    if(kind==="DNS"){child.emit("error",Error("invented private DNS detail"));return;}
    if(kind==="TIMEOUT")return;
    const incoming=new PassThrough() as PassThrough&{statusCode:number;headers:Record<string,string>};incoming.statusCode=kind==="REDIRECT"?302:200;
    incoming.headers=kind==="SIZE"?{"content-length":"50331649"}:kind==="TRUNCATED"?{"content-length":String(bytes.length+1)}:kind==="HEADER"?{"content-length":String(length)}:{};
    callback(incoming);if(!incoming.destroyed)incoming.end(kind==="EMPTY"?Buffer.alloc(0):bytes);
   });return child;
  };
 }
 it("acquires exactly one HTTPS response with finite digest and exclusive owned output",async()=>{
  const directory=mkdtempSync(path.join(tmpdir(),"nps-sodium-transport-control-")),file=path.join(directory,archive),calls:unknown[]=[];
  try{
   const result=await sodiumArchiveDownload(archive,file,requestControl("PASS",calls));
   expect(result).toEqual({name:archive,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});expect(readFileSync(file)).toEqual(bytes);
   expect(calls).toEqual([{url:`https://download.libsodium.org/libsodium/releases/${archive}`,options:{method:"GET",agent:false,headers:{Accept:"application/octet-stream"}}}]);
   await expect(sodiumArchiveDownload(archive,file,requestControl("PASS",calls))).rejects.toThrow("MINIMUM_SODIUM_WRITE_REFUSED");expect(readFileSync(file)).toEqual(bytes);
  }finally{rmSync(directory,{recursive:true});}
 });
 it.each([["DNS","TRANSPORT_FAILED"],["REDIRECT","HTTP_REFUSED"],["SIZE","SIZE_REFUSED"],["TRUNCATED","BODY_REFUSED"],["EMPTY","BODY_REFUSED"],["TIMEOUT","DOWNLOAD_TIMEOUT"]])("refuses %s without retry or output",async(kind,cause)=>{
  const directory=mkdtempSync(path.join(tmpdir(),"nps-sodium-transport-control-")),file=path.join(directory,archive),calls:unknown[]=[];
  try{
   if(kind==="TIMEOUT")vi.useFakeTimers();
   const pending=expect(sodiumArchiveDownload(archive,file,requestControl(kind,calls))).rejects.toThrow(`MINIMUM_SODIUM_${cause}`);
   if(kind==="TIMEOUT")await vi.advanceTimersByTimeAsync(30000);
   await pending;expect(calls).toHaveLength(1);expect(existsSync(file)).toBe(false);
  }finally{vi.useRealTimers();rmSync(directory,{recursive:true});}
 });
 // Fixture-only HTTP controls: passing a header bound is not signed archive acceptance.
 // Deliberately short bodies distinguish allowed headers from the body-length guard
 // without allocating the actual42,832,155-byte ZIP or a48MiB boundary body.
 it.each([
  [archive,42832155,"BODY_REFUSED"],
  [archive,48*1024*1024,"BODY_REFUSED"],
  [archive,48*1024*1024+1,"SIZE_REFUSED"],
  ["LATEST.tar.gz",40*1024*1024,"BODY_REFUSED"],
  ["LATEST.tar.gz",40*1024*1024+1,"SIZE_REFUSED"],
  ["LATEST.tar.gz.minisig",4096,"BODY_REFUSED"],
  ["LATEST.tar.gz.minisig",4097,"SIZE_REFUSED"],
  [archive+".minisig",4096,"BODY_REFUSED"],
  [archive+".minisig",4097,"SIZE_REFUSED"],
 ] as const)("preserves the exact file-specific header bound for %s at%i bytes",async(name,length,cause)=>{
  const directory=mkdtempSync(path.join(tmpdir(),"nps-sodium-size-control-")),file=path.join(directory,name),calls:unknown[]=[];
  try{
   await expect(sodiumArchiveDownload(name,file,requestControl("HEADER",calls,length))).rejects.toThrow("MINIMUM_SODIUM_"+cause);
   expect(calls).toHaveLength(1);expect(existsSync(file)).toBe(false);
  }finally{rmSync(directory,{recursive:true});}
 });
 it("refuses an unknown-length MSVC stream at48MiB plus one byte without retry or output",async()=>{
  const directory=mkdtempSync(path.join(tmpdir(),"nps-sodium-size-control-")),file=path.join(directory,archive),calls:unknown[]=[];let emittedBytes=0;
  const request=(url:string,options:unknown,callback:(incoming:SodiumResponse)=>void)=>{
   calls.push({url,options});const child=new EventEmitter() as EventEmitter&{end:()=>void;destroy:()=>void};child.destroy=vi.fn();
   child.end=()=>queueMicrotask(()=>{
    const incoming=new PassThrough() as PassThrough&{statusCode:number;headers:Record<string,string>};incoming.statusCode=200;incoming.headers={};callback(incoming);
    // Reuse a64KiB fixture chunk; the real helper must count the entire stream.
    const chunk=Buffer.alloc(64*1024);
    for(let i=0;i<768&&!incoming.destroyed;i++){emittedBytes+=chunk.length;incoming.write(chunk);}
    if(!incoming.destroyed){emittedBytes++;incoming.end(Buffer.from([0]));}
   });return child;
  };
  try{
   await expect(sodiumArchiveDownload(archive,file,request)).rejects.toThrow("MINIMUM_SODIUM_SIZE_REFUSED");
   expect(emittedBytes).toBe(48*1024*1024+1);expect(calls).toHaveLength(1);expect(existsSync(file)).toBe(false);
  }finally{rmSync(directory,{recursive:true});}
 });
 it("allocates signed source and MSVC fallback pairs in upstream dispatch order",async()=>{
  const downloads:string[]=[];
  const prepared=await prepareWindowsSodium(lock(),{},async(name:string,destination:string)=>{downloads.push(destination);writeFileSync(destination,bytes,{flag:"wx"});return {name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};});
  expect(downloads.map(file=>path.basename(file))).toEqual(["LATEST.tar.gz","LATEST.tar.gz.minisig",archive,archive+".minisig"]);expect(downloads.every(file=>path.dirname(file)===prepared.directory)).toBe(true);expect(prepared.files).toHaveLength(4);prepared.cleanup();expect(existsSync(prepared.directory)).toBe(false);
 });
 it("cleans both owned files after a signature acquisition failure without retry",async()=>{
  let directory="",calls=0;
  await expect(prepareWindowsSodium(lock(),{},async(name:string,destination:string)=>{directory=path.dirname(destination);calls++;if(name.endsWith(".minisig"))throw Error("MINIMUM_SODIUM_TRANSPORT_FAILED");writeFileSync(destination,bytes);return {name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};})).rejects.toThrow("MINIMUM_SODIUM_TRANSPORT_FAILED");
  expect(calls).toBe(2);expect(existsSync(directory)).toBe(false);
 });
 it.each([false,true])("refuses substituted directory; original transport failure preserved=%s",async failAcquisition=>{
  let directory="",moved="",original:ReturnType<typeof lstatSync>|undefined,replacement:ReturnType<typeof lstatSync>|undefined,prepared:Awaited<ReturnType<typeof prepareWindowsSodium>>|undefined;
  const downloads=async(name:string,destination:string)=>{
   directory=path.dirname(destination);
   if(name.endsWith(".minisig")&&!original){
    original=lstatSync(directory);moved=directory+"-SOURCE_ONLY-original";renameSync(directory,moved);mkdirSync(directory);writeFileSync(path.join(directory,"SOURCE_ONLY-replacement"),bytes);replacement=lstatSync(directory);
    if(failAcquisition)throw Error("MINIMUM_SODIUM_TRANSPORT_FAILED");
   }
   writeFileSync(destination,bytes);return {name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};
  };
  try{
   if(failAcquisition)await expect(prepareWindowsSodium(lock(),{},downloads)).rejects.toMatchObject({message:"MINIMUM_SODIUM_TRANSPORT_FAILED",cleanupCause:"MINIMUM_SODIUM_CLEANUP_REFUSED"});
   else{prepared=await prepareWindowsSodium(lock(),{},downloads);expect(()=>prepared!.cleanup()).toThrow("MINIMUM_SODIUM_CLEANUP_REFUSED");}
   expect(readFileSync(path.join(directory,"SOURCE_ONLY-replacement"))).toEqual(bytes);expect(existsSync(moved)).toBe(true);
  }finally{
   // Both directories were invented by this fixture. Independently prove each identity
   // before fixture-owned settlement; never retry the production helper's refused cleanup.
   if(original){const now=lstatSync(moved);expect([now.dev,now.ino,now.birthtimeMs]).toEqual([original.dev,original.ino,original.birthtimeMs]);expect(now.isDirectory()&&!now.isSymbolicLink()).toBe(true);rmSync(moved,{recursive:true});}
   if(replacement){const now=lstatSync(directory);expect([now.dev,now.ino,now.birthtimeMs]).toEqual([replacement.dev,replacement.ino,replacement.birthtimeMs]);expect(now.isDirectory()&&!now.isSymbolicLink()).toBe(true);rmSync(directory,{recursive:true});}
  }
 });
 it.each(["SODIUM_DIST_DIR","SODIUM_LIB_DIR","SODIUM_SHARED","SODIUM_USE_PKG_CONFIG"])("refuses ambient %s before acquisition",async key=>{
  const download=vi.fn();await expect(prepareWindowsSodium(lock(),{[key]:"invented-private-value"},download)).rejects.toThrow("MINIMUM_SODIUM_ENVIRONMENT_REFUSED");expect(download).not.toHaveBeenCalled();
 });
 it.each(["version = \"1.24.0\"","72b04bf6da2c98b727af37ab62cb505f4d751b975b034a9b9ad491d333b0564e"])("refuses a changed crate binding %s",async binding=>{
  const download=vi.fn();await expect(prepareWindowsSodium(lock().replace(binding,"changed"),{},download)).rejects.toThrow("MINIMUM_SODIUM_LOCK_REFUSED");expect(download).not.toHaveBeenCalled();
 });
 it("does not broaden library selection or execute a compiler on module import",()=>{
  expect(()=>sodiumArchiveDownload("../foreign.zip","unowned")).toThrow("MINIMUM_SODIUM_FILE_REFUSED");
  const helper=source("scripts/portable/native-minimum-compile.mjs");expect(helper).toContain('timeout:2100000');expect(helper).toContain('SODIUM_DIST_DIR:sodium.directory');expect(helper).not.toMatch(/rejectUnauthorized|SODIUM_LIB_DIR\s*=/);expect(helper).toContain('"ACQUIRED_SIGNATURE_VERIFICATION_PENDING"');
 });
 it.each(["LATEST.tar.gz","LATEST.tar.gz.minisig",archive,archive+".minisig"])("refuses incomplete acquisition at %s before compiler callback",async failedName=>{
  let directory="";const names:string[]=[],compile=vi.fn();
  await expect(withPreparedWindowsSodium(lock(),{},compile,async(name,destination)=>{directory=path.dirname(destination);names.push(name);if(name===failedName)throw Error("MINIMUM_SODIUM_TRANSPORT_FAILED");writeFileSync(destination,bytes);return {name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};})).rejects.toThrow("MINIMUM_SODIUM_TRANSPORT_FAILED");
  expect(names.at(-1)).toBe(failedName);expect(new Set(names).size).toBe(names.length);expect(compile).not.toHaveBeenCalled();expect(existsSync(directory)).toBe(false);
 });
 it.each([false,true])("keeps callback result/error and child environment separate from cleanup; throws=%s",async throws=>{
  const environment={SOURCE_ONLY:"invented"},originalError=Error("invented private compiler stream"),value={exit:101};let directory="",calls=0;
  const result=await withPreparedWindowsSodium(lock(),environment,async(childEnv,files)=>{
   calls++;directory=childEnv.SODIUM_DIST_DIR!;expect(childEnv).not.toBe(environment);expect(childEnv.SOURCE_ONLY).toBe("invented");expect(files).toHaveLength(4);expect(files.every(file=>existsSync(path.join(directory,file.name)))).toBe(true);expect(process.env.SODIUM_DIST_DIR).toBeUndefined();
   if(throws)throw originalError;return value;
  },async(name,destination)=>{writeFileSync(destination,bytes);return {name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};});
  expect(calls).toBe(1);expect(environment).toEqual({SOURCE_ONLY:"invented"});expect(existsSync(directory)).toBe(false);expect(result.dependencyCleanup).toBe("VERIFIED");expect(result.dependencyCleanupFailure).toBeNull();
  if(result.compilation.status==="THREW"){expect(throws).toBe(true);expect(result.compilation.error).toBe(originalError);}else{expect(throws).toBe(false);expect(result.compilation.value).toBe(value);}
 });
 it.each([0,101,"THREW"] as const)("preserves actual callback and cleanup dual failure; compiler=%s",async mode=>{
  let directory="",moved="",original:ReturnType<typeof lstatSync>|undefined,replacement:ReturnType<typeof lstatSync>|undefined;const originalError=Error("invented primary compiler failure");
  try{
   const result=await withPreparedWindowsSodium(lock(),{},childEnv=>{
    directory=childEnv.SODIUM_DIST_DIR!;moved=directory+"-SOURCE_ONLY-original";original=lstatSync(directory);renameSync(directory,moved);mkdirSync(directory);writeFileSync(path.join(directory,"SOURCE_ONLY-replacement"),bytes);replacement=lstatSync(directory);
    if(mode==="THREW")throw originalError;return {status:mode,signal:null};
   },async(name,destination)=>{writeFileSync(destination,bytes);return {name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};});
   expect(result.dependencyCleanup).toBe("UNRECONCILED");expect(result.dependencyCleanupFailure).toBe("MINIMUM_SODIUM_CLEANUP_REFUSED");expect(readFileSync(path.join(directory,"SOURCE_ONLY-replacement"))).toEqual(bytes);
   if(result.compilation.status==="THREW"){expect(mode).toBe("THREW");expect(result.compilation.error).toBe(originalError);}else{expect(mode).not.toBe("THREW");expect(result.compilation.value.status).toBe(mode);expect(minimumCompilerExitCode(result.compilation.value,result.dependencyCleanup)).toBe(mode===0?1:mode);}
  }finally{
   if(original){const now=lstatSync(moved);expect([now.dev,now.ino,now.birthtimeMs]).toEqual([original.dev,original.ino,original.birthtimeMs]);expect(now.isDirectory()&&!now.isSymbolicLink()).toBe(true);rmSync(moved,{recursive:true});}
   if(replacement){const now=lstatSync(directory);expect([now.dev,now.ino,now.birthtimeMs]).toEqual([replacement.dev,replacement.ino,replacement.birthtimeMs]);expect(now.isDirectory()&&!now.isSymbolicLink()).toBe(true);rmSync(directory,{recursive:true});}
  }
 });
 it("does not accept signal/startup failure as compiler success or invent a zero exit",()=>{
  expect(minimumCompilerExitCode({status:null,signal:"SIGTERM"},"VERIFIED")).toBe(1);
  expect(minimumCompilerExitCode({status:0,error:Error("invented startup detail")},"VERIFIED")).toBe(1);
  expect(minimumCompilerExitCode({status:0},"VERIFIED")).toBe(0);
  expect(minimumCompilerExitCode({status:0},"NOT_EXECUTED")).toBe(0);
 });
});

describe("CROSS-PLATFORM-APPS-1A software boundary", () => {
  it("keeps minimum-toolchain job environments within GitHub's available contexts", () => {
    // runner is unavailable in jobs.<id>.env; GitHub rejects the whole workflow.
    // These homes belong to this disposable checkout, not a global tool profile.
    const workflow = source(".github/workflows/cross-platform-apps.yml");
    const jobs = [...workflow.matchAll(/^  minimum-[a-z]+:\r?$([\s\S]*?)(?=^  [a-z][a-z-]+:\r?$|$(?![\s\S]))/gm)];
    expect(jobs).toHaveLength(5);
    for (const [, block] of jobs) {
      const environment = block.match(/\n    env:\r?\n([\s\S]*?)\n    steps:/)?.[1];
      expect(environment).toBeDefined();
      expect(environment).not.toMatch(/\$\{\{\s*(?:runner|steps|env|job)\./);
      for (const [key, directory] of [["RUSTUP_HOME", "rustup"], ["CARGO_HOME", "cargo"], ["CARGO_TARGET_DIR", "target"]]) {
        expect(environment).toContain(key + ": " + "$" + "{{ github.workspace }}/tmp/nalanda-minimum-" + directory);
      }
      expect(environment).toContain('RUSTUP_TOOLCHAIN: "1.90.0"');
    }
  });

  describe("Linux compiler prerequisites", () => {
    const readStep = () => {
      const workflow = source(".github/workflows/cross-platform-apps.yml").replace(/\r\n/g, "\n");
      const linux = workflow.split("\n  minimum-linux:\n")[1].split(/^  [a-z][a-z0-9-]*:$/m)[0];
      const step = linux.split("\n      - name: Native GTK and WebKit compiler prerequisites")[1].split("\n      - ")[0];
      const commands = step.split("\n        run: |\n")[1].split("\n")
        .map(line => line.trim()).filter(line => line && !line.startsWith("#"));
      return { step, commands };
    };

    it("requires the runner's own Ubuntu sources before using APT", () => {
      const { step, commands } = readStep();
      expect(step).toContain("shell: bash");
      expect(commands.slice(0, -2)).toEqual([
        "set -euo pipefail",
        "ubuntu_sources=/etc/apt/sources.list.d/ubuntu.sources",
        'test -s "$ubuntu_sources"',
        "ubuntu_apt=(",
        '-o "Dir::Etc::sourcelist=$ubuntu_sources"',
        "-o Dir::Etc::sourceparts=/dev/null",
        ")",
      ]);
    });

    it("refreshes strictly and installs all nine packages using the same source scope", () => {
      const { commands } = readStep();
      expect(commands.slice(-2)).toEqual([
        'sudo apt-get "${ubuntu_apt[@]}" -o APT::Update::Error-Mode=any -o APT::Get::List-Cleanup=false update',
        'sudo apt-get "${ubuntu_apt[@]}" install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev librsvg2-dev libayatana-appindicator3-dev',
      ]);
    });
  });

  it("selects Tauri 2 through a dated, scored ADR", () => {
    const adr = source("docs/adr/ADR_CROSS_PLATFORM_APP_FRAMEWORK.md");
    expect(adr).toContain("Status: Accepted");
    expect(adr).toContain("Tauri 2");
    expect(adr).toContain("474");
    for (const candidate of ["Capacitor", "React Native", "Flutter"]) expect(adr).toContain(candidate);
  });

  it("grants native capabilities only to the bundled local main window", () => {
    const capability = source("apps/nalanda-cross-platform/src-tauri/capabilities/local-main.json");
    expect(capability).toContain('"local": true');
    expect(capability).toContain('"windows": ["main"]');
    expect(capability).not.toMatch(/remote|online-erp/i);
    for (const permission of ["stronghold:allow-destroy", "stronghold:allow-remove-store-record", "stronghold:allow-remove-secret"]) expect(capability).toContain(permission);
    const permission = source("apps/nalanda-cross-platform/src-tauri/permissions/local-shell.toml");
    const allowedCommands = permission.match(/commands\.allow = \[([\s\S]*?)\]/)?.[1] ?? "";
    expect(allowedCommands).not.toMatch(/shell|filesystem|sql|process/i);
  });

  it("uses fixed native network operations, exact origins, no redirects and bounded responses", () => {
    const rust = source("apps/nalanda-cross-platform/src-tauri/src/lib.rs");
    expect(rust).toContain("enum NativeApiOperation");
    expect(rust).toContain("qa_profile::client()?");
    expect(source("apps/nalanda-cross-platform/src-tauri/src/qa_profile.rs")).toContain("Policy::none()");
    expect(rust).toContain("MAX_RESPONSE_BYTES");
    expect(rust).toMatch(/response\s*\.chunk\(\)/);
    expect(rust.indexOf("append_bounded_response_chunk(&mut bytes, &chunk)")).toBeLessThan(rust.indexOf("String::from_utf8(bytes)"));
    expect(rust).toContain("allowed_online_navigation");
    expect(rust).not.toMatch(/Command::new|std::process|execute_batch\(&.*input/s);
  });

  it("stores local domain data only as AES-GCM ciphertext envelopes", () => {
    const crypto = source("apps/nalanda-cross-platform/src/crypto.ts");
    const rust = source("apps/nalanda-cross-platform/src-tauri/src/lib.rs");
    expect(crypto).toContain('name: "AES-GCM"');
    expect(crypto).toContain("additionalData");
    expect(rust).toContain("encrypted_cache");
    const cacheSchema = rust.match(/CREATE TABLE IF NOT EXISTS encrypted_cache \(([\s\S]*?)\);/)?.[1] ?? "";
    expect(cacheSchema).not.toMatch(/student_name|admission_no|payer_name|amount_paise/);
  });

  it("keeps private device keys and refresh tokens inside Stronghold", () => {
    const native = source("apps/nalanda-cross-platform/src/native.ts");
    expect(native).toContain("deriveSLIP10");
    expect(native).toContain("signEd25519");
    expect(native).toContain("native-refresh-token");
    expect(native).toContain('invoke<VaultSnapshotState>("vault_snapshot_state")');
    expect(native).toContain('/^\\d{8,12}$/');
    expect(native).not.toMatch(/remove\([^\n]+\.catch/);
    expect(native).not.toMatch(/localStorage|sessionStorage/);
    const rust = source("apps/nalanda-cross-platform/src-tauri/src/lib.rs");
    expect(rust).toContain("prepare_stronghold_salt");
    expect(rust).toContain("STRONGHOLD_SALT_MISSING_FOR_EXISTING_VAULT");
    expect(rust).not.toContain('b"nps-erp-native-v1"');
  });

  it("keeps server credentials opaque, hashed and replay-governed", () => {
    const schema = source("prisma/schema.prisma");
    const migration = source("prisma/migrations/20260826003000_cross_platform_apps_1a/migration.sql");
    for (const field of ["accessTokenHash", "refreshTokenHash", "codeHash", "challengeHash", "stateHash", "nonceHash"]) expect(schema).toContain(field);
    expect(schema).not.toMatch(/native.*password|native.*pin/i);
    expect(migration).toContain("NativeAuthorizationCode_single_use");
    expect(migration).toContain("NativeSession_revocation_irreversible");
    expect(migration).toContain("NativeRefreshTokenHistory_append_only_delete");
  });

  it("backs up only durable native bindings, revocation history and the fixed app policy", () => {
    const backup = source("lib/native-app/backup.ts");
    expect(backup).toContain('NATIVE_APP_BACKUP_KEYS = ["nativeSessions", "nativeRefreshTokenHistory"]');
    expect(backup).toContain("nativeAppPolicy");
    expect(backup).toContain("featureDefaultEnabled: false");
    expect(backup).toContain("deployment configuration remains authoritative and cannot be lowered by restore");
    expect(backup).toContain("RESTORED_CREDENTIAL_REQUIRES_REAUTHORIZATION");
    expect(backup).toContain("restore can never reactivate an access or refresh credential");
    expect(backup).not.toMatch(/NativeAuthRequest|NativeAuthorizationCode/);
    expect(source("lib/backup.ts")).toContain("...nativeAppBackup");
    expect(source("lib/restore-database.ts")).toContain("restoreNativeAppBackup");
  });

  it("reuses only the three cleared offline finance draft operations", () => {
    const domain = source("apps/nalanda-cross-platform/src/domain.ts");
    expect(domain).toContain('"FEE_PAYMENT", "EXPENSE_DRAFT", "MISC_INCOME"');
    expect(domain).not.toMatch(/MARKS|ATTENDANCE|STUDENT_DELETE/);
    const sync = source("app/api/native/v1/sync/route.ts");
    expect(sync).toContain("validateOfflineSyncBatch");
    expect(sync).toContain("processOfflineMutation");
    expect(source("apps/nalanda-cross-platform/src/App.tsx")).toContain('nativeSessionRequest(vault, activeTokens, "REFERENCE_PACK")');
    expect(source("apps/nalanda-cross-platform/src/App.tsx")).toContain('nativeSessionRequest(vault, activeTokens, "SYNC"');
    const adapter = source("apps/nalanda-cross-platform/src/offline-adapter.ts");
    for (const contract of ["DraftStore", "OutboxStore", "ReferenceSnapshotStore", "SyncCursorStore", "DeviceKeyStore", "AcceptedResultStore"]) expect(adapter).toContain(`interface ${contract}`);
  });

  it("bypasses browser cookies only for the exact route-authorized native protocol", () => {
    const middleware = source("middleware.ts");
    expect(middleware).toContain('"/api/native-auth/request"');
    expect(middleware).toContain('"/api/native/v1/sync"');
    expect(middleware).toContain("!isNativeRouteAuthorized && !isSignedMachineRouteAuthorized && !session");
    expect(middleware).toContain("!isNativeRouteAuthorized && !isSignedMachineRouteAuthorized && !unsafeRequestOriginAllowed(request)");
    expect(source("app/api/native/v1/sync/route.ts")).toContain('resolveNativeSession(request, "offline:sync")');
  });

  it("uses the official school logo and explicit offline/conflict wording", () => {
    const app = source("apps/nalanda-cross-platform/src/App.tsx");
    expect(app).toContain('import { PRODUCT_BRAND } from "../../../config/product-brand"');
    expect(app).toContain("PRODUCT_BRAND.logoPath");
    expect(source("config/product-brand.ts")).toContain('logoPath: "/nalanda-logo-transparent.png"');
    expect(app).toContain("This is a draft, not a receipt");
    expect(source("apps/nalanda-cross-platform/src/domain.ts")).toContain("Nothing was overwritten");
  });

  it("has a default-off zero-rollout release record and no signing or deployment automation", () => {
    const flags = JSON.parse(source("config/release-feature-flags.json"));
    expect(flags.find((flag: { key: string }) => flag.key === "cross-platform-apps-1a")).toMatchObject({ defaultState: false, rolloutPercentage: 0, version: 1 });
    const workflows = source(".github/workflows/cross-platform-apps.yml");
    expect(workflows).not.toMatch(/microsoft store|google play|app store|testflight|notari|code[- ]?signing|production deploy|publish/i);
    expect(workflows.match(/SHA256SUMS\.txt/g)?.length).toBeGreaterThanOrEqual(9);
    expect(workflows).toContain("Verify Windows package checksum");
    expect(workflows).toContain("Verify Android package checksums");
    expect(workflows).toContain("Verify iOS simulator checksums");
    expect(workflows).toContain('working-directory: apps/nalanda-cross-platform/src-tauri/gen/android/app/build/outputs/apk');
    expect(workflows).toContain('working-directory: apps/nalanda-cross-platform/src-tauri/gen/apple/build');
    expect(workflows).toContain('- "lib/trusted-client.ts"');
    expect(workflows).toContain('- "scripts/harden-cross-platform-generated-project.mjs"');
    expect(workflows).toContain("find . -type f");
    expect(workflows).toContain('DATABASE_URL: "file:../tmp/release-ci/synthetic.db"');
    expect(workflows).toContain("name: Install pinned full-regression tools");
    expect(workflows).toContain("choco install ripgrep --version=15.2.0");
    expect(workflows).toContain("REPORT_CARD_PDFTOPPM_PATH");
    expect(workflows).toMatch(/contracts:\s+[\s\S]*?runs-on: windows-2025/);
    expect(workflows.match(/ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/g)?.length).toBe(4);
    for (const command of ["pnpm test", "pnpm typecheck", "pnpm build", "pnpm migration:fresh-check", "pnpm migration:restore-check", "pnpm security:resilience:acceptance", "pnpm app:rust:test"]) {
      expect(workflows).toContain(command);
    }
    expect(source("apps/nalanda-cross-platform/src-tauri/tauri.conf.json")).toContain('"scheme": ["nalandaps-erp"]');
  });

  it("retains app packages only in explicitly private repositories while keeping public checksum receipts", () => {
    const steps = source(".github/workflows/cross-platform-apps.yml").split(/\n      - /).filter((step) => step.startsWith("uses: actions/upload-artifact@"));
    const packageSteps = steps.filter((step) => /\*\.exe|\*\.apk|path: apps\/nalanda-cross-platform\/src-tauri\/gen\/apple\/build\s*\n/.test(step));
    expect(packageSteps).toHaveLength(3);
    for (const step of packageSteps) expect(step).toContain("if: ${{ github.event.repository.private == true }}");
    const receipts = steps.filter((step) => /name: (windows|android|ios)-package-checksums\b/.test(step));
    expect(receipts).toHaveLength(3);
    for (const step of receipts) {
      expect(step).toMatch(/path: apps\/[^\n*]+\/SHA256SUMS\.txt\s*\n/);
      expect(step).not.toContain("if:");
      expect(step).toContain("if-no-files-found: error");
    }
  });

  it("hardens generated mobile projects before compilation", () => {
    const hardener = source("scripts/harden-cross-platform-generated-project.mjs");
    expect(hardener).toContain('android:allowBackup="false"');
    expect(hardener).toContain('android:usesCleartextTraffic="false"');
    expect(hardener).toContain("WindowManager.LayoutParams.FLAG_SECURE");
    expect(hardener).toContain("UIFileSharingEnabled");
    expect(hardener).toContain("LSSupportsOpeningDocumentsInPlace");
    expect(hardener).toContain('CI=true pnpm tauri ios xcode-script');
    const scripts = JSON.parse(source("package.json")).scripts;
    expect(scripts["app:android:init"]).toContain("harden-cross-platform-generated-project.mjs android");
    expect(scripts["app:ios:init"]).toContain("harden-cross-platform-generated-project.mjs ios");
  });

  it("preserves Tauri's generated Android lifecycle while adding screen protection", () => {
    const fixture = mkdtempSync(path.join(tmpdir(), "nalanda-android-hardening-"));
    const manifest = path.join(fixture, "android", "app", "src", "main", "AndroidManifest.xml");
    const activity = path.join(fixture, "android", "app", "src", "main", "java", "com", "nalandaps", "erp", "MainActivity.kt");
    try {
      mkdirSync(path.dirname(activity), { recursive: true });
      writeFileSync(manifest, '<manifest><application android:allowBackup="true"></application></manifest>');
      writeFileSync(activity, `package com.nalandaps.erp

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import app.tauri.TauriActivity

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }
}
`);
      for (let pass = 0; pass < 2; pass += 1) {
        const result = spawnSync(process.execPath, [path.join(root, "scripts", "harden-cross-platform-generated-project.mjs"), "android", fixture], { encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
      }
      const hardened = readFileSync(activity, "utf8");
      expect(hardened).toContain("import android.view.WindowManager");
      expect(hardened).toContain("enableEdgeToEdge()");
      expect(hardened).toContain("WindowManager.LayoutParams.FLAG_SECURE");
      expect(hardened.match(/override fun onCreate/g)?.length).toBe(1);
      expect(hardened.match(/class MainActivity/g)?.length).toBe(1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  describe("FOREGROUND generated lifecycle", () => {
    const allowed = {
      GITHUB_ACTIONS:"true", RUNNER_ENVIRONMENT:"github-hosted", RUNNER_OS:"Linux", RUNNER_ARCH:"X64",
      GITHUB_WORKFLOW:"Cross-platform apps 1A", GITHUB_JOB:"android", NALANDA_NATIVE_PROFILE:"NO_REMOTE_SERVER_CONFIGURED",
    };
    const primary = `package com.nalandaps.erp
import android.os.Bundle
import androidx.activity.enableEdgeToEdge
class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }
}
`;
    function withActivity(body:string,check:(invoke:(overrides?:Record<string,string>)=>number|null,result:()=>string)=>void){
      const dir=mkdtempSync(path.join(tmpdir(),"nalanda-window-"));
      const main=path.join(dir,"android","app","src","main");
      const file=path.join(main,"java","com","nalandaps","erp","MainActivity.kt");
      try {
        mkdirSync(path.dirname(file),{recursive:true});
        writeFileSync(path.join(main,"AndroidManifest.xml"),"<manifest><application></application></manifest>");
        writeFileSync(file,body);
        const invoke=(overrides:Record<string,string>={})=>spawnSync(process.execPath,
          [path.join(root,"scripts/harden-cross-platform-generated-project.mjs"),"android",dir],
          {env:{...process.env,...allowed,...overrides},encoding:"utf8",timeout:5000,windowsHide:true}).status;
        check(invoke,()=>readFileSync(file,"utf8"));
      } finally {rmSync(dir,{recursive:true,force:true});}
    }

    it("preserves edge-to-edge and secure startup with one scoped observer across regeneration",()=>{
      withActivity(primary,(invoke,result)=>{
        expect(invoke()).toBe(0);
        const first=result();
        expect(invoke()).toBe(0);expect(result()).toBe(first);
        expect(first.match(/private class NalandaForegroundWindow/g)).toHaveLength(1);
        expect(first.match(/registerActivityLifecycleCallbacks\(NalandaForegroundWindow/g)).toHaveLength(1);
        expect(first).toMatch(/enableEdgeToEdge\(\)\s+super\.onCreate\(savedInstanceState\)\s+window\.setFlags\(WindowManager\.LayoutParams\.FLAG_SECURE, WindowManager\.LayoutParams\.FLAG_SECURE\)\s+if \(android\.os\.Build\.VERSION\.SDK_INT == 35 &&\s+\(applicationInfo\.flags and android\.content\.pm\.ApplicationInfo\.FLAG_DEBUGGABLE\) != 0\)/);
        expect(first).toContain("manager.addAccessibilityServicesStateChangeListener(this)");
        expect(first).toContain("manager.removeAccessibilityServicesStateChangeListener(this)");
        expect(first).toContain("decor.removeCallbacks(this)");
        expect(first).toContain("removeOnWindowFocusChangeListener(this)");
        expect(first).toContain("onActivityPaused(activity: android.app.Activity) = stop()");
        expect(first).toContain("activity.unregisterActivityLifecycleCallbacks(this)");
      });
    });

    it("supports the empty Tauri activity and publishes only a focused decor metadata event",()=>{
      withActivity("package com.nalandaps.erp\nclass MainActivity : TauriActivity() {}\n",(invoke,result)=>{
        expect(invoke()).toBe(0);
        const kotlin=result();
        expect(kotlin.match(/super\.onCreate\(/g)).toHaveLength(1);
        expect(kotlin.match(/manager\.sendAccessibilityEvent\(/g)).toHaveLength(1);
        const frame=kotlin.slice(kotlin.indexOf("override fun run()"),kotlin.indexOf("private fun stop()"));
        for(const check of ["!resumed","!decor.isAttachedToWindow","!decor.hasWindowFocus()","!decor.isShown",
          "decor.windowVisibility != android.view.View.VISIBLE","decor.width <= 0","decor.height <= 0",
          "decor.display?.displayId != android.view.Display.DEFAULT_DISPLAY","!manager.isEnabled",
          "AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED","event.setSource(decor)","if (event.windowId < 0) return",
          "event.packageName = decor.context.packageName","event.className = NalandaForegroundWindow::class.java.name"]){
          const at=frame.indexOf(check);expect(at,check).toBeGreaterThanOrEqual(0);
          expect(at,check).toBeLessThan(frame.indexOf("manager.sendAccessibilityEvent(event)"));
        }
        expect(kotlin).not.toMatch(/\btext\b|contentDescription|parcelableData|announceForAccessibility|TYPE_ANNOUNCEMENT|requestFocus|sendBroadcast|startService|registerReceiver|postDelayed|Log\.|getEnabledAccessibilityServiceList|getInstalledAccessibilityServiceList|\bdecor\.sendAccessibilityEvent/i);
      });
    });

    it("excludes the sender if any hosted no-remote Android boundary is absent",()=>{
      withActivity(primary,(invoke,result)=>{
        for(const key of Object.keys(allowed)){
          expect(invoke({[key]:""}),key).toBe(0);
          expect(result()).not.toContain("NalandaForegroundWindow");
          expect(result()).toContain("WindowManager.LayoutParams.FLAG_SECURE");
        }
      });
    });

    it("refuses reuse of a hosted observer in ordinary generation",()=>{
      withActivity(primary,(invoke,result)=>{
        expect(invoke()).toBe(0);const first=result();
        expect(invoke({GITHUB_ACTIONS:"false"})).toBe(1);
        expect(result()).toBe(first);
      });
    });

    it("rejects an unexpected package or duplicate lifecycle binding",()=>{
      for(const input of [primary.replace("com.nalandaps.erp","fixture.invalid"),primary.replace("enableEdgeToEdge()","super.onCreate(savedInstanceState)")]){
        withActivity(input,(invoke,result)=>{
          expect(invoke()).toBe(1);expect(result()).toBe(input);
        });
      }
    });
  });

  it("keeps privacy-safe diagnostics bounded and payload-free", () => {
    const rust = source("apps/nalanda-cross-platform/src-tauri/src/lib.rs");
    expect(rust).toContain("LIMIT 500");
    expect(rust).toContain("7 * 24 * 60 * 60");
    expect(rust).toContain("safe_error_code");
    const logSchema = rust.match(/CREATE TABLE IF NOT EXISTS diagnostic_log \(([\s\S]*?)\);/)?.[1] ?? "";
    expect(logSchema).not.toMatch(/payload|amount|student|token|password|pin/i);
    const app = source("apps/nalanda-cross-platform/src/App.tsx");
    expect(app).toContain("Prepare redacted diagnostics");
    expect(app).toContain("contains no draft payload");
  });

  it("exposes and enforces the bounded native compatibility contract", () => {
    const context = source("app/api/native/v1/context/route.ts");
    for (const field of ["serverVersion", "minimumSupportedAppVersion", "currentSyncSchemaVersion", "minimumSupportedSyncSchema", "maintenanceState", "featureAvailability"]) expect(context).toContain(field);
    const app = source("apps/nalanda-cross-platform/src/App.tsx");
    expect(app).toContain('setCompatibility("UPDATE_REQUIRED")');
    expect(app).toContain('setCompatibility("SERVER_INCOMPATIBLE")');
    expect(app).toContain("local drafts are preserved");
  });

  it("locks on background and inactivity and requires explicit local-wipe confirmation", () => {
    const app = source("apps/nalanda-cross-platform/src/App.tsx");
    expect(app).toContain("5 * 60 * 1000");
    expect(app).toContain('document.visibilityState === "hidden"');
    expect(app).toContain("ERASE LOCAL DRAFTS");
    const rust = source("apps/nalanda-cross-platform/src-tauri/src/lib.rs");
    expect(rust).toContain('confirmation != "ERASE LOCAL DRAFTS"');
    expect(rust).toContain('execute("DELETE FROM encrypted_cache"');
    expect(rust).toContain("unlock_guard_record_failure");
    expect(rust).toContain("failed_attempts = 0");
    expect(app).toContain("Too many failed attempts");
    expect(app).toContain('minLength={8}');
    const lock = app.slice(app.indexOf("async function lockNow()"), app.indexOf("function requestLock()"));
    const masked = lock.indexOf("setVault(null); setTokens(null); setReferencePack(null); setLocked(true)");
    const drained = lock.indexOf("Promise.all([refreshController.current.drain(), invalidateNativeCredentialWork(current)])");
    const unloaded = lock.indexOf(".then(() => current.lock())");
    expect(masked).toBeGreaterThanOrEqual(0); expect(drained).toBeGreaterThan(masked); expect(unloaded).toBeGreaterThan(drained);
    expect(app).toContain("if (lockPending.current) await lockPending.current");
    expect(app).toContain("generation !== vaultGeneration.current");
    expect(app).toContain("APP_LOCK_FAILED");
    expect(app).toContain('className="secondary" onClick={requestLock}><LogOut />Lock');
    expect(app).not.toContain('onClick={() => void lockNow()}');
    expect(app).toContain('disabled={lockFailure || pin.length < 8 || busy || retryAfter > 0}');
    expect(app).toContain("LOCAL_RESET_FAILED");
    const auth = source("apps/nalanda-cross-platform/src/auth.ts");
    expect(auth).toContain("getCurrent");
    expect(auth).toContain("await handleUrls(await getCurrent())");
    expect(auth).toContain("removeSecureJson(PENDING_KEY)");
  });
});
