import type { Attachment, Category, Entry, Record, Review } from "../src/cases/records.js";
import { hash } from "../src/intake/array-stream.js";
import type { Position } from "../src/intake/sources.js";

export function application(id: string, category: Category = "PILOT", attachments: string[] = ["PLAN"]): Entry {
  return {kind: "entry", id, area: "FU", category, seen: 10, submitted: 8, name: "实训合作案例 " + id, attachments};
}

export function attachment(entry: string, revision = 1, seen = 12, id = "PLAN"): Attachment {
  return {
    kind: "attachment", id, entry, revision, seen,
    fingerprint: hash(Buffer.from(entry + id + revision)), description: "阶段 " + revision + " 的实训说明",
  };
}

export function review(
  entry: string,
  reviewer: string,
  rating: number,
  options: {seen?: number; scope?: Category; revision?: number} = {},
): Review {
  return {
    kind: "review", id: entry + "-" + reviewer, entry, reviewer,
    scope: options.scope ?? "PILOT", seen: options.seen ?? 15,
    marks: [rating, rating, rating, rating],
    attachments: [{id: "PLAN", revision: options.revision ?? 1}],
  };
}

export function complete(id: string, points = 72): Record[] {
  return [application(id), attachment(id), review(id, "ONE", points), review(id, "TWO", points + 4)];
}

export function material(records: unknown[]) {
  return Buffer.from(JSON.stringify(records));
}

export function readFrom(items: {source: string; bytes: Buffer}[]) {
  const sources = new Map(items.map(item => [item.source, item.bytes]));
  return async (position: Position) => {
    const bytes = sources.get(position.source)?.subarray(position.from, position.to);
    return bytes && hash(bytes) === position.hash ? bytes : null;
  };
}
