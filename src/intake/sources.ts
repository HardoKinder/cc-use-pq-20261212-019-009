import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { ArrayStream, hash } from "./array-stream.js";
import { classify,key,object,type Record } from "../cases/records.js";

const LIMIT=10*1024*1024;
const AGGREGATE=24*1024*1024;
const COUNT=32000;
const SOURCES=32;
export type Position={source:string;from:number;to:number;hash:string};
export type Item={record:Record;position:Position};
type Observed={source:string;from:number;to:number;reason:string};
type Pointer={source:string;path:string};

function sources<T extends {source:string}>(input:T[]) {
  if (!input.length || input.length>SOURCES) throw new RangeError("case source count outside limits");
  const sorted=[...input].sort((a,b)=>a.source.localeCompare(b.source,"en"));
  if (new Set(sorted.map(x=>key(x.source))).size!==input.length) throw new RangeError("source label is duplicated");
  return sorted;
}

function create() {
  return {data:[] as Item[],notices:[] as Observed[],files:[] as {source:string;bytes:number;records:number}[],bytes:0};
}

export type Snapshot=ReturnType<typeof create>;

function decoder(state:Snapshot,source:string) {
  return new ArrayStream(classify,item=>{
    if (item.status==="decoded") {
      if (state.data.length===COUNT) throw new RangeError("retained case count outside intake limit");
      state.data.push({record:item.record,position:{source,...item.span}});
    } else state.notices.push({source,from:item.from,to:item.to,reason:item.message});
  });
}

function window(raw:number) {
  if (!Number.isSafeInteger(raw) || raw<1 || raw>65536) throw new RangeError("invalid source block size");
  return raw;
}

export function load(items:{source:string;bytes:Buffer}[], readBytes:number) {
  const state=create();
  for (const item of sources(items)) {
    window(readBytes);
    const physical=item.bytes.length;
    if (physical>LIMIT || state.bytes+physical>AGGREGATE) throw new RangeError("case material exceeds source allowance");
    const parser=decoder(state,item.source);
    const initial=state.data.length;
    for (let i=0;i<item.bytes.length;i+=readBytes) parser.push(item.bytes.subarray(i,i+readBytes));
    parser.end();
    state.bytes+=physical;
    state.files.push({source:item.source,bytes:physical,records:state.data.length-initial});
  }
  return state;
}

export async function readManifest(path:string) {
  const file=await open(path,"r");
  try {
    const info=await file.stat();
    if (!info.isFile() || info.size>65536) throw new RangeError("case manifest exceeds bounds");
    const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await file.readFile()));
    if (!Array.isArray(value)) throw new TypeError("case manifest must list files");
    return sources(value.map(item=>{
      const raw=object(item,["source","path"]);
      if (typeof raw.path!=="string" || !raw.path || raw.path.includes("\0")) throw new TypeError("invalid case file path");
      return {source:key(raw.source),path:raw.path};
    }));
  } finally {
    await file.close();
  }
}

export async function readSources(input:Pointer[], readBytes:number) {
  const state=create();
  const paths=new Map<string,string>();
  for (const entry of sources(input)) {
    window(readBytes);
    const file=await open(entry.path,"r");
    try {
      const stat=await file.stat();
      if (!stat.isFile() || stat.size>LIMIT || state.bytes+stat.size>AGGREGATE) throw new RangeError("case material exceeds source allowance");
      const stream=createReadStream(entry.path,{fd:file.fd,autoClose:false,start:0,end:stat.size,highWaterMark:readBytes});
      const parser=decoder(state,entry.source);
      const initial=state.data.length;
      let bytes=0;
      for await (const chunk of stream) {
        bytes+=(chunk as Buffer).length;
        if (bytes>stat.size) throw new Error("case file enlarged during reading");
        parser.push(chunk as Buffer);
      }
      parser.end();
      const after=await file.stat();
      if (bytes!==stat.size || after.ctimeMs!==stat.ctimeMs || after.mtimeMs!==stat.mtimeMs) throw new Error("case file changed during reading");
      state.bytes+=bytes;
      state.files.push({source:entry.source,bytes,records:state.data.length-initial});
      paths.set(entry.source,entry.path);
    } finally {
      await file.close();
    }
  }
  return {state,verified:async (range:Position)=>{
    const path=paths.get(range.source);
    const size=range.to-range.from;
    if (!path || !Number.isSafeInteger(size) || !Number.isSafeInteger(range.from)
        || size<1 || size>49152 || range.from<0 || range.to>LIMIT) return null;
    const file=await open(path,"r");
    try {
      const output=Buffer.alloc(size);
      let received=0;
      while (received<size) {
        const data=await file.read(output,received,size-received,range.from+received);
        if (!data.bytesRead) return null;
        received+=data.bytesRead;
      }
      return hash(output)===range.hash ? output : null;
    } finally {
      await file.close();
    }
  }};
}
