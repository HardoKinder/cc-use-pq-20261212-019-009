import { classify, CATEGORIES, key, object, type Category } from "../cases/records.js";
import { ReviewLedger, rankings, specific } from "../cases/review.js";
import { ArrayStream, hash } from "../intake/array-stream.js";
import type { Position, Snapshot } from "../intake/sources.js";

const RAW_LIMIT=2*1024*1024;
const MAX_EVIDENCE=6000;
type Reader=(item:Position)=>Promise<Buffer|null>;
type Line={case:string;rating:number;rank:number;reviewers:number};
type Input={category:Category;cutoff:number;maximum:number};
type Archive={format:"CASE-1";request:Input;outcome:Line[];evidence:{position:Position;data:string}[];bytes:number};

export function integer(raw:unknown,min:number,max:number,subject:string) {
  if (typeof raw!=="number" || !Number.isSafeInteger(raw) || raw<min || raw>max) throw new RangeError(subject+" outside accepted bounds");
  return raw;
}

export function category(raw:unknown) {
  if (typeof raw!=="string" || !CATEGORIES.includes(raw as Category)) throw new RangeError("unknown case group");
  return raw as Category;
}

function query(raw:unknown) {
  const value=object(raw,["category","cutoff","maximum"]);
  return {category:category(value.category),cutoff:integer(value.cutoff,0,4_000_000_000,"review cutoff"),
    maximum:integer(value.maximum,1,180,"ranked cases requested")};
}

function compact(state:Snapshot,request:Input) {
  const resolved=rankings(new ReviewLedger(state,request.cutoff),request.category);
  const limited=resolved.winners.filter(row=>row.rank<=request.maximum);
  const outcome=limited.map(row=>({case:row.case,rating:row.rating!,rank:row.rank,reviewers:row.reviewers}));
  const origins=specific(limited.flatMap(row=>row.proof));
  return {outcome,origins,held:resolved.held.map(row=>row.case)};
}

function physical(list:Position[]) { return list.reduce((sum,row)=>sum+row.to-row.from,0); }

export async function exportAwards(snapshot:Snapshot,raw:unknown,limit:number,read:Reader) {
  integer(limit,1,RAW_LIMIT,"showcase receipt allowance");
  const request=query(raw);
  const {outcome,origins,held}=compact(snapshot,request);
  if (!outcome.length) return {ready:false as const,reason:"no eligible case has a validated ranking",held};
  const bytes=physical(origins);
  if (bytes>limit || origins.length>MAX_EVIDENCE) return {ready:false as const,reason:"necessary proof exceeds receipt allowance",bytes,held};
  const evidence=[];
  for (const position of origins) {
    const actual=await read(position);
    if (!actual || actual.length!==position.to-position.from || hash(actual)!==position.hash) {
      return {ready:false as const,reason:"a ranked case has missing source evidence",position,held};
    }
    evidence.push({position,data:actual.toString("base64")});
  }
  const packet:Archive={format:"CASE-1",request,outcome,evidence,bytes};
  const receipt={...packet,stamp:hash(Buffer.from(JSON.stringify(packet)))};
  if (!readAwards(receipt).ok) return {ready:false as const,reason:"source evidence does not reproduce the current results",held};
  return {ready:true as const,receipt,held};
}

function position(value:unknown):Position {
  const raw=object(value,["source","from","to","hash"]);
  const source=key(raw.source);
  const from=integer(raw.from,0,10*1024*1024-1,"proof begins");
  const to=integer(raw.to,from+1,Math.min(10*1024*1024,from+49152),"proof ends");
  if (typeof raw.hash!=="string" || !/^[a-f0-9]{64}$/.test(raw.hash)) throw new RangeError("invalid proof hash");
  return {source,from,to,hash:raw.hash};
}

export function readAwards(raw:unknown) {
  const r=object(raw,["format","request","outcome","evidence","bytes","stamp"]);
  if (r.format!=="CASE-1" || !Array.isArray(r.evidence) || !r.evidence.length || r.evidence.length>MAX_EVIDENCE
      || !Array.isArray(r.outcome)) throw new RangeError("unsupported case award list");
  const request=query(r.request);
  const bytes=integer(r.bytes,1,RAW_LIMIT,"claimed attachment evidence bytes");
  const state:Snapshot={data:[],notices:[],files:[],bytes:0};
  const evidence=[];
  for (const value of r.evidence) {
    const item=object(value,["position","data"]);
    const where=position(item.position);
    const size=where.to-where.from;
    if (typeof item.data!=="string" || item.data.length!==Math.ceil(size/3)*4) throw new RangeError("evidence encoded length differs");
    const base=Buffer.from(item.data,"base64");
    if (base.length!==size || base.toString("base64")!==item.data || hash(base)!==where.hash) {
      throw new RangeError("source proof has different bytes");
    }
    let recordCount=0, bad=false;
    const reader=new ArrayStream(classify,result=>{
      if (result.status==="issue") bad=true;
      else {
        recordCount++;
        state.data.push({record:result.record,position:where});
      }
    });
    reader.push(Buffer.from("["));
    reader.push(base);
    reader.push(Buffer.from("]"));
    reader.end();
    if (bad || recordCount!==1) throw new RangeError("a proof range must decode to exactly one record");
    state.bytes+=size;
    if (state.bytes>bytes) throw new RangeError("proof exceeds declared byte total");
    evidence.push({position:where,data:item.data});
  }
  const ranges=evidence.map(row=>row.position);
  if (JSON.stringify(ranges)!==JSON.stringify(specific(ranges)) || state.bytes!==bytes) throw new RangeError("proof order or total is invalid");
  const result=compact(state,request);
  if (JSON.stringify(result.outcome)!==JSON.stringify(r.outcome)) return {ok:false as const,reason:"results are not reproducible from the ranked evidence"};
  const pack:Archive={format:r.format,request,outcome:result.outcome,evidence,bytes};
  if (r.stamp!==hash(Buffer.from(JSON.stringify(pack)))) throw new RangeError("case award list checksum differs");
  return {ok:true as const,request,outcome:result.outcome,positions:ranges,bytes};
}

export async function inspectAwards(raw:unknown,read:Reader) {
  const result=readAwards(raw);
  if (!result.ok) return result;
  const missing=[];
  for (const item of result.positions) {
    const content=await read(item);
    if (!content || content.length!==item.to-item.from || hash(content)!==item.hash) missing.push(item);
  }
  return {ok:!missing.length,outcome:result.outcome,category:result.request.category,missing,bytes:result.bytes};
}
