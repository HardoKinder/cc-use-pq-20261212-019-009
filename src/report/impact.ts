import { type Category,key } from "../cases/records.js";
import { rankings, ReviewLedger,specific } from "../cases/review.js";
import { load,type Snapshot,type Position } from "../intake/sources.js";
import { integer } from "./awards.js";

export function compare(before:Snapshot,after:Snapshot,category:Category,cutoff:number) {
  const early=rankings(new ReviewLedger(before,cutoff),category);
  const late=rankings(new ReviewLedger(after,cutoff),category);
  const seen=new Map(early.winners.map(row=>[row.case,row]));
  const current=new Map(late.winners.map(row=>[row.case,row]));
  const held=new Map(late.held.map(row=>[row.case,row]));
  const changes=[];
  for (const name of [...new Set([...seen.keys(),...current.keys()])].sort()) {
    const a=seen.get(name), b=current.get(name);
    if (a?.rating===b?.rating && a?.rank===b?.rank && a?.reviewers===b?.reviewers) continue;
    const why=held.get(name);
    changes.push({case:name,before:a?.rating??null,after:b?.rating??null,formerRank:a?.rank??null,rank:b?.rank??null,
      state:b ? "eligible" : "held",why:why?.issues.map(row=>row.reason)??[],
      proof:specific([...(a?.proof??[]),...(b?.proof??[]),...(why?.issues.flatMap(row=>row.proof)??[])])});
  }
  return {category,cutoff,before:early.winners.length,after:late.winners.length,changed:changes};
}

export function withoutSource(state:Snapshot,source:string,category:Category,cutoff:number) {
  key(source);
  const present=state.files.find(row=>row.source===source);
  if (!present) return {available:false as const,why:"case source is not recorded"};
  const survived={...state,data:state.data.filter(row=>row.position.source!==source),
    notices:state.notices.filter(row=>row.source!==source),files:state.files.filter(row=>row.source!==source),
    bytes:state.bytes-present.bytes};
  return {available:true as const,source,lostRecords:present.records,lostBytes:present.bytes,
    effect:compare(state,survived,category,cutoff)};
}

export function potential(initial:{source:string;bytes:Buffer}[],candidate:{source:string;bytes:Buffer},queries:{category:Category;cutoff:number}[],cap:number) {
  key(candidate.source);
  integer(cap,1,24*1024*1024,"combined document byte limit");
  integer(queries.length,1,20,"number of draft checks");
  const found=initial.find(row=>row.source===candidate.source);
  if (!found) return {accepted:false as const,reason:"no current source matches replacement"};
  const next=initial.map(x=>x===found ? candidate : x);
  const spend=next.reduce((sum,row)=>sum+row.bytes.length,0);
  if (spend>cap) return {accepted:false as const,reason:"proposed replacement exceeds allowance",spend};
  const before=load(initial,1), after=load(next,65536);
  const unchecked=after.notices.filter(row=>row.source===candidate.source);
  if (unchecked.length) return {accepted:false as const,reason:"candidate remains incomplete",unchecked};
  return {
    accepted:true as const,
    source:candidate.source,
    spend,
    originalRecords:before.files.find(x=>x.source===candidate.source)?.records??0,
    updatedRecords:after.files.find(x=>x.source===candidate.source)?.records??0,
    findings:queries.map(row=>compare(before,after,row.category,row.cutoff)),
  };
}

export function shortlist(state:Snapshot, category:Category, cutoff:number, cap:number, items:number) {
  integer(cap,1,2*1024*1024,"case evidence upper bound");
  integer(items,1,180,"maximum case count");
  const reviewed=rankings(new ReviewLedger(state,cutoff),category);
  const usable=[];
  const held=[];
  let proof:Position[]=[];
  let bytes=0;
  const byRank=new Map<number,typeof reviewed.winners>();
  for (const row of reviewed.winners) {
    if (row.rank>items) break;
    const family=byRank.get(row.rank)??[];
    family.push(row);
    byRank.set(row.rank,family);
  }
  for (const row of byRank.values()) {
    const next=specific([...proof,...row.flatMap(item=>item.proof)]);
    const estimate=next.reduce((n,item)=>n+item.to-item.from,0);
    if (estimate>cap) {
      held.push({rank:row[0].rank,cases:row.map(item=>item.case),extra:estimate-bytes});
      break;
    }
    usable.push(...row.map(item=>({case:item.case,rank:item.rank,rating:item.rating})));
    bytes=estimate;
    proof=next;
  }
  return {category,cutoff,cap,bytes,usable,held,proof};
}
