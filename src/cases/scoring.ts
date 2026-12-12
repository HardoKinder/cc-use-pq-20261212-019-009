import { CATEGORIES,DIMENSIONS,key,type Category } from "./records.js";
import { ReviewLedger,rankings,specific } from "./review.js";
import type { Snapshot, Position } from "../intake/sources.js";
import { integer } from "../report/awards.js";

type Rank=ReturnType<typeof rankings>["winners"][number];

export function dimensionAudit(state:Snapshot,cutoff:number,caseId:string) {
  key(caseId);
  const ledger=new ReviewLedger(state,cutoff);
  const judged=ledger.judge(caseId);
  const tied=new Set(judged.proof.map(row=>[row.source,row.from,row.to,row.hash].join(":")));
  const decisions:{reviewer:string;marks:number[];position:Position}[]=[];
  const counted=new Set<string>();
  for (const {record,position} of state.data) {
    if (record.kind!=="review" || record.entry!==caseId || record.seen>cutoff || !tied.has([position.source,position.from,position.to,position.hash].join(":"))) continue;
    if (counted.has(record.reviewer)) continue;
    counted.add(record.reviewer);
    decisions.push({reviewer:record.reviewer,marks:record.marks,position});
  }
  const summary=DIMENSIONS.map((name,index)=>{
    const marks=decisions.map(row=>row.marks[index]);
    return {name,minimum:marks.length ? Math.min(...marks) : null,maximum:marks.length ? Math.max(...marks) : null,
      mean:marks.length ? marks.reduce((sum,value)=>sum+value,0)/marks.length : null};
  });
  return {case:caseId,cutoff,eligible:judged.status==="rated",summary,reviewers:decisions,issues:judged.issues};
}

export function thresholds(state:Snapshot,category:Category,cutoff:number,threshold:number,maximum:number) {
  integer(threshold,0,100,"threshold");
  integer(maximum,1,200,"case report count");
  const considered=rankings(new ReviewLedger(state,cutoff),category);
  const chosen=considered.winners.filter(row=>row.rating!>=threshold);
  const displaced=considered.winners.filter(row=>row.rating!<threshold);
  const rows=(data:Rank[])=>data.slice(0,maximum).map(row=>({case:row.case,rating:row.rating,rank:row.rank,proof:row.proof}));
  return {category,cutoff,threshold,met:chosen.length,below:displaced.length,qualified:rows(chosen),unqualified:rows(displaced),
    pending:considered.held.map(row=>row.case)};
}

export function boundaryCases(state:Snapshot,category:Category,cutoff:number,position:number) {
  integer(position,1,180,"award boundary");
  const data=rankings(new ReviewLedger(state,cutoff),category);
  const row=data.winners[position-1];
  if (!row) return {available:false as const,position,ranked:data.winners.length};
  const tied=data.winners.filter(item=>item.rating===row.rating);
  const earlier=data.winners.filter(item=>item.rating!>row.rating!);
  const later=data.winners.filter(item=>item.rating!<row.rating!);
  const residue=position-earlier.length;
  return {available:true as const,position,rating:row.rating,earlier:earlier.length,later:later.length,
    tieAtBoundary:residue<tied.length,remaining:residue,cases:tied.map(item=>item.case),proof:specific(tied.flatMap(row=>row.proof))};
}

export function regionOverview(state:Snapshot,cutoff:number,maximum:number) {
  integer(maximum,1,160,"regions shown");
  const known=new ReviewLedger(state,cutoff);
  const boundaries=new Map<string,{area:string;entries:Set<string>;rated:number;pending:number;groups:Map<Category,number>;proof:Position[]}>();
  const declarations=state.data.filter(item=>item.record.kind==="entry" && item.record.seen<=cutoff);
  const locations=new Map<string,Set<string>>();
  for (const {record,position} of declarations) {
    if (record.kind!=="entry") continue;
    const row=boundaries.get(record.area)??{area:record.area,entries:new Set(),rated:0,pending:0,groups:new Map<Category,number>(),proof:[] as Position[]};
    row.entries.add(record.id);
    row.proof.push(position);
    boundaries.set(record.area,row);
    const where=locations.get(record.id)??new Set<string>();
    where.add(record.area);
    locations.set(record.id,where);
  }
  const uncertain=[];
  for (const [caseId,areas] of locations) {
    if (areas.size!==1) {
      uncertain.push({case:caseId,areas:[...areas].sort()});
      continue;
    }
    const group=boundaries.get([...areas][0])!;
    const caseValue=known.judge(caseId);
    group.pending+=Number(caseValue.status==="pending");
    group.rated+=Number(caseValue.status==="rated");
    if (caseValue.category) group.groups.set(caseValue.category,(group.groups.get(caseValue.category)??0)+1);
  }
  const all=[...boundaries.values()].sort((a,b)=>a.area.localeCompare(b.area,"en")).map(row=>({
    region:row.area,present:row.entries.size,rated:row.rated,pending:row.pending,
    types:CATEGORIES.map(category=>({category,items:row.groups.get(category)??0})),evidence:specific(row.proof),
  }));
  return {cutoff,total:all.length,regions:all.slice(0,maximum),uncertain};
}
