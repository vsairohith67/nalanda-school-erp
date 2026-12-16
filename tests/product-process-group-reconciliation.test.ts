import {describe,it,expect} from "vitest";
import {productProcessGroupSettled,type ProductProcReaders} from "../scripts/portable/producer-process";

// Pure supplied snapshots only: never enumerate /proc, spawn, signal or wait.
const stat=(pid:number,comm:string,state:string,pgrp:number)=>`${pid} (${comm}) ${state} 1 ${pgrp} ${Array(47).fill("0").join(" ")}\n`;
const failure=(code:string)=>Object.assign(new Error("synthetic stat failure"),{code});
function snapshot(records:Record<string,string|Error>):ProductProcReaders {
 return {entries:()=>Object.keys(records),readStat:pid=>{const value=records[pid];if(value instanceof Error)throw value;return value;}};
}

describe("product process-group assessment from supplied proc snapshots",()=>{
 it("accepts an empty numeric inventory without reading non-process entries",()=>{
  let reads=0;
  expect(productProcessGroupSettled(77,{entries:()=>["self","thread-self","net"],readStat:()=>{reads++;throw Error("unexpected read");}})).toBe(true);
  expect(reads).toBe(0);
 });
 it("ignores an owned zombie while retaining unrelated live processes",()=>{
  expect(productProcessGroupSettled(77,snapshot({"80":stat(80,"finished","Z",77),"81":stat(81,"other","S",99)}))).toBe(true);
 });
 it("refuses every recognized non-zombie state in the owned group",()=>{
  for(const state of ["R","S","D","T","t","X","P","I"])
   expect(productProcessGroupSettled(77,snapshot({"80":stat(80,"owned",state,77)})),state).toBe(false);
 });
 it("cannot hide an owned member with fake state and group fields inside comm",()=>{
  expect(productProcessGroupSettled(77,snapshot({"80":stat(80,"worker) S 0 999 (tail)","S",77)}))).toBe(false);
 });
 it("accepts unrelated identity with whitespace, newlines and unmatched parentheses in comm",()=>{
  for(const comm of ["worker pool","a\nb (c) d)","left((","", ") S 0 77 ("])
   expect(productProcessGroupSettled(77,snapshot({"80":stat(80,comm,"R",99)})),comm).toBe(true);
 });
 it("accepts both disappearance races without skipping the remaining inventory",()=>{
  for(const code of ["ENOENT","ESRCH"]){
   expect(productProcessGroupSettled(77,snapshot({"80":failure(code),"81":stat(81,"other","S",99)}))).toBe(true);
   expect(productProcessGroupSettled(77,snapshot({"80":failure(code),"81":stat(81,"owned","S",77)}))).toBe(false);
  }
 });
 it("refuses denied, failed and unclassified stat reads even for potentially unrelated entries",()=>{
  for(const code of ["EACCES","EPERM","EIO","UNKNOWN"])
   expect(productProcessGroupSettled(77,snapshot({"80":failure(code)})),code).toBe(false);
 });
 it("refuses a failed directory enumeration including disappearance codes",()=>{
  for(const code of ["ENOENT","ESRCH","EACCES","EIO"])
   expect(productProcessGroupSettled(77,{entries:()=>{throw failure(code);},readStat:()=>stat(80,"unused","S",99)}),code).toBe(false);
 });
 it("refuses malformed, truncated and mismatched process identities",()=>{
  for(const value of ["80 worker S 1 99","80 (worker S 1 99","80 (worker)S 1 99","80 (worker) S 1",stat(81,"worker","S",99),stat(0,"worker","S",99),stat(Number.MAX_SAFE_INTEGER+1,"worker","S",99)])
   expect(productProcessGroupSettled(77,snapshot({"80":value})),value).toBe(false);
 });
 it("refuses malformed group and parent identifiers instead of treating them as unrelated",()=>{
  for(const suffix of ["S 1 NaN","S 1 -77","S 1 77junk","S 1 9.9","S 1 9007199254740992","S -1 99","S parent 99"])
   expect(productProcessGroupSettled(77,snapshot({"80":`80 (worker) ${suffix}`})),suffix).toBe(false);
 });
 it("refuses unknown or multi-character states even outside the owned group",()=>{
  for(const state of ["?","Q","ZZ",""])
   expect(productProcessGroupSettled(77,snapshot({"80":stat(80,"other",state,99)})),state).toBe(false);
 });
 it("refuses invalid owned-group identities before consulting supplied readers",()=>{
  let reads=0;const readers:ProductProcReaders={entries:()=>{reads++;return [];},readStat:()=>{throw Error("unexpected read");}};
  for(const group of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])expect(productProcessGroupSettled(group,readers)).toBe(false);
  expect(reads).toBe(0);
 });
});
