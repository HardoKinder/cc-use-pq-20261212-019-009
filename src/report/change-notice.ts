import { key } from "../cases/records.js";
import { ReviewLedger,rankings,specific } from "../cases/review.js";
import { exportAwards,inspectAwards,integer,readAwards } from "./awards.js";
import type { Position, Snapshot } from "../intake/sources.js";

type Reader=(item:Position)=>Promise<Buffer|null>;
type Notice={case:string;before:number|null;after:number|null;oldRank:number|null;newRank:number|null;why:string;proof:Position[]};

export async function reconsider(snapshot:Snapshot,old:unknown,cutoff:number,budget:number,reader:Reader) {
  const historic=readAwards(old);
  if (!historic.ok) return {usable:false as const,reason:historic.reason};
  integer(cutoff,historic.request.cutoff,4_000_000_000,"new observation cutoff");
  integer(budget,1,2*1024*1024,"notice proof budget");
  const present=rankings(new ReviewLedger(snapshot,cutoff),historic.request.category);
  const checked=await inspectAwards(old,reader);
  const now=new Map(present.winners.filter(row=>row.rank<=historic.request.maximum).map(row=>[row.case,row]));
  const previous=new Map(historic.outcome.map(row=>[row.case,row]));
  const held=new Map(present.held.map(row=>[row.case,row]));
  const changes:Notice[]=[];
  for (const id of [...new Set([...previous.keys(),...now.keys()])].sort()) {
    const a=previous.get(id),b=now.get(id);
    if (a?.rank===b?.rank && a?.rating===b?.rating && a?.reviewers===b?.reviewers) continue;
    const state=held.get(id);
    changes.push({case:id,before:a?.rating??null,after:b?.rating??null,oldRank:a?.rank??null,newRank:b?.rank??null,
      why:b ? "current rank differs" : state?.issues[0]?.reason??"case is outside revised award list",
      proof:specific([...(b?.proof??[]),...(state?.issues.flatMap(item=>item.proof)??[])])});
  }
  const ready=await exportAwards(snapshot,{...historic.request,cutoff},budget,reader);
  return {usable:true as const,category:historic.request.category,cutoff,before:historic.outcome.length,
    originalVerified:checked.ok,after:now.size,changes,ready};
}

export function compareArchives(a:unknown,b:unknown,maximum:number) {
  integer(maximum,1,300,"award difference limit");
  const first=readAwards(a),second=readAwards(b);
  if (!first.ok || !second.ok) return {comparable:false as const,reason:"inconsistent award archive"};
  if (first.request.category!==second.request.category) return {comparable:false as const,reason:"award groups differ"};
  const past=new Map(first.outcome.map(row=>[row.case,row]));
  const later=new Map(second.outcome.map(row=>[row.case,row]));
  const changes=[];
  for (const item of [...new Set([...past.keys(),...later.keys()])].sort()) {
    const old=past.get(item),next=later.get(item);
    if (old?.rating===next?.rating && old?.rank===next?.rank && old?.reviewers===next?.reviewers) continue;
    changes.push({case:item,earlier:old??null,upcoming:next??null});
  }
  const origins=specific([...first.positions,...second.positions]);
  return {comparable:true as const,category:first.request.category,old:first.request.cutoff,next:second.request.cutoff,
    changes:changes.slice(0,maximum),omitted:Math.max(0,changes.length-maximum),before:first.bytes,after:second.bytes,
    combined:origins.reduce((sum,row)=>sum+row.to-row.from,0)};
}

export function publishedCase(raw:unknown,wanted:string) {
  key(wanted);
  const index=readAwards(raw);
  if (!index.ok) return index;
  const outcome=index.outcome.find(row=>row.case===wanted)??null;
  return {ok:true as const,category:index.request.category,cutoff:index.request.cutoff,outcome,bytes:index.bytes};
}
