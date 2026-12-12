import { key, type Category } from "../cases/records.js";
import { ReviewLedger,rankings,specific } from "../cases/review.js";
import { integer } from "./awards.js";
import type { Position, Snapshot } from "../intake/sources.js";

export function workload(state:Snapshot,asOf:number,limit:number) {
  integer(asOf,0,4_000_000_000,"workload cutoff");
  integer(limit,1,250,"displayed reviewers");
  const all=new Map<string,{reviewer:string;total:number;cases:Set<string>;groups:Set<Category>;evidence:Position[]}>();
  for (const {record,position} of state.data) {
    if (record.kind!=="review" || record.seen>asOf) continue;
    const row=all.get(record.reviewer)??{reviewer:record.reviewer,total:0,cases:new Set(),groups:new Set(),evidence:[]};
    row.total++;
    row.cases.add(record.entry);
    row.groups.add(record.scope);
    row.evidence.push(position);
    all.set(record.reviewer,row);
  }
  const ordered=[...all.values()].sort((a,b)=>b.cases.size-a.cases.size||a.reviewer.localeCompare(b.reviewer,"en"));
  const presented=ordered.slice(0,limit).map(row=>({reviewer:row.reviewer,total:row.total,cases:[...row.cases].sort(),
    groups:[...row.groups].sort(),evidence:specific(row.evidence)}));
  return {asOf,reviewers:ordered.length,presented,omitted:Math.max(0,ordered.length-limit)};
}

export function withoutReviewer(state:Snapshot,reviewer:string,group:Category,asOf:number) {
  key(reviewer);
  const before=rankings(new ReviewLedger(state,asOf),group);
  const trimmed={...state,data:state.data.filter(row=>row.record.kind!=="review" || row.record.reviewer!==reviewer)};
  const after=rankings(new ReviewLedger(trimmed,asOf),group);
  const fresh=new Map(after.winners.map(row=>[row.case,row]));
  const changed=before.winners.flatMap(row=>{
    const latest=fresh.get(row.case);
    if (latest?.rating===row.rating && latest.rank===row.rank && latest.reviewers===row.reviewers) return [];
    return [{case:row.case,old:row.rating,new:latest?.rating??null,rank:row.rank,currentRank:latest?.rank??null,
      proof:specific([...row.proof,...(latest?.proof??[])])}];
  });
  const lost=after.held.filter(item=>before.winners.some(row=>row.case===item.case));
  return {reviewer,group,asOf,previous:before.winners.length,current:after.winners.length,changed,lost:lost.map(row=>row.case)};
}

export function meeting(state:Snapshot, group:Category, cutoff:number, begin:number,end:number, max:number) {
  integer(begin,0,cutoff,"review meeting starts");
  integer(end,begin+1,4_000_000_000,"review meeting ends");
  integer(max,1,200,"case presentation limit");
  const observed=rankings(new ReviewLedger(state,cutoff),group);
  const proofs=new Set(observed.winners.flatMap(row=>row.proof).map(item=>item.source+":"+item.from+":"+item.hash));
  const identified=new Map<string,{case:string;earliest:number;latest:number;reviewers:Set<string>;proof:Position[]}>();
  let included=0;
  for (const {record,position} of state.data) {
    if (record.kind!=="review" || record.scope!==group || record.seen<begin || record.seen>=end
        || !proofs.has(position.source+":"+position.from+":"+position.hash)) continue;
    const row=identified.get(record.entry)??{case:record.entry,earliest:record.seen,latest:record.seen,reviewers:new Set(),proof:[]};
    row.earliest=Math.min(row.earliest,record.seen);
    row.latest=Math.max(row.latest,record.seen);
    row.reviewers.add(record.reviewer);
    row.proof.push(position);
    identified.set(record.entry,row);
    included++;
  }
  const roster=[...identified.values()].sort((a,b)=>a.earliest-b.earliest || a.case.localeCompare(b.case,"en"))
    .map(row=>({...row,reviewers:[...row.reviewers].sort(),proof:specific(row.proof)}));
  return {group,cutoff,begin,end,votes:included,total:roster.length,roster:roster.slice(0,max),omitted:Math.max(0,roster.length-max)};
}
