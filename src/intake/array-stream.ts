import { createHash } from "node:crypto";

const LIMIT=10*1024*1024;
const MAX_RECORD=48*1024;
const MAX_COUNT=16000;
const utf8=new TextDecoder("utf-8",{fatal:true});
type Span={from:number;to:number;hash:string};
export type Packet<T> =
  | {status:"decoded";record:T;span:Span}
  | {status:"issue";from:number;to:number;message:string};
type State="opening"|"start"|"object"|"delimiter"|"after-comma"|"closed"|"halted";

function white(byte:number) {
  return byte===0x20 || byte===0x09 || byte===0x0a || byte===0x0d;
}

export function hash(data:Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

export class ArrayStream<T> {
  private state:State="opening";
  private offset=0;
  private start=0;
  private recordCount=0;
  private readonly scratch=Buffer.alloc(MAX_RECORD);
  private used=0;
  private readonly nesting:number[]=[];
  private quoted=false;
  private escaped=false;
  private ended=false;

  constructor(private readonly classify:(entry:unknown)=>T,private readonly notify:(value:Packet<T>)=>void) {}

  private fail(message:string,from=this.start) {
    this.state="halted";
    this.notify({status:"issue",from,to:this.offset,message});
  }

  private data(byte:number) {
    if (this.used===MAX_RECORD) {
      this.fail("case object exceeds retained byte allowance");
      return;
    }
    this.scratch[this.used++]=byte;
    if (this.quoted) {
      if (this.escaped) this.escaped=false;
      else if (byte===0x5c) this.escaped=true;
      else if (byte===0x22) this.quoted=false;
      return;
    }
    if (byte===0x22) {
      this.quoted=true;
    } else if (byte===0x7b || byte===0x5b) {
      if (this.nesting.length===32) {
        this.fail("case object exceeds supported nesting");
        return;
      }
      this.nesting.push(byte===0x7b ? 0x7d : 0x5d);
    } else if (byte===0x7d || byte===0x5d) {
      if (this.nesting.pop()!==byte) this.fail("case object has conflicting delimiters");
      else if (!this.nesting.length) this.closeRecord();
    }
  }

  private closeRecord() {
    const raw=this.scratch.subarray(0,this.used);
    const from=this.start,to=this.offset;
    this.state="delimiter";
    this.used=0;
    this.recordCount++;
    let record:T;
    try {
      record=this.classify(JSON.parse(utf8.decode(raw)) as unknown);
    } catch(error) {
      if (!(error instanceof RangeError || error instanceof SyntaxError || error instanceof TypeError)) throw error;
      this.notify({status:"issue",from,to,message:error.message});
      return;
    }
    this.notify({status:"decoded",record,span:{from,to,hash:hash(raw)}});
  }

  push(bytes:Uint8Array) {
    if (this.ended) throw new Error("intake already finished");
    for (const byte of bytes) {
      if (this.state==="halted") break;
      if (this.offset===LIMIT) {
        this.fail("case intake exceeds source byte allowance",this.state==="object" ? this.start : this.offset);
        break;
      }
      const actual=this.offset++;
      if (this.state==="object") {
        this.data(byte);
        continue;
      }
      if (white(byte)) continue;
      if (this.state==="opening" && byte===0x5b) this.state="start";
      else if ((this.state==="start" || this.state==="delimiter") && byte===0x5d) this.state="closed";
      else if (this.state==="delimiter" && byte===0x2c) this.state="after-comma";
      else if ((this.state==="start" || this.state==="after-comma") && byte===0x7b) {
        if (this.recordCount===MAX_COUNT) {
          this.fail("case object count exceeds intake allowance",actual);
          break;
        }
        this.state="object";
        this.start=actual;
        this.data(byte);
      } else this.fail(this.state==="closed" ? "unexpected text after case packet" : "expected a case object boundary",actual);
    }
  }

  end() {
    if (this.ended) return;
    this.ended=true;
    if (this.state!=="closed" && this.state!=="halted") {
      this.fail("case packet ended before its closing boundary",this.state==="object" ? this.start : this.offset);
    }
  }
}
