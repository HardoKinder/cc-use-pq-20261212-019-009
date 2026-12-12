export const DIMENSIONS=["novelty","operations","replication","reach"] as const;
export const CATEGORIES=["DEMO","PILOT","FUSION"] as const;
export type Category=typeof CATEGORIES[number];
type Common={id:string;seen:number};
export type Entry=Common & {kind:"entry";area:string;category:Category;submitted:number;name:string;attachments:string[]};
export type Attachment=Common & {kind:"attachment";entry:string;revision:number;fingerprint:string;description:string};
export type Citation={id:string;revision:number};
export type Review=Common & {kind:"review";entry:string;reviewer:string;scope:Category;marks:number[];attachments:Citation[]};
export type Record=Entry|Attachment|Review;

export function object(raw:unknown,labels:string[]) {
  if (!raw || typeof raw!=="object" || Array.isArray(raw) || Object.keys(raw).length!==labels.length
     || !labels.every(x=>Object.hasOwn(raw,x))) throw new TypeError("unknown case sheet fields");
  return raw as {[name:string]:unknown};
}
export function key(raw:unknown) {
  if (typeof raw!=="string" || !/^[A-Z][A-Z0-9_-]{0,36}$/.test(raw)) throw new RangeError("element has invalid identification");
  return raw;
}
function number(raw:unknown, least:number,most:number,description:string) {
  if (typeof raw!=="number" || !Number.isSafeInteger(raw) || raw<least || raw>most) throw new RangeError(description+" outside limits");
  return raw;
}
function printable(raw:unknown,size:number) {
  if (typeof raw!=="string" || !raw.trim() || /[\p{Cc}\p{Cs}]/u.test(raw) || Buffer.byteLength(raw)>size) {
    throw new RangeError("case description is incomplete or too long");
  }
  return raw;
}
function scope(raw:unknown) {
  if (raw!=="DEMO" && raw!=="PILOT" && raw!=="FUSION") throw new RangeError("unrecognized eligibility category");
  return raw;
}
function refs(raw:unknown,cap:number) {
  if (!Array.isArray(raw) || !raw.length || raw.length>cap) throw new RangeError("attachment list outside allowance");
  const result=raw.map(key);
  if (new Set(result).size!==result.length) throw new RangeError("attachment references are duplicated");
  return result.sort();
}
function citations(raw:unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length>20) throw new RangeError("review evidence list outside allowance");
  const entries=raw.map(item=>{
    const row=object(item,["id","revision"]);
    return {id:key(row.id),revision:number(row.revision,1,1000,"cited revision")};
  });
  if (new Set(entries.map(row=>row.id)).size!==entries.length) throw new RangeError("review evidence is repeated");
  return entries.sort((a,b)=>a.id.localeCompare(b.id,"en"));
}
function unseen(row:{[x:string]:unknown}) {
  return {id:key(row.id),seen:number(row.seen,0,4_000_000_000,"receipt minute")};
}

export function classify(raw:unknown):Record {
  const kind=(raw as null|{kind?:unknown})?.kind;
  switch (kind) {
    case "entry": {
      const r=object(raw,["id","seen","kind","area","category","submitted","name","attachments"]);
      const base=unseen(r);
      return {kind,...base,area:key(r.area),category:scope(r.category),submitted:number(r.submitted,0,base.seen,"entry time"),
        name:printable(r.name,400),attachments:refs(r.attachments,20)};
    }
    case "attachment": {
      const r=object(raw,["id","seen","kind","entry","revision","fingerprint","description"]);
      if (typeof r.fingerprint!=="string" || !/^[a-f0-9]{64}$/.test(r.fingerprint)) throw new RangeError("invalid attachment fingerprint");
      return {kind,...unseen(r),entry:key(r.entry),revision:number(r.revision,1,1000,"attachment revision"),
        fingerprint:r.fingerprint,description:printable(r.description,1200)};
    }
    case "review": {
      const r=object(raw,["id","seen","kind","entry","reviewer","scope","marks","attachments"]);
      if (!Array.isArray(r.marks) || r.marks.length!==DIMENSIONS.length) throw new RangeError("review must have four marks");
      return {kind,...unseen(r),entry:key(r.entry),reviewer:key(r.reviewer),scope:scope(r.scope),
        marks:r.marks.map(value=>number(value,0,100,"review marks")),attachments:citations(r.attachments)};
    }
    default: throw new RangeError("unknown case record");
  }
}
