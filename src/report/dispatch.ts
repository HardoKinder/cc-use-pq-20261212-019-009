import { object,key } from "../cases/records.js";
import type { Snapshot,Position } from "../intake/sources.js";
import { exportAwards,readAwards,inspectAwards,integer,category } from "./awards.js";
import { hash } from "../intake/array-stream.js";

type Reader=(item:Position)=>Promise<Buffer|null>;
type Receipt=Extract<Awaited<ReturnType<typeof exportAwards>>,{ready:true}>["receipt"];

function destinations(value:unknown) {
  if (!Array.isArray(value) || !value.length || value.length>20) throw new RangeError("destination count outside allowance");
  const names=new Set<string>();
  return value.map(item=>{
    const row=object(item,["office","selection"]);
    const office=key(row.office);
    if (names.has(office)) throw new RangeError("duplicate delivery office");
    names.add(office);
    const scope=object(row.selection,["category","cutoff","maximum"]);
    return {office,selection:{category:category(scope.category),cutoff:integer(scope.cutoff,0,4_000_000_000,"case cutoff"),
      maximum:integer(scope.maximum,1,180,"maximum awarded cases")}};
  });
}

export async function allocate(snapshot:Snapshot,raw:unknown,amount:number,read:Reader) {
  integer(amount,1,4*1024*1024,"distribution budget");
  const orders=destinations(raw);
  const delivered:{office:string;receipt:Receipt}[]=[];
  const withheld=[];
  let consumed=0;
  for (const request of orders) {
    const result=await exportAwards(snapshot,request.selection,Math.max(1,Math.min(2*1024*1024,amount-consumed)),read);
    if (!result.ready) {
      withheld.push({office:request.office,reason:result.reason,required:result.bytes??null});
      continue;
    }
    if (consumed+result.receipt.bytes>amount) {
      withheld.push({office:request.office,reason:"complete award list exceeds the remaining allowance",required:result.receipt.bytes});
      continue;
    }
    consumed+=result.receipt.bytes;
    delivered.push({office:request.office,receipt:result.receipt});
  }
  const content={version:"PRIZES-1",amount,consumed,delivered,withheld};
  return {...content,digest:hash(Buffer.from(JSON.stringify(content)))};
}

export function pickup(value:unknown,office:string) {
  key(office);
  const raw=object(value,["version","amount","consumed","delivered","withheld","digest"]);
  const limit=integer(raw.amount,1,4*1024*1024,"distribution budget");
  const count=integer(raw.consumed,0,limit,"claimed budget");
  if (raw.version!=="PRIZES-1" || !Array.isArray(raw.delivered) || !Array.isArray(raw.withheld)
      || raw.delivered.length+raw.withheld.length>20) throw new RangeError("invalid distribution envelope");
  const {digest,...rest}=raw;
  const body={version:rest.version,amount:limit,consumed:count,delivered:raw.delivered,withheld:raw.withheld};
  if (hash(Buffer.from(JSON.stringify(body)))!==digest) throw new RangeError("distribution envelope differs from its checksum");
  const offices=new Set<string>();
  let physical=0;
  let selected=null;
  const held=[];
  for (const row of raw.delivered) {
    const item=object(row,["office","receipt"]);
    const recipient=key(item.office);
    if (offices.has(recipient)) throw new RangeError("duplicate authorized office");
    offices.add(recipient);
    const verified=readAwards(item.receipt);
    if (!verified.ok) throw new RangeError("complete evidence could not prove the award list");
    if (recipient===office) selected=verified;
    physical+=verified.bytes;
  }
  for (const row of raw.withheld) {
    const item=object(row,["office","reason","required"]);
    const recipient=key(item.office);
    if (offices.has(recipient) || typeof item.reason!=="string") throw new RangeError("invalid withheld delivery");
    offices.add(recipient);
    if (item.required!==null) integer(item.required,1,4*1024*1024,"required bytes");
    held.push({recipient,reason:item.reason});
  }
  if (physical!==count) throw new RangeError("distribution byte total differs");
  return selected ? {available:true as const,receipt:selected} : {available:false as const,
    reason:held.find(row=>row.recipient===office)?.reason??"no list for this office"};
}

export async function archiveTracking(value:unknown[],read:Reader) {
  integer(value.length,1,30,"archive tracking count");
  const result=[];
  for (const [position,item] of value.entries()) {
    const checked=await inspectAwards(item,read);
    result.push({position,...checked});
  }
  return {inventoried:value.length,valid:result.filter(row=>row.ok).length,records:result};
}
