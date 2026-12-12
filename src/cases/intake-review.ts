import { type Category,key } from "./records.js";
import { ReviewLedger,specific } from "./review.js";
import { integer } from "../report/awards.js";
import type { Position, Snapshot } from "../intake/sources.js";

export function orphaned(input:Snapshot,asOf:number,limit:number) {
  integer(asOf,0,4_000_000_000,"case cutoff");
  integer(limit,1,300,"issue limit");
  const data=input.data.filter(row=>row.record.seen<=asOf);
  const entries=new Set(data.flatMap(row=>row.record.kind==="entry" ? [row.record.id] : []));
  const evidence=new Map<string,Map<string,Position[]>>();
  for (const row of data) {
    if (row.record.kind!=="attachment") continue;
    const group=evidence.get(row.record.entry)??new Map<string,Position[]>();
    const positions=group.get(row.record.id)??[];
    positions.push(row.position);
    group.set(row.record.id,positions);
    evidence.set(row.record.entry,group);
  }
  const issues=[];
  for (const {record,position} of data) {
    if (record.kind==="entry") continue;
    if (!entries.has(record.entry)) {
      issues.push({id:record.id,case:record.entry,proof:[position],why:"corresponding entry was not established"});
    } else if (record.kind==="review") {
      const attached=evidence.get(record.entry);
      const missing=record.attachments.filter(({id})=>!attached?.has(id)).map(row=>row.id);
      if (missing.length) issues.push({id:record.id,case:record.entry,missing,proof:[position],why:"review refers to unavailable attachments"});
    }
  }
  return {asOf,total:issues.length,issues:issues.slice(0,limit),more:Math.max(0,issues.length-limit)};
}

export function reviewCalendar(state:Snapshot,caseId:string,from:number,to:number) {
  key(caseId);
  integer(from,0,4_000_000_000-1,"case history starts");
  integer(to,from+1,4_000_000_000,"case history ends");
  const marks=new Set([from,to]);
  for (const {record} of state.data) {
    const matches=record.kind==="entry" ? record.id===caseId : record.entry===caseId;
    if (matches && from<record.seen && record.seen<to) marks.add(record.seen);
  }
  if (marks.size>300) throw new RangeError("case timeline exceeds allowed changes");
  const events=[...marks].sort((a,b)=>a-b);
  const periods=events.slice(0,-1).map((first,i)=>{
    const observed=new ReviewLedger(state,first).judge(caseId);
    return {from:first,to:events[i+1],status:observed.status,rating:observed.rating,reviewers:observed.reviewers,
      why:observed.issues.map(row=>row.reason),proof:specific([...observed.proof,...observed.issues.flatMap(row=>row.proof)])};
  });
  return {case:caseId,from,to,periods};
}

export function categoryChanges(state:Snapshot,caseId:string,cutoff:number,category:Category) {
  key(caseId);
  integer(cutoff,0,4_000_000_000,"scope cutoff");
  const eligible=[];
  const disagreed=[];
  for (const {record,position} of state.data) {
    if (record.kind!=="review" || record.entry!==caseId || record.seen>cutoff) continue;
    if (record.scope===category) eligible.push({reviewer:record.reviewer,proof:position});
    else disagreed.push({reviewer:record.reviewer,scope:record.scope,proof:position});
  }
  const judgment=new ReviewLedger(state,cutoff).judge(caseId);
  return {case:caseId,cutoff,category,registered:judgment.category,eligible,disagreed,
    active:judgment.category===category && judgment.status==="rated",proof:judgment.proof};
}
