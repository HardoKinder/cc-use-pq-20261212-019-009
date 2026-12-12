import { key,type Category } from "./records.js";
import { ReviewLedger,specific,rankings } from "./review.js";
import type { Position, Snapshot } from "../intake/sources.js";
import { integer } from "../report/awards.js";
import { hash } from "../intake/array-stream.js";

export function physicalCoverage(state:Snapshot,category:Category,cutoff:number) {
  const list=rankings(new ReviewLedger(state,cutoff),category);
  const covered=new Map<string,{cases:Set<string>;ranges:Position[]}>();
  for (const row of list.winners) {
    for (const item of row.proof) {
      const entry=covered.get(item.source)??{cases:new Set(),ranges:[]};
      entry.cases.add(row.case);
      entry.ranges.push(item);
      covered.set(item.source,entry);
    }
  }
  const result=[];
  for (const [source,row] of covered) {
    const proof=specific(row.ranges);
    const bytes=proof.reduce((sum,item)=>sum+item.to-item.from,0);
    result.push({source,bytes,cases:[...row.cases].sort(),proof});
  }
  result.sort((a,b)=>b.bytes-a.bytes || a.source.localeCompare(b.source,"en"));
  return {category,cutoff,ranked:list.winners.length,held:list.held.length,sources:result,bytes:result.reduce((sum,row)=>sum+row.bytes,0)};
}

export async function doubleCheck(state:Snapshot,category:Category,cutoff:number,cap:number,read:(item:Position)=>Promise<Buffer|null>) {
  integer(cap,1,2*1024*1024,"archive review allowance");
  const overview=physicalCoverage(state,category,cutoff);
  const failed=[];
  const verified=[];
  let used=0;
  for (const source of overview.sources) {
    for (const item of source.proof) {
      const size=item.to-item.from;
      if (used+size>cap) {
        failed.push({source:source.source,reason:"not enough capacity to recover entire evidence",item});
        continue;
      }
      const value=await read(item);
      if (!value || value.length!==size || hash(value)!==item.hash) {
        failed.push({source:source.source,reason:"archive could not reproduce verified bytes",item});
        continue;
      }
      verified.push(item);
      used+=size;
    }
  }
  return {category,cutoff,cap,used,ranked:overview.ranked,verified,failed,current:failed.length===0};
}

export function caseSources(state:Snapshot,caseId:string,cutoff:number) {
  key(caseId);
  const sheet=new ReviewLedger(state,cutoff).judge(caseId);
  const all=specific([...sheet.proof,...sheet.issues.flatMap(item=>item.proof)]);
  return {case:caseId,status:sheet.status,category:sheet.category,proof:all,
    bytes:all.reduce((sum,row)=>sum+row.to-row.from,0),warnings:sheet.issues.map(item=>item.reason)};
}
