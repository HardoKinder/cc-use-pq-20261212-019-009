import { key } from "../cases/records.js";
import { ReviewLedger, specific } from "../cases/review.js";
import { integer } from "./awards.js";
import type { Position, Snapshot } from "../intake/sources.js";
import { hash } from "../intake/array-stream.js";

type Read = (position: Position) => Promise<Buffer | null>;
type Missing = {position: Position; reason: "over budget" | "source bytes unavailable"};
type ProofState = {totalBytes: number; used: number; checked: Position[]; missing: Missing[]};

function evidenceForCase(state: Snapshot, id: string, cutoff: number) {
  const ledger = new ReviewLedger(state, cutoff);
  const decision = ledger.judge(id);
  const recordPositions = specific([
    ...decision.proof,
    ...decision.issues.flatMap(issue => issue.proof),
  ]);
  return {decision, recordPositions};
}

export async function auditCase(
  state: Snapshot,
  id: string,
  cutoff: number,
  maxBytes: number,
  read: Read,
) {
  key(id);
  integer(maxBytes, 1, 2 * 1024 * 1024, "evidence allowance");
  const {decision, recordPositions} = evidenceForCase(state, id, cutoff);
  const facts: ProofState = {totalBytes: 0, used: 0, checked: [], missing: []};
  for (const position of recordPositions) {
    const length = position.to - position.from;
    facts.totalBytes += length;
    if (facts.used + length > maxBytes) {
      facts.missing.push({position, reason: "over budget"});
      continue;
    }
    const source = await read(position);
    if (source === null || source.length !== length || hash(source) !== position.hash) {
      facts.missing.push({position, reason: "source bytes unavailable"});
    } else {
      facts.used += length;
      facts.checked.push(position);
    }
  }

  return {
    case: id,
    cutoff,
    status: decision.status,
    group: decision.category,
    rankable: decision.rating !== null,
    issues: decision.issues.map(({reason, ids}) => ({reason, ids})),
    verified: facts.checked.length > 0 && facts.missing.length === 0,
    ...facts,
  };
}

export function ceremonyWindow(
  state: Snapshot,
  ids: string[],
  begin: number,
  end: number,
  cap: number,
) {
  integer(begin, 0, 4_000_000_000, "ceremony opens");
  integer(end, begin, 4_000_000_000, "ceremony closes");
  integer(cap, 1, 250, "case display limit");
  if (ids.length === 0 || ids.length > cap) throw new RangeError("case readership outside allowance");
  const cases = [...new Set(ids.map(key))].sort();
  if (cases.length !== ids.length) throw new RangeError("case list has duplicate identifiers");

  const first = new ReviewLedger(state, begin);
  const last = new ReviewLedger(state, end);
  const matters = cases.map(id => {
    const initial = first.judge(id);
    const current = last.judge(id);
    return {
      case: id,
      before: {status: initial.status, category: initial.category, rating: initial.rating},
      after: {status: current.status, category: current.category, rating: current.rating},
      disappeared: initial.status === "rated" && current.status === "pending",
      moved: initial.category !== current.category,
      proof: specific([...initial.proof, ...current.proof, ...current.issues.flatMap(issue => issue.proof)]),
    };
  });
  return {
    begin, end, matters,
    canKeepOrder: matters.every(item => !item.moved && item.before.rating === item.after.rating),
    requiresReview: matters.filter(item => item.after.status === "pending").map(item => item.case),
  };
}
