import { type Position,type Snapshot } from "./sources.js";
import { hash } from "./array-stream.js";
import { key } from "../cases/records.js";
import { integer } from "../report/awards.js";

export function index(snapshot:Snapshot,limit:number) {
  integer(limit,1,200,"intake notice limit");
  const records=new Map<string,{entry:number;attachment:number;review:number;physical:number}>();
  for (const {record,position} of snapshot.data) {
    const current=records.get(position.source)??{entry:0,attachment:0,review:0,physical:0};
    current[record.kind]++;
    current.physical+=position.to-position.from;
    records.set(position.source,current);
  }
  return {physical:snapshot.bytes,files:snapshot.files.map(item=>{
    const notices=snapshot.notices.filter(row=>row.source===item.source);
    return {...item,verified:records.get(item.source)??{entry:0,attachment:0,review:0,physical:0},
      notices:notices.slice(0,limit),unshown:Math.max(0,notices.length-limit)};
  })};
}

export function search(snapshot:Snapshot,source:string,from:number,to:number,limit:number) {
  key(source);
  integer(from,0,10*1024*1024-1,"source range begins");
  integer(to,from+1,10*1024*1024,"source range ends");
  integer(limit,1,200,"detected entry count");
  const total=snapshot.files.find(row=>row.source===source);
  if (!total) return {found:false as const,source};
  const extract=snapshot.data.filter(row=>row.position.source===source && from<row.position.to && row.position.from<to);
  const pending=snapshot.notices.filter(row=>row.source===source && from<row.to && row.from<to);
  return {found:true as const,source,entries:extract.slice(0,limit).map(row=>({id:row.record.id,
    kind:row.record.kind,whole:row.position.from>=from && row.position.to<=to,range:row.position})),
    verified:extract.length, pending,total:total.bytes,hidden:Math.max(0,extract.length-limit)};
}

export async function inspect(snapshot:Snapshot,source:string,from:number,to:number,budget:number,read:(x:Position)=>Promise<Buffer|null>) {
  integer(budget,1,2*1024*1024,"evidence inspection budget");
  const found=search(snapshot,source,from,to,200);
  if (!found.found) return found;
  const verified=[];
  const held=[];
  let bytes=0;
  for (const entry of found.entries) {
    const length=entry.range.to-entry.range.from;
    if (!entry.whole || bytes+length>budget) {
      held.push({id:entry.id,reason:entry.whole ? "no remaining capacity for complete proof" : "range cuts through the record"});
      continue;
    }
    const data=await read(entry.range);
    if (!data || data.length!==length || hash(data)!==entry.range.hash) {
      held.push({id:entry.id,reason:"source cannot be read as originally verified"});
      continue;
    }
    verified.push(entry);
    bytes+=data.length;
  }
  return {found:true as const,source,bytes,budget,verified,held,hidden:found.hidden};
}

export function duplicates(snapshot:Snapshot,minimum:number,maximum:number) {
  integer(minimum,2,25,"minimum matching sources");
  integer(maximum,1,200,"reported copies");
  const facts=new Map<string,{record:string;origins:Map<string,Position[]>}>();
  for (const row of snapshot.data) {
    const item=facts.get(row.position.hash)??{record:row.record.id,origins:new Map()};
    const bucket=item.origins.get(row.position.source)??[];
    bucket.push(row.position);
    item.origins.set(row.position.source,bucket);
    facts.set(row.position.hash,item);
  }
  const copies=[...facts.values()].filter(row=>row.origins.size>=minimum).map(row=>({
    record:row.record,distinct:row.origins.size,range:[...row.origins.values()].flat(),
  }));
  return {minimum,count:copies.length,items:copies.slice(0,maximum),remaining:Math.max(0,copies.length-maximum)};
}
