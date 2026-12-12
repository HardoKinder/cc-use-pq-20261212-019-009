import test from "node:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { hash } from "../src/intake/array-stream.js";
import { load } from "../src/intake/sources.js";
import { exportAwards, inspectAwards, readAwards } from "../src/report/awards.js";
import { compareArchives, publishedCase, reconsider } from "../src/report/change-notice.js";
import { allocate, pickup } from "../src/report/dispatch.js";
import { issueReviewPacket, verifyReviewPacket } from "../src/report/review-packet.js";
import { saveReviewPacket, verifySavedReviewPacket } from "../src/report/save-packet.js";
import { application, attachment, complete, material, readFrom, review } from "../examples/cases.js";

const request = {category: "PILOT", cutoff: 19, maximum: 12};
const limited = {category: "PILOT", cutoff: 19, maximum: 1};

function fixture(records: unknown[], block = 8) {
  const sources = [{source: "PACKET", bytes: material(records)}];
  return {state: load(sources, block), read: readFrom(sources), sources};
}

test("one source byte below the independently verified archive fails issuance", async () => {
  const {state, read} = fixture(complete("A"));
  const offer = await exportAwards(state, request, 8192, read);
  assert.equal(offer.ready, true);
  if (!offer.ready) throw Error("expected a valid award receipt");
  const exact = await exportAwards(state, request, offer.receipt.bytes, read);
  const short = await exportAwards(state, request, offer.receipt.bytes - 1, read);
  assert.deepEqual(exact, offer);
  assert.equal(short.ready, false);
  assert.equal(readAwards(offer.receipt).ok, true);
  assert.equal((await inspectAwards(offer.receipt, read)).ok, true);
});

test("issued data can be checked when original disk evidence is unavailable", async () => {
  const {state, read} = fixture(complete("A"));
  const offer = await exportAwards(state, request, 8192, read);
  if (!offer.ready) throw Error("expected a valid award receipt");
  const inspection = await inspectAwards(offer.receipt, async () => null);
  assert.equal(readAwards(offer.receipt).ok, true);
  assert.equal(inspection.ok, false);
  assert.ok("missing" in inspection && inspection.missing.length === 4);
});

test("changed result, proof bytes and proof order cannot validate", async () => {
  const {state, read} = fixture(complete("A"));
  const offered = await exportAwards(state, request, 8192, read);
  if (!offered.ready) throw Error("expected a valid award receipt");
  const evidence = offered.receipt.evidence;
  assert.throws(() => readAwards({...offered.receipt, evidence: [...evidence].reverse()}), /order/);
  const cells = [{...evidence[0], data: "a".repeat(evidence[0].data.length)}, ...evidence.slice(1)];
  assert.throws(() => readAwards({...offered.receipt, evidence: cells}), /different bytes/);
  const altered = {...offered.receipt, outcome: [{...offered.receipt.outcome[0], rating: 99}]};
  assert.equal(readAwards(altered).ok, false);
});

test("competition ties remain included even at a one-rank cutoff", async () => {
  const {state, read} = fixture([...complete("A"), ...complete("B"), ...complete("C", 61)]);
  const offered = await exportAwards(state, limited, 8192, read);
  if (!offered.ready) throw Error("expected a valid award receipt");
  assert.deepEqual(offered.receipt.outcome.map(row => row.case), ["A", "B"]);
  assert.ok(readAwards(offered.receipt).ok);
  const found = publishedCase(offered.receipt, "C");
  assert.ok(found.ok && found.outcome === null);
});

test("reevaluation preserves earlier published proof while using new review votes", async () => {
  const records = [...complete("A"), attachment("A", 2, 22), review("A", "ONE", 65, {seen: 25, revision: 2}),
    review("A", "TWO", 67, {seen: 26, revision: 2})];
  const {state, read} = fixture(records);
  const published = await exportAwards(state, request, 8192, read);
  if (!published.ready) throw Error("expected original receipt");
  const update = await reconsider(state, published.receipt, 25, 8192, read);
  assert.ok(update.usable && update.originalVerified);
  assert.equal(update.after, 0);
  assert.equal(update.changes[0].before, 74);
  assert.equal(update.changes[0].after, null);
  const restored = await reconsider(state, published.receipt, 26, 8192, read);
  assert.ok(restored.usable && restored.ready.ready);
  if (!restored.usable || !restored.ready.ready) throw Error("expected updated receipt");
  const difference = compareArchives(published.receipt, restored.ready.receipt, 1);
  assert.ok(difference.comparable);
  assert.equal(difference.changes[0].upcoming?.rating, 66);
});

test("distribution under limited capacity keeps whole verified deliveries", async () => {
  const {state, read} = fixture(complete("A"));
  const offer = await exportAwards(state, request, 8192, read);
  if (!offer.ready) throw Error("expected a valid award receipt");
  const [first, second] = ["EAST", "WEST"].map(office => ({office, selection: request}));
  const delivery = await allocate(state, [first, second], offer.receipt.bytes, read);
  assert.equal(delivery.delivered.length, 1);
  assert.equal(delivery.withheld.length, 1);
  assert.equal(pickup(delivery, "EAST").available, true);
  assert.equal(pickup(delivery, "WEST").available, false);
  assert.throws(() => pickup({...delivery, consumed: 0}, "EAST"), /checksum/);
});

test("a pending case can be independently reviewed without making an award", async () => {
  const {state, read} = fixture([application("A"), attachment("A"), review("A","ONE",70)]);
  const proof = await issueReviewPacket(state, "A", 19, 8192, read);
  if (!proof.ready) throw Error("expected complete pending-case facts");
  const result = verifyReviewPacket(proof.packet);
  assert.equal(result.decision.status, "pending");
  assert.equal(result.decision.reviewers, 1);
  assert.equal(result.positions.length, 3);
  const limited = await issueReviewPacket(state, "A", 19, proof.packet.bytes - 1, read);
  assert.equal(limited.ready, false);
  assert.equal((await exportAwards(state, request, 8192, read)).ready, false);
});

test("another case or later source record does not enter the review packet", async () => {
  const records = [...complete("A"), ...complete("B"),
    review("A", "ONE", 78, {seen: 30})];
  const {state, read} = fixture(records);
  const proof = await issueReviewPacket(state, "A", 19, 8192, read);
  if (!proof.ready) throw Error("expected independently verified case facts");
  assert.equal(proof.packet.packets.length, 4);
  const swapped = {...proof.packet, id: "B"};
  const {digest: _old, ...body} = swapped;
  const stamped = {...body, digest: hash(Buffer.from(JSON.stringify(body)))};
  assert.throws(() => verifyReviewPacket(stamped), /outside the case/);
  assert.throws(() => verifyReviewPacket({...proof.packet, cutoff: 12}), /outside the case/);
});

test("review packet readback rejects metadata duplication and missing current evidence", async () => {
  const {state, read} = fixture(complete("A"));
  const proof = await issueReviewPacket(state, "A", 19, 8192, read);
  if (!proof.ready) throw Error("expected independently verified case facts");
  const packets = [...proof.packet.packets];
  packets[1] = packets[0];
  assert.throws(() => verifyReviewPacket({...proof.packet, packets}), /duplicate|allowance/);
  const missing = await issueReviewPacket(state, "A", 19, 8192, async () => null);
  assert.equal(missing.ready, false);
  assert.ok(!missing.ready && "position" in missing);
});

test("whole and fragmented material yields byte-identical verified decisions", async () => {
  const records = [...complete("A"), ...complete("B", 80), application("C")];
  const all = fixture(records, 25000);
  const single = fixture(records, 1);
  const a = await issueReviewPacket(all.state, "B", 19, 8192, all.read);
  const b = await issueReviewPacket(single.state, "B", 19, 8192, single.read);
  assert.deepEqual(a, b);
  assert.deepEqual(await exportAwards(all.state, request, 8192, all.read),
    await exportAwards(single.state, request, 8192, single.read));
});

test("review packet can be saved and verified without silently replacing an earlier artifact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "saved-review-"));
  try {
    const {state, read} = fixture(complete("A"));
    const proof = await issueReviewPacket(state, "A", 19, 8192, read);
    if (!proof.ready) throw Error("expected independently verified case facts");
    const path = join(dir, "archive.json");
    const result = await saveReviewPacket(path, proof.packet);
    assert.equal(result.case, "A");
    assert.ok(result.bytes > proof.packet.bytes);
    assert.equal((await verifySavedReviewPacket(path)).decision.rating, 74);
    await assert.rejects(saveReviewPacket(path, proof.packet), {code: "EEXIST"});
    assert.deepEqual(await readdir(dir), ["archive.json"]);
    await writeFile(path, "[");
    await assert.rejects(verifySavedReviewPacket(path), /read bounds/);
    await writeFile(path, JSON.stringify({...proof.packet, digest:"changed"}));
    await assert.rejects(verifySavedReviewPacket(path), /checksum/);
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
});
