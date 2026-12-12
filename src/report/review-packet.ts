import type { Position, Snapshot } from "../intake/sources.js";
import { ArrayStream, hash } from "../intake/array-stream.js";
import { classify, key, object } from "../cases/records.js";
import { ReviewLedger, specific } from "../cases/review.js";
import { integer } from "./awards.js";

const LIMIT = 1024 * 1024;
const MAX_RECORD_BYTES = 48 * 1024;
const MAX_ITEMS = 1800;
type Reader = (position: Position) => Promise<Buffer | null>;
type Proof = {position: Position; data: string};

type Decision = ReturnType<ReviewLedger["judge"]>;
type Output = {
  category: Decision["category"];
  rating: Decision["rating"];
  status: Decision["status"];
  reviewers: Decision["reviewers"];
  issues: {reason: string; ids: string[]}[];
};

function summary(result: Decision): Output {
  const {category, rating, status, reviewers, issues} = result;
  return {category, rating, status, reviewers, issues: issues.map(({reason, ids}) => ({reason, ids}))};
}

function recordMatches(raw: Buffer, position: Position) {
  return raw.length === position.to - position.from && hash(raw) === position.hash;
}

function selectedProof(snapshot: Snapshot, id: string, cutoff: number) {
  const records = snapshot.data.filter(({record}) =>
    record.seen <= cutoff && (record.kind === "entry" ? record.id === id : record.entry === id),
  );
  const positions = specific(records.map(record => record.position));
  const bytes = positions.reduce((count, position) => count + position.to - position.from, 0);
  return {positions, bytes};
}

export async function issueReviewPacket(
  snapshot: Snapshot,
  id: string,
  cutoff: number,
  budget: number,
  read: Reader,
) {
  key(id);
  integer(budget, 1, LIMIT, "independent review packet budget");
  const result = new ReviewLedger(snapshot, cutoff).judge(id);
  const decision = summary(result);
  const {positions, bytes} = selectedProof(snapshot, id, cutoff);
  if (positions.length === 0) {
    return {ready: false as const, reason: "no observed evidence for case", decision};
  }
  if (positions.length > MAX_ITEMS || bytes > budget) {
    return {ready: false as const, reason: "complete case proof exceeds the allowance", decision, bytes};
  }

  const packets: Proof[] = [];
  for (const position of positions) {
    const bytes = await read(position);
    if (bytes === null || !recordMatches(bytes, position)) {
      return {ready: false as const, reason: "case evidence no longer matches", decision, position};
    }
    packets.push({position, data: bytes.toString("base64")});
  }
  const packet = {format: "CASE-REVIEW-1", id, cutoff, decision, packets, bytes};
  const resultPacket = {...packet, digest: hash(Buffer.from(JSON.stringify(packet)))};
  verifyReviewPacket(resultPacket);
  return {ready: true as const, packet: resultPacket};
}

type PacketContent = Pick<Snapshot, "data"> & {positions: Position[]; bytes: number; proof: Proof[]};
function locate(raw: unknown): Position {
  const data = object(raw, ["source", "from", "to", "hash"]);
  const source = key(data.source);
  const from = integer(data.from, 0, 10 * 1024 * 1024 - 1, "packet evidence start");
  const to = integer(data.to, from + 1, Math.min(10 * 1024 * 1024, from + MAX_RECORD_BYTES), "packet evidence end");
  if (typeof data.hash !== "string" || !/^[a-f0-9]{64}$/.test(data.hash)) {
    throw new RangeError("packet evidence digest is invalid");
  }
  return {source, from, to, hash: data.hash};
}

function recover(content: PacketContent, raw: unknown, id: string, cutoff: number, budget: number) {
  const cell = object(raw, ["position", "data"]);
  const position = locate(cell.position);
  const size = position.to - position.from;
  if (content.bytes + size > budget || typeof cell.data !== "string" || cell.data.length !== Math.ceil(size / 3) * 4) {
    throw new RangeError("packet record exceeds its declared allowance");
  }
  const encoded = cell.data;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded || !recordMatches(bytes, position)) {
    throw new RangeError("packet record differs from its evidence");
  }
  const parsed: Snapshot["data"] = [];
  const parser = new ArrayStream(classify, event => {
    if (event.status === "issue") throw new RangeError("packet record is incomplete: " + event.message);
    if (event.record.seen > cutoff || (event.record.kind === "entry" ? event.record.id : event.record.entry) !== id) {
      throw new RangeError("packet record is outside the case and cutoff");
    }
    parsed.push({record: event.record, position});
  });
  parser.push(Buffer.of(91));
  parser.push(bytes);
  parser.push(Buffer.of(93));
  parser.end();
  if (parsed.length !== 1) throw new RangeError("packet range must contain one record");
  content.data.push(...parsed);
  content.bytes += size;
  content.positions.push(position);
  content.proof.push({position, data: encoded});
}

export function verifyReviewPacket(raw: unknown) {
  const input = object(raw, ["format", "id", "cutoff", "decision", "packets", "bytes", "digest"]);
  if (input.format !== "CASE-REVIEW-1" || !Array.isArray(input.packets) ||
      input.packets.length === 0 || input.packets.length > MAX_ITEMS) {
    throw new RangeError("unsupported review packet");
  }
  const id = key(input.id);
  const cutoff = integer(input.cutoff, 0, 4_000_000_000, "packet cutoff");
  const budget = integer(input.bytes, 1, LIMIT, "reported proof allowance");
  const content: PacketContent = {data: [], bytes: 0, positions: [], proof: []};
  for (const item of input.packets) recover(content, item, id, cutoff, budget);
  if (content.bytes !== budget || JSON.stringify(specific(content.positions)) !== JSON.stringify(content.positions)) {
    throw new RangeError("packet has duplicate, unordered or missing evidence");
  }
  const decision = summary(new ReviewLedger({
    data: content.data, bytes: content.bytes, notices: [], files: [],
  }, cutoff).judge(id));
  if (JSON.stringify(input.decision) !== JSON.stringify(decision)) {
    throw new RangeError("packet decision differs from the verified case result");
  }
  const body = {format: input.format, id, cutoff, decision, packets: content.proof, bytes: budget};
  if (input.digest !== hash(Buffer.from(JSON.stringify(body)))) {
    throw new RangeError("packet checksum differs");
  }
  return {id, cutoff, decision, bytes: budget, positions: content.positions};
}
