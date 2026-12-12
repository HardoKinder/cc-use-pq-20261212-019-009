import { type Attachment, type Category, type Entry, type Record, type Review } from "./records.js";
import type { Position, Snapshot } from "../intake/sources.js";

type Observed<T>={record:T;proof:Position[]};
type Question={reason:string;ids:string[];proof:Position[]};
type Result={case:string;category:Category|null;status:"pending"|"rated";reviewers:number;rating:number|null;issues:Question[];proof:Position[]};

function group<T>(options:Observed<T>[]) {
  const known=new Map<string,Observed<T>>();
  for (const {record,proof} of options) {
    const text=JSON.stringify(record);
    const branch=known.get(text)??{record,proof:[]};
    branch.proof.push(...proof);
    known.set(text,branch);
  }
  return [...known.values()];
}

export function specific(items:Iterable<Position>) {
  const found=new Map<string,Position>();
  for (const row of items) found.set([row.source,row.from,row.to,row.hash].join(":"),row);
  return [...found.values()].sort((a,b)=>a.source.localeCompare(b.source,"en")||a.from-b.from||a.to-b.to);
}

export class ReviewLedger {
  private readonly entries=new Map<string,Observed<Entry>[]>();
  private readonly attachments=new Map<string,Observed<Attachment>[]>();
  private readonly ratings=new Map<string,Observed<Review>[]>();

  constructor(store:Snapshot,readonly cutoff:number) {
    if (!Number.isSafeInteger(cutoff) || cutoff<0 || cutoff>4_000_000_000) throw new RangeError("invalid observation cutoff");
    function insert<T extends Record>(index:Map<string,Observed<T>[]>,key:string,record:T,position:Position) {
      const found=index.get(key)??[];
      found.push({record,proof:[position]});
      index.set(key,found);
    }
    for (const {record,position} of store.data) {
      if (record.seen>cutoff) continue;
      if (record.kind==="entry") insert(this.entries,record.id,record,position);
      else if (record.kind==="attachment") insert(this.attachments,record.entry,record,position);
      else insert(this.ratings,record.entry,record,position);
    }
  }

  cases() { return [...this.entries.keys()].sort(); }

  judge(key:string):Result {
    const items=group(this.entries.get(key)??[]);
    const output:Result={case:key,category:null,status:"pending",reviewers:0,rating:null,issues:[],proof:[]};
    function note(reason:string,ids:string[],proof:Position[]) {
      output.issues.push({reason,ids,proof:specific(proof)});
    }
    if (items.length!==1) {
      note("case entry is absent or inconsistent",[key],items.flatMap(row=>row.proof));
      return output;
    }
    const entry=items[0].record;
    output.category=entry.category;
    output.proof.push(...items[0].proof);
    const documents=this.attachments.get(key)??[];
    const selected=new Map<string,Observed<Attachment>>();
    for (const id of entry.attachments) {
      const matches=documents.filter(item=>item.record.id===id && item.record.seen>=entry.submitted);
      const revision=matches.reduce((max,row)=>Math.max(max,row.record.revision),0);
      const available=group(matches.filter(row=>row.record.revision===revision));
      if (available.length!==1) {
        note(available.length ? "attachment has conflicting same-revision copies" : "attachment could not be verified",[id],
          available.flatMap(row=>row.proof));
      } else selected.set(id,available[0]);
    }
    if (selected.size!==entry.attachments.length) return output;
    const byReviewer=new Map<string,Observed<Review>[]>();
    for (const row of this.ratings.get(key)??[]) {
      const s=row.record;
      if (s.scope!==entry.category || s.seen<entry.submitted) {
        note("review is outside the case area or time",[s.id],row.proof);
        continue;
      }
      const all=byReviewer.get(s.reviewer)??[];
      all.push(row);
      byReviewer.set(s.reviewer,all);
    }
    const accepted=[];
    for (const [name,grouped] of byReviewer) {
      const newest=Math.max(...grouped.map(row=>row.record.seen));
      const latest=group(grouped.filter(row=>row.record.seen===newest));
      if (latest.length!==1) {
        note("same reviewer has inconsistent ratings",[name],latest.flatMap(row=>row.proof));
        continue;
      }
      const vote=latest[0];
      const supported=vote.record.attachments.every(({id,revision})=>{
        const source=selected.get(id)?.record;
        return source && source.revision===revision && source.seen<=newest;
      });
      if (vote.record.attachments.length!==selected.size || !supported) {
        note("review does not refer to the accepted attachments",[name],vote.proof);
        continue;
      }
      accepted.push(vote.record.marks);
      output.proof.push(...vote.proof);
    }
    for (const row of selected.values()) for (const p of row.proof) output.proof.push(p);
    output.proof=specific(output.proof);
    output.reviewers=accepted.length;
    if (accepted.length<2) {
      note("fewer than two independent reviewers",[key],output.proof);
      return output;
    }
    output.rating=accepted.reduce((sum,marks)=>sum+marks.reduce((total,value)=>total+value,0),0);
    output.rating/=accepted.length*4;
    output.status="rated";
    return output;
  }
}

export function rankings(ledger:ReviewLedger,scope:Category) {
  const collection=ledger.cases().map(key=>ledger.judge(key)).filter(row=>row.category===scope);
  const held=collection.filter(row=>row.status==="pending");
  const winners=collection.filter(row=>row.status==="rated").sort((a,b)=>b.rating!-a.rating! || a.case.localeCompare(b.case,"en"));
  let rank=0;
  return {scope,cutoff:ledger.cutoff,held,winners:winners.map((row,i)=>{
    if (i===0 || winners[i-1].rating!==row.rating) rank=i+1;
    return {...row,rank};
  })};
}
