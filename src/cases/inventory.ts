import { CATEGORIES, key, type Category } from "./records.js";
import { ReviewLedger,rankings,specific } from "./review.js";
import { integer } from "../report/awards.js";
import type { Snapshot, Position } from "../intake/sources.js";

export function statistics(state:Snapshot,cutoff:number) {
  const ledger=new ReviewLedger(state,cutoff);
  const groups=new Map<Category,{open:number;accepted:number;reviewers:number;proof:Position[]}>();
  for (const sector of CATEGORIES) groups.set(sector,{open:0,accepted:0,reviewers:0,proof:[]});
  const undecidable=[];
  for (const value of ledger.cases()) {
    const result=ledger.judge(value);
    if (!result.category) {
      undecidable.push({id:value,cause:result.issues[0],proof:result.proof});
      continue;
    }
    const totals=groups.get(result.category)!;
    totals.open+=Number(result.status==="pending");
    totals.accepted+=Number(result.status==="rated");
    totals.reviewers+=result.reviewers;
    for (const row of result.proof) totals.proof.push(row);
  }
  return {cutoff,undecidable,groups:[...groups].map(([category,item])=>{
    const proof=specific(item.proof);
    return {category,open:item.open,accepted:item.accepted,reviewers:item.reviewers,physical:proof.reduce((sum,row)=>sum+row.to-row.from,0)};
  })};
}

export function docket(state:Snapshot,group:Category,cutoff:number,limit:number) {
  integer(limit,1,250,"case issue count");
  const index=new ReviewLedger(state,cutoff);
  const results=rankings(index,group);
  const questions=results.held.flatMap(item=>item.issues.map(issue=>({case:item.case,reason:issue.reason,ids:issue.ids,proof:issue.proof})));
  const reasons=new Map<string,number>();
  for (const row of questions) reasons.set(row.reason,(reasons.get(row.reason)??0)+1);
  return {group,cutoff,heldCases:results.held.length,issues:questions.length,countByReason:Object.fromEntries(reasons),
    details:questions.slice(0,limit),undisplayed:Math.max(0,questions.length-limit)};
}

export function compareCutoffs(state:Snapshot,group:Category,then:number,after:number) {
  integer(after,then,4_000_000_000,"second selection time");
  const first=rankings(new ReviewLedger(state,then),group), second=rankings(new ReviewLedger(state,after),group);
  const active=new Map(first.winners.map(row=>[row.case,row]));
  const update=new Map(second.winners.map(row=>[row.case,row]));
  const cases=[...new Set([...active.keys(),...update.keys()])].sort();
  const changed=[];
  for (const name of cases) {
    const a=active.get(name),b=update.get(name);
    if (a?.rank===b?.rank && a?.rating===b?.rating && a?.reviewers===b?.reviewers) continue;
    changed.push({case:name,rank:a?.rank??null,after:b?.rank??null,score:a?.rating??null,updated:b?.rating??null,
      proof:specific([...(a?.proof??[]),...(b?.proof??[])])});
  }
  return {group,then,after,changed,previous:active.size,current:update.size,
    outstanding:second.held.map(row=>({case:row.case,reasons:row.issues.map(item=>item.reason)}))};
}

export function attachmentIndex(state:Snapshot,caseId:string,cutoff:number,limit:number) {
  key(caseId);
  integer(cutoff,0,4_000_000_000,"document observation cutoff");
  integer(limit,1,200,"maximum document count");
  const records=new Map<string,{count:number;revisions:Map<number,{contents:Set<string>;proof:Position[]}>}>();
  for (const data of state.data) {
    if (data.record.kind!=="attachment" || data.record.entry!==caseId || data.record.seen>cutoff) continue;
    const {record,position}=data;
    const document=records.get(record.id)??{count:0,revisions:new Map()};
    const version=document.revisions.get(record.revision)??{contents:new Set(),proof:[]};
    document.count++;
    version.contents.add(record.fingerprint);
    version.proof.push(position);
    document.revisions.set(record.revision,version);
    records.set(record.id,document);
  }
  const inventory=[...records].sort(([a],[b])=>a.localeCompare(b,"en")).map(([name,line])=>({name,count:line.count,
    revisions:[...line.revisions].sort(([a],[b])=>a-b).map(([revision,content])=>({
      revision,conflicting:content.contents.size!==1,sets:content.contents.size,proof:specific(content.proof),
    }))}));
  return {case:caseId,cutoff,total:inventory.length,entries:inventory.slice(0,limit),omitted:Math.max(0,inventory.length-limit)};
}
